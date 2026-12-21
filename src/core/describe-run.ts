import type { DescribeJob, Depth, EngineFailure, RawResult, RunOutcome } from "./claude-engine";
import type { DescribeContext, ReviewView } from "./commands";
import {
  BATCH_SIZE,
  BATCH_TIMEOUT_MS,
  CONCURRENCY,
  DEPTH_CAPS,
  EMPTY_PENDING,
  SINGLE_TIMEOUT_MS,
  addPending,
  batches,
  describedValues,
  fallbackWrites,
  inPool,
  matchResults,
  pendingPaths,
  retainPending,
  snapshot,
  suggestionsFor,
  validate,
  wallVocabulary,
} from "./describe";
import type { PendingStore } from "./describe";
import { addedLabels } from "./describing";
import type { ClipStatus, RunProgress, RunSummary, SortSummary } from "./describing";
import type { FrontmatterWrite } from "./editable";
import type { HistoryEntry } from "./history";
import { ReviewSession } from "./review";
import type { ReviewMove } from "./review";
import type { ClippingRecord } from "./scan";
import {
  SORT_BATCH_SIZE,
  SORT_CONCURRENCY,
  addPendingGrid,
  captionOf,
  checkSort,
  isSortable,
  matchSorts,
  movedSummary,
  sortJob,
  sortSetup,
  sortTargets,
} from "./sort";
import type { GridRegistry } from "./sort";
import { iconForName } from "./icon-for-name";
import type { RawSort, SortJob, SortOutcome, SortSetup } from "./sort-engine";

/**
 * A Describe run and the review that follows it: batching, retries, halts,
 * writes, undo, and the waiting suggestions. Pure, so every path through it
 * is tested with a fake engine; src/describe-service.ts supplies the real
 * engine, the media, the notices and the file the suggestions are kept in.
 *
 * Sort is a phase of the same run rather than a runner of its own, so one
 * Stop ends both, one halt stops both, and only one run goes at a time.
 */

export interface DescribeEngine {
  run(jobs: DescribeJob[], vocabulary: string[], timeoutMs: number, depth: Depth): Promise<RunOutcome>;
  /** One sort batch: which grid each clip goes on. */
  sort(jobs: SortJob[], setup: SortSetup, timeoutMs: number): Promise<SortOutcome>;
  /** Ends every running call. Their runs resolve as errors. */
  cancelAll(): void;
}

/** Where a clip sits, raw: "" for home and for no folder. */
export interface Placement {
  grid: string;
  folder: string;
}

export interface DescribeWriter {
  write(path: string, values: FrontmatterWrite): Promise<boolean>;
  /** Files a clip onto a grid ("" for home) and into a folder on it ("" for none), through the one writer moves use. */
  move(path: string, place: Placement): Promise<boolean>;
  /**
   * Makes a grid, or finds one already called that (any case). Null when it
   * could not be made. `created` says whether it is new, which is what undo
   * takes away.
   */
  createGrid(name: string, icon: string): Promise<{ name: string; created: boolean } | null>;
  /** Takes away a grid Sort made, when it holds nothing. */
  removeGrid(name: string): Promise<void>;
  record(entry: HistoryEntry): void;
}

export interface RunnerDeps {
  engine: DescribeEngine;
  /** A clipping's job (media and note text), or null when it is gone. */
  prepare(path: string, id: number): Promise<DescribeJob | null>;
  record(path: string): ClippingRecord | undefined;
  records(): readonly ClippingRecord[];
  save(store: PendingStore): Promise<void>;
  wait(ms: number): Promise<void>;
  /** The grids and folders as they stand now. */
  registry(): GridRegistry;
  /** The icons a suggested grid may wear. */
  icons: readonly string[];
  /** Whether a Describe run goes on to sort the clips it described. */
  sortAfter(): boolean;
  /** How far the run has got, or null to take the count down. */
  progress(state: RunProgress | null): void;
  /** Each clip's step, for the wall to show on its tile. */
  status(path: string, status: ClipStatus): void;
  /** The run ended on its own or was stopped. A halted run says why through notify instead. */
  finished(summary: RunSummary): void;
  notify(text: string): void;
}

export interface RunnerOptions {
  batchSize: number;
  concurrency: number;
  rateLimitWaitMs: number;
  batchTimeoutMs: number;
  singleTimeoutMs: number;
  sortBatchSize?: number;
  sortConcurrency?: number;
}

export const RUNNER_DEFAULTS: RunnerOptions = {
  batchSize: BATCH_SIZE,
  concurrency: CONCURRENCY,
  rateLimitWaitMs: 20000,
  batchTimeoutMs: BATCH_TIMEOUT_MS,
  singleTimeoutMs: SINGLE_TIMEOUT_MS,
  sortBatchSize: SORT_BATCH_SIZE,
  sortConcurrency: SORT_CONCURRENCY,
};

type Halt =
  | "not-logged-in"
  | "usage-limit"
  | "rate-limit"
  | "not-found"
  | "third-party"
  | "key-rejected"
  | "no-credit"
  | "license-rejected"
  | "license-inactive"
  | "device-limit"
  | "allowance-used"
  | "plus-unavailable"
  | "plus-refused";

/** Failures that would fail every batch after them, so the run stops at the first. */
const HALTING: ReadonlySet<string> = new Set<Halt>([
  "not-logged-in",
  "usage-limit",
  "not-found",
  "third-party",
  "key-rejected",
  "no-credit",
  "license-rejected",
  "license-inactive",
  "device-limit",
  "allowance-used",
  "plus-unavailable",
  "plus-refused",
]);

export const HALTS: Record<Halt, string> = {
  "not-logged-in":
    "Oriko: Claude Code says it is not signed in. Run claude in a terminal and sign in with /login, or switch Describe to an API key in Settings → Oriko.",
  "third-party":
    "Oriko: Anthropic is counting Describe as third-party app usage, billed from extra usage, so Describe stopped. You can switch Describe to an API key in Settings → Oriko.",
  "key-rejected": "Oriko: Anthropic rejected the API key. Check it in Settings → Oriko.",
  "license-rejected": "Oriko: Power-Up doesn't recognize this license key. Check it in Settings → Oriko.",
  "license-inactive":
    "Oriko: your Power-Up subscription isn't active. Describing stopped; what was described is kept.",
  "device-limit":
    "Oriko: this license is already on 5 devices. Remove one in Settings → Oriko on that device, then describe again.",
  "allowance-used":
    "Oriko: you've used this month's Power-Up allowance. Describing stopped; what was described is kept. It resets on the 1st.",
  "plus-unavailable": "Oriko: Power-Up isn't available right now. Describing stopped; what was described is kept.",
  "plus-refused":
    "Oriko: Power-Up couldn't read what this version of Oriko sent. Describing stopped; update Oriko, then describe again.",
  "no-credit":
    "Oriko: the Anthropic API key Describe is billing is out of credit. Describing stopped; what was described is kept. Settings → Oriko shows which key is in use.",
  "usage-limit": "Oriko: your Claude usage limit is reached. Describing stopped; what was described is kept.",
  "rate-limit":
    "Oriko: requests are being limited right now. Describing stopped; what was described is kept. Try again in a few minutes.",
  "not-found": "Oriko: Claude Code was not found. Check Settings → Oriko → Claude Code path.",
};

export interface RunRequest {
  /** How deep the labels go. Standard when absent. */
  depth?: Depth;
  /**
   * The user picked these clippings: labels are added to ones that already
   * have some, and they can get suggestions. The bulk run leaves this off.
   */
  selected?: boolean;
}

interface Written {
  path: string;
  before: FrontmatterWrite;
  after: FrontmatterWrite;
}

interface Moved {
  path: string;
  before: Placement;
  after: Placement;
}

type Phase = "describe" | "sort";

/** Any engine call's outcome, for the waiting and halting both kinds share. */
type Outcome = { ok: true } | { ok: false; failure: EngineFailure; message: string };

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

function moveEntry(moved: Moved[], writer: DescribeWriter): HistoryEntry {
  return {
    label: `Sort ${plural(moved.length, "clipping", "clippings")} into grids`,
    undo: async () => {
      for (const m of moved) await writer.move(m.path, m.before);
    },
    redo: async () => {
      for (const m of moved) await writer.move(m.path, m.after);
    },
  };
}

function entry(label: string, written: Written[], writer: DescribeWriter): HistoryEntry {
  return {
    label,
    undo: async () => {
      for (const w of written) await writer.write(w.path, w.before);
    },
    redo: async () => {
      for (const w of written) await writer.write(w.path, w.after);
    },
  };
}

export class DescribeRunner {
  private running = false;
  /** No new batches start: the user stopped the run, or it halted on a problem. */
  private stopped = false;
  /** The user stopped the run: work on its way is dropped too. */
  private cancelled = false;
  private halted: string | null = null;
  private done = 0;
  private total = 0;
  private phase: Phase = "describe";
  /** Clips the last run could not finish, and the phase each failed in. */
  private failed = new Map<string, Phase>();
  /** Paths this phase has counted, done or failed, so a lane that throws fails only the rest. */
  private handled = new Set<string>();
  /** Terms this run suggested, for its summary. */
  private suggested = new Set<string>();
  /** What the sort phase did, for the summary; null when the run had none. */
  private sorted: { moved: Map<string, number>; left: number; grids: Set<string> } | null = null;
  /**
   * The grids as they stood when the sort phase began. Read once: read again
   * for each batch, the clips earlier batches moved became each grid's
   * examples and labels, and a grid that took a few app screens early was
   * shown to every later batch as the place app screens go.
   */
  private frozen: SortSetup | null = null;
  private pending: PendingStore = EMPTY_PENDING;
  /** The review, built on first use and rebuilt when the waiting suggestions change. */
  private session: ReviewSession | null = null;
  /** The last run's request, so a retry asks for the same depth. */
  private request: Required<RunRequest> = { depth: "standard", selected: false };
  /** Whether the last run sorted, so a retry of what it described sorts them too. */
  private sortedLast = false;

  constructor(
    private deps: RunnerDeps,
    private options: RunnerOptions = RUNNER_DEFAULTS
  ) {}

  setPending(store: PendingStore): void {
    this.pending = store;
    this.session = null;
  }

  get busy(): boolean {
    return this.running;
  }

  context(uncategorized: string[], sortable: string[] = []): DescribeContext {
    return {
      running: this.running,
      done: this.done,
      total: this.total,
      uncategorized,
      sortable,
      failed: this.failed.size,
      review: this.reviewView(),
    };
  }

  private review(): ReviewSession {
    if (!this.session) {
      this.pending = this.pruned(this.pending);
      this.session = new ReviewSession(this.pending);
    }
    return this.session;
  }

  /** The store without clips waiting on a grid that have been filed, renamed or deleted since. */
  private pruned(store: PendingStore): PendingStore {
    const registry = this.deps.registry();
    const unsorted = store.unsorted.filter((path) => {
      const record = this.deps.record(path);
      return record !== undefined && isSortable(record, registry);
    });
    return unsorted.length === store.unsorted.length ? store : { ...store, unsorted };
  }

  private reviewView(): ReviewView | null {
    if (pendingPaths(this.pending).length === 0) return null;
    const session = this.review();
    const clip = session.current();
    if (!clip) return null;
    const registry = this.deps.registry();
    const target = session.target(clip.path);
    const record = this.deps.record(clip.path);
    return {
      position: session.position,
      total: session.total,
      path: clip.path,
      terms: clip.terms.map((t) => ({ ...t, ticked: session.isTicked(clip.path, t.term) })),
      grid: target
        ? {
            name: target.name,
            icon: target.icon,
            ticked: session.isGridTicked(clip.path),
            picked: target.picked,
            exists: registry.grids.some((grid) => grid.name.toLowerCase() === target.name.toLowerCase()),
          }
        : null,
      canMove: record !== undefined && isSortable(record, registry),
      counts: session.counts(),
    };
  }

  /** Describes the clips, then sorts the ones it described when sorting after Describe is on. */
  describe(paths: string[], writer: DescribeWriter, request: RunRequest = {}): Promise<void> {
    const sort = this.deps.sortAfter();
    return this.start(paths.length, writer, { depth: request.depth ?? "standard", selected: request.selected ?? false }, sort, async (run) => {
      const captioned = await this.describePhase(paths, writer, run);
      if (sort) await this.sortPhase(captioned, writer, run);
    });
  }

  /**
   * Sorts the clips that are loose in home, describing any with no caption
   * first, the way Describe uncategorized would describe them.
   */
  sort(paths: string[], writer: DescribeWriter): Promise<void> {
    const registry = this.deps.registry();
    const records = paths.map((path) => this.deps.record(path)).filter((r): r is ClippingRecord => r !== undefined);
    const sortable = records.filter((r) => isSortable(r, registry));
    const undescribed = sortable.filter((r) => !captionOf(r)).map((r) => r.path);
    return this.start(sortable.length, writer, { depth: "standard", selected: false }, true, async (run) => {
      if (undescribed.length > 0) await this.describePhase(undescribed, writer, run);
      await this.sortPhase(
        sortable.map((r) => r.path),
        writer,
        run
      );
    });
  }

  /** Tries again what the last run could not finish, each in the phase it failed in. */
  retryFailed(writer: DescribeWriter): Promise<void> {
    const describe = [...this.failed].filter(([, phase]) => phase === "describe").map(([path]) => path);
    const sort = [...this.failed].filter(([, phase]) => phase === "sort").map(([path]) => path);
    const after = this.sortedLast;
    return this.start(describe.length + sort.length, writer, this.request, after || sort.length > 0, async (run) => {
      const captioned = describe.length > 0 ? await this.describePhase(describe, writer, run) : [];
      const next = [...(after ? captioned : []), ...sort];
      if (next.length > 0) await this.sortPhase(next, writer, run);
    });
  }

  /**
   * The bookkeeping every run shares: one at a time, counts reset, and at the
   * end the undo entries, the saved suggestions and the closing line, however
   * the run ended.
   */
  private async start(
    count: number,
    writer: DescribeWriter,
    request: Required<RunRequest>,
    sort: boolean,
    body: (run: RunState) => Promise<void>
  ): Promise<void> {
    if (this.running || count === 0) return;
    this.request = request;
    this.sortedLast = sort;
    this.running = true;
    this.stopped = false;
    this.cancelled = false;
    this.halted = null;
    this.done = 0;
    this.total = count;
    this.phase = "describe";
    this.failed = new Map();
    this.handled = new Set();
    this.suggested = new Set();
    this.sorted = null;
    const run: RunState = { written: [], moved: [], touched: new Set() };

    try {
      await body(run);
    } finally {
      this.deps.engine.cancelAll();
      this.running = false;
      // A stop or a halt leaves clips that never landed: their tiles let go.
      for (const path of run.touched) if (!this.handled.has(path)) this.deps.status(path, { step: "cleared" });
      if (run.written.length > 0) {
        writer.record(entry(`Describe ${plural(run.written.length, "clipping", "clippings")}`, run.written, writer));
      }
      if (run.moved.length > 0) writer.record(moveEntry(run.moved, writer));
      await this.deps.save(this.pending);
      // Suggestions this run added join the review; ticks on clips still waiting carry over.
      if (this.session) this.session = new ReviewSession(this.pending, this.session);
      // Down only now, beside the closing line, so nothing reads as finished
      // while the suggestions are still being saved.
      this.deps.progress(null);
      // A halted run said why when it halted.
      if (!this.halted) this.deps.finished(this.summary(run.written.length));
    }
  }

  /** Describes the clips and answers the ones that were captioned, in the order given. */
  private async describePhase(paths: string[], writer: DescribeWriter, run: RunState): Promise<string[]> {
    this.enter("describe", paths, run);
    const vocabulary = wallVocabulary(this.deps.records());
    const captioned = new Set<string>();
    await inPool(
      batches(paths, this.options.batchSize),
      this.options.concurrency,
      (group) => this.runGroup(group, vocabulary, writer, run.written, captioned),
      // A lane that throws fails only what it had not counted yet; the
      // other lanes carry on, and the run still ends with its undo entry.
      (group) => {
        for (const path of group) if (!this.handled.has(path)) this.fail(path);
      }
    );
    return paths.filter((path) => captioned.has(path));
  }

  /**
   * Sorts the clips still loose in home. The first batch goes alone and the
   * rest follow together, so the grids it suggests are offered to them by
   * name: two batches suggesting two names for one group made two grids to
   * approve where one was meant.
   */
  private async sortPhase(paths: string[], writer: DescribeWriter, run: RunState): Promise<void> {
    if (this.stopped) return;
    const registry = this.deps.registry();
    if (sortTargets(registry).length === 0) return;
    const sortable = paths.filter((path) => {
      const record = this.deps.record(path);
      return record !== undefined && isSortable(record, registry);
    });
    // Nothing loose to sort says nothing in the closing line.
    if (sortable.length === 0) return;
    this.sorted = { moved: new Map(), left: 0, grids: new Set() };
    this.frozen = sortSetup(this.deps.records(), registry, this.deps.icons);
    this.enter("sort", sortable, run);
    const [first, ...rest] = batches(sortable, this.options.sortBatchSize ?? SORT_BATCH_SIZE);
    const lane = (group: string[]) => this.sortGroup(group, writer, run.moved);
    const thrown = (group: string[]) => {
      for (const path of group) if (!this.handled.has(path)) this.fail(path);
    };
    await inPool([first], 1, lane, thrown);
    await inPool(rest, this.options.sortConcurrency ?? SORT_CONCURRENCY, lane, thrown);
  }

  /** Starts a phase: its own count, its own handled set, and every clip it covers on record for clearing. */
  private enter(phase: Phase, paths: string[], run: RunState): void {
    this.phase = phase;
    this.done = 0;
    this.total = paths.length;
    this.handled = new Set();
    for (const path of paths) run.touched.add(path);
    this.deps.progress(this.progress());
  }

  stop(): void {
    if (!this.running) return;
    this.stopped = true;
    this.cancelled = true;
    this.deps.engine.cancelAll();
  }

  toggle(path: string, term: string): void {
    this.review().toggle(path, term);
  }

  toggleGrid(path: string): void {
    this.review().toggleGrid(path);
  }

  /** Moves the review's clip onto a grid typed in the review: an existing one keeps its icon, a new one gets one from its name. */
  pickGrid(path: string, name: string): void {
    const trimmed = name.trim();
    if (!trimmed) return;
    const existing = this.deps.registry().grids.find((grid) => grid.name.toLowerCase() === trimmed.toLowerCase());
    const suggested = this.review().clips.find((clip) => clip.path === path)?.grid;
    const icon =
      existing?.icon ??
      (suggested && suggested.name === trimmed
        ? suggested.icon
        : (iconForName(trimmed, this.deps.icons) ?? this.deps.icons[0] ?? "layout-grid"));
    this.review().pick(path, { name: existing?.name ?? trimmed, icon });
  }

  /** Moves the review one clip, and marks the clip it lands on as seen. */
  step(delta: 1 | -1): void {
    const session = this.review();
    session.step(delta);
    session.markShown();
  }

  /** The review stage is on screen, so its current clip has been seen. */
  shown(): void {
    this.review().markShown();
  }

  async apply(writer: DescribeWriter): Promise<void> {
    if (this.running) {
      this.deps.notify("Oriko: wait for describing to finish, then apply the review");
      return;
    }
    const session = this.review();
    const { writes, skipped } = session.writes(this.pending, (path) => this.deps.record(path)?.categories ?? null);
    const registry = this.deps.registry();
    const approved = session.moves((path) => {
      const record = this.deps.record(path);
      return record !== undefined && isSortable(record, registry);
    });
    const counts = session.counts();
    const written: Written[] = [];
    const failed: string[] = [];
    for (const write of writes) {
      const record = this.deps.record(write.path);
      if (!record) continue;
      const after: FrontmatterWrite = { categories: write.categories };
      const before = snapshot(record, after);
      if (await writer.write(write.path, after)) written.push({ path: write.path, before, after });
      else failed.push(write.path);
    }
    const { moved, created, unmade } = await this.applyMoves(approved.moves, writer);
    failed.push(...unmade);

    this.pending = session.remaining(this.pending, failed);
    this.session = new ReviewSession(this.pending, session);
    await this.deps.save(this.pending);
    if (written.length > 0 || moved.length > 0) {
      writer.record(this.applyEntry(counts.labels, created, written, moved, writer));
    }

    const parts: string[] = [];
    if (written.length > 0 || moved.length === 0) {
      parts.push(`categories updated on ${plural(written.length, "clipping", "clippings")}`);
    }
    if (moved.length > 0) {
      const grids = [...new Set(moved.map((m) => m.after.grid))];
      parts.push(`${plural(moved.length, "clipping", "clippings")} moved to ${grids.join(", ")}`);
    }
    if (skipped + approved.skipped > 0) {
      const why = approved.skipped > 0 ? "renamed, deleted or already filed" : "renamed or deleted";
      parts.push(`${skipped + approved.skipped} skipped (${why})`);
    }
    if (failed.length > 0) parts.push(`${failed.length} failed (kept for the next review)`);
    this.deps.notify(`Oriko: ${parts.join(", ")}`);
  }

  /** Makes each approved grid once, then moves its clips onto it. A grid that couldn't be made keeps its clips waiting. */
  private async applyMoves(
    moves: ReviewMove[],
    writer: DescribeWriter
  ): Promise<{ moved: Moved[]; created: Array<{ name: string; icon: string }>; unmade: string[] }> {
    const made = new Map<string, string | null>();
    const created: Array<{ name: string; icon: string }> = [];
    const moved: Moved[] = [];
    const unmade: string[] = [];
    for (const move of moves) {
      if (!made.has(move.name)) {
        const grid = await writer.createGrid(move.name, move.icon);
        made.set(move.name, grid?.name ?? null);
        if (grid?.created) created.push({ name: grid.name, icon: move.icon });
      }
      const name = made.get(move.name);
      const record = this.deps.record(move.path);
      if (!name || !record) {
        unmade.push(move.path);
        continue;
      }
      const before = { grid: record.grid, folder: record.folder };
      const after = { grid: name, folder: "" };
      if (await writer.move(move.path, after)) moved.push({ path: move.path, before, after });
      else unmade.push(move.path);
    }
    return { moved, created, unmade };
  }

  /** One undo step for a review: labels back, clips back home, and the grids it made taken away again. */
  private applyEntry(
    labels: number,
    created: Array<{ name: string; icon: string }>,
    written: Written[],
    moved: Moved[],
    writer: DescribeWriter
  ): HistoryEntry {
    const what = [
      labels > 0 ? plural(labels, "suggested label", "suggested labels") : "",
      created.length > 0 ? plural(created.length, "new grid", "new grids") : "",
    ].filter(Boolean);
    return {
      label: `Apply ${what.length > 0 ? what.join(" and ") : "review"}`,
      undo: async () => {
        for (const w of written) await writer.write(w.path, w.before);
        for (const m of moved) await writer.move(m.path, m.before);
        for (const grid of created) await writer.removeGrid(grid.name);
      },
      redo: async () => {
        for (const grid of created) await writer.createGrid(grid.name, grid.icon);
        for (const w of written) await writer.write(w.path, w.after);
        for (const m of moved) await writer.move(m.path, m.after);
      },
    };
  }

  /** Drops the suggestions of the clip on show; the review moves on to the next clip. */
  async discardClip(writer: DescribeWriter): Promise<void> {
    const clip = this.review().current();
    if (clip) await this.discard([clip.path], writer, false);
  }

  /** Drops every waiting suggestion, which takes the review away. */
  async discardAll(writer: DescribeWriter): Promise<void> {
    await this.discard(pendingPaths(this.pending), writer, true);
  }

  /**
   * The review changes first and the writes follow, so the palette, which
   * re-renders as soon as the action returns, already shows the next clip.
   */
  private async discard(paths: string[], writer: DescribeWriter, all: boolean): Promise<void> {
    if (this.running) {
      this.deps.notify("Oriko: wait for describing to finish, then discard suggestions");
      return;
    }
    const planned = fallbackWrites(this.pending, paths, (path) => this.deps.record(path)?.categories ?? null).flatMap(
      (write) => {
        const record = this.deps.record(write.path);
        if (!record) return [];
        const after: FrontmatterWrite = { categories: write.categories };
        return [{ path: write.path, before: snapshot(record, after), after }];
      }
    );

    const drop = new Set(paths);
    const keep = pendingPaths(this.pending).filter((path) => !drop.has(path));
    const previous = this.review();
    this.pending = retainPending(this.pending, keep);
    this.session = pendingPaths(this.pending).length > 0 ? new ReviewSession(this.pending, previous) : null;
    this.session?.markShown();

    const written: Written[] = [];
    for (const w of planned) if (await writer.write(w.path, w.after)) written.push(w);
    await this.deps.save(this.pending);
    if (written.length > 0) {
      writer.record(entry(`Discard suggestions for ${plural(paths.length, "clip", "clips")}`, written, writer));
    }
    if (all) this.deps.notify("Oriko: suggestions discarded");
  }

  private progress(): RunProgress {
    return { done: this.done, total: this.total, sorting: this.phase === "sort" };
  }

  private summary(described: number): RunSummary {
    const summary: RunSummary = {
      described,
      failed: this.failed.size,
      suggested: this.suggested.size,
      stopped: this.stopped,
    };
    if (this.sorted) {
      const sort: SortSummary = {
        moved: movedSummary(this.sorted.moved),
        left: this.sorted.left,
        grids: this.sorted.grids.size,
        home: this.deps.registry().home,
      };
      summary.sorted = sort;
    }
    return summary;
  }

  private tick(path: string, status: ClipStatus = { step: "cleared" }): void {
    this.handled.add(path);
    this.done++;
    this.deps.status(path, status);
    this.deps.progress(this.progress());
  }

  private fail(path: string): void {
    this.failed.set(path, this.phase);
    this.tick(path, { step: "failed" });
  }

  /**
   * Stops the run on a problem. Nothing new starts, but batches already on
   * their way are left to land: their clips were sent and, on Power-Up,
   * paid for, so throwing their answers away would waste them.
   */
  private halt(reason: Halt): void {
    if (this.halted === null) {
      this.halted = HALTS[reason];
      // Said now, while batches already out are still landing.
      this.deps.notify(this.halted);
    }
    this.stopped = true;
  }

  private async jobsFor(paths: string[]): Promise<DescribeJob[]> {
    const jobs = await Promise.all(paths.map((path, id) => this.deps.prepare(path, id)));
    return jobs.filter((job): job is DescribeJob => job !== null);
  }

  /**
   * One engine call. A rate limit is waited out once; one that outlasts the
   * wait halts the run, as does every failure in HALTING: a missing login or
   * Claude Code, a usage limit, third-party billing, a refused key or an empty
   * account. Each of those would fail every clipping that follows.
   */
  private async guarded<O extends Outcome>(attempt: () => Promise<O>): Promise<O> {
    let outcome = await attempt();
    const failure = (o: Outcome): EngineFailure | null => (o.ok ? null : o.failure);
    if (failure(outcome) === "rate-limit" && !this.stopped) {
      await this.deps.wait(this.options.rateLimitWaitMs);
      if (this.stopped) return outcome;
      outcome = await attempt();
      if (failure(outcome) === "rate-limit") this.halt("rate-limit");
    }
    const final = failure(outcome);
    if (final && HALTING.has(final)) this.halt(final as Halt);
    return outcome;
  }

  private runJobs(jobs: DescribeJob[], vocabulary: string[], timeoutMs: number): Promise<RunOutcome> {
    const depth = this.request.depth;
    return this.guarded(() => this.deps.engine.run(jobs, vocabulary, timeoutMs, depth));
  }

  private async runGroup(
    paths: string[],
    vocabulary: string[],
    writer: DescribeWriter,
    written: Written[],
    captioned: Set<string>
  ): Promise<void> {
    if (this.stopped) return;
    const before = this.pending;
    try {
      await this.describeGroup(paths, vocabulary, writer, written, captioned);
    } finally {
      // Saved as each batch finishes, so a force-quit mid-run cannot strand a
      // captioned clipping with no categories and no suggestion on record.
      if (this.pending !== before) await this.deps.save(this.pending);
    }
  }

  private async describeGroup(
    paths: string[],
    vocabulary: string[],
    writer: DescribeWriter,
    written: Written[],
    captioned: Set<string>
  ): Promise<void> {
    const jobs = await this.jobsFor(paths);
    // A clipping deleted since the run began has nothing to describe.
    const found = new Set(jobs.map((job) => job.path));
    for (const path of paths) if (!found.has(path)) this.tick(path);
    if (jobs.length === 0 || this.stopped) return;

    const accept = (path: string, raw: RawResult) => this.accept(path, raw, vocabulary, writer, written, captioned);
    for (const job of jobs) this.deps.status(job.path, { step: "describing" });
    const timeout = jobs.length > 1 ? this.options.batchTimeoutMs : this.options.singleTimeoutMs;
    const outcome = await this.runJobs(jobs, vocabulary, timeout);
    if (this.cancelled) return;
    // Halted while this batch was out: keep what came back, start nothing
    // more, and fail the rest so Retry failed picks them up.
    if (this.stopped) {
      const { matched, missing } = outcome.ok ? matchResults(jobs, outcome.results) : { matched: [], missing: jobs };
      for (const [job, raw] of matched) await accept(job.path, raw);
      for (const job of missing) this.fail(job.path);
      return;
    }
    if (!outcome.ok && outcome.failure === "batch-lost") {
      // Retrying singly would pay for the same clips again; Retry failed
      // picks them up later, at no cost if the lost batch was refunded.
      for (const job of jobs) this.fail(job.path);
      return;
    }
    if (!outcome.ok) {
      await this.runSingly(jobs, vocabulary, accept);
      return;
    }
    const { matched, missing } = matchResults(jobs, outcome.results);
    for (const [job, raw] of matched) await accept(job.path, raw);
    await this.runSingly(missing, vocabulary, accept);
  }

  /** Retries jobs one per call, so one bad clipping cannot fail its batch. */
  private async runSingly(
    jobs: DescribeJob[],
    vocabulary: string[],
    accept: (path: string, raw: RawResult) => Promise<void>
  ): Promise<void> {
    for (const [index, job] of jobs.entries()) {
      if (this.stopped) {
        // Halted with these still to retry: failed, so Retry failed finds
        // them. A run the user stopped leaves them as they were.
        if (!this.cancelled) for (const rest of jobs.slice(index)) this.fail(rest.path);
        return;
      }
      const outcome = await this.runJobs([{ ...job, id: 0 }], vocabulary, this.options.singleTimeoutMs);
      // Halted while it was out, the answer is still kept: it was sent and paid for.
      if (this.cancelled) return;
      const raw = outcome.ok ? outcome.results.find((r) => r.caption.trim()) : undefined;
      if (raw) await accept(job.path, raw);
      else this.fail(job.path);
    }
  }

  private async accept(
    path: string,
    raw: RawResult,
    vocabulary: string[],
    writer: DescribeWriter,
    written: Written[],
    captioned: Set<string>
  ): Promise<void> {
    const record = this.deps.record(path);
    if (!record) {
      this.tick(path);
      return;
    }
    const { depth, selected } = this.request;
    const cap = DEPTH_CAPS[depth];
    const described = validate(raw, path, vocabulary, depth);
    const after = describedValues(record.categories, described, { add: selected, cap });
    const before = snapshot(record, after);
    if (await writer.write(path, after)) {
      written.push({ path, before, after });
      captioned.add(path);
      const offered = suggestionsFor(record.categories, described, { selected, cap });
      for (const proposal of offered.proposals) this.suggested.add(proposal.term);
      this.pending = addPending(this.pending, offered);
      this.tick(path, {
        step: "labelled",
        added: addedLabels(record.categories, after),
        review: offered.proposals.length,
      });
    } else {
      this.fail(path);
    }
  }

  // ---- Sort ---------------------------------------------------------------

  /** One sort batch, saving the waiting suggestions it added. */
  private async sortGroup(paths: string[], writer: DescribeWriter, moved: Moved[]): Promise<void> {
    if (this.stopped) return;
    const before = this.pending;
    try {
      await this.sortBatch(paths, writer, moved);
    } finally {
      if (this.pending !== before) await this.deps.save(this.pending);
    }
  }

  /**
   * The grids as the phase found them, with the new grids suggested so far:
   * those change from batch to batch on purpose, so a group gets one name.
   */
  private setup(): SortSetup {
    const frozen = this.frozen ?? sortSetup(this.deps.records(), this.deps.registry(), this.deps.icons);
    return { ...frozen, suggested: this.pending.grids.map((grid) => grid.name) };
  }

  /** The clips of a batch that may still be sorted, as jobs; the rest are counted and let go. */
  private sortJobs(paths: string[]): SortJob[] {
    const registry = this.deps.registry();
    const jobs: SortJob[] = [];
    for (const path of paths) {
      const record = this.deps.record(path);
      if (record && isSortable(record, registry)) jobs.push(sortJob(record, jobs.length));
      else this.tick(path);
    }
    return jobs;
  }

  private sortJobsCall(jobs: SortJob[], timeoutMs: number): Promise<SortOutcome> {
    const setup = this.setup();
    return this.guarded(() => this.deps.engine.sort(jobs, setup, timeoutMs));
  }

  private async sortBatch(paths: string[], writer: DescribeWriter, moved: Moved[]): Promise<void> {
    const jobs = this.sortJobs(paths);
    if (jobs.length === 0 || this.stopped) return;
    for (const job of jobs) this.deps.status(job.path, { step: "sorting" });
    const timeout = jobs.length > 1 ? this.options.batchTimeoutMs : this.options.singleTimeoutMs;
    const outcome = await this.sortJobsCall(jobs, timeout);
    if (this.cancelled) return;
    const place = (job: SortJob, raw: RawSort) => this.place(job.path, raw, writer, moved);
    if (this.stopped) {
      const { matched, missing } = outcome.ok ? matchSorts(jobs, outcome.results) : { matched: [], missing: jobs };
      for (const [job, raw] of matched) await place(job, raw);
      for (const job of missing) this.fail(job.path);
      return;
    }
    if (!outcome.ok && outcome.failure === "batch-lost") {
      for (const job of jobs) this.fail(job.path);
      return;
    }
    const { matched, missing } = outcome.ok ? matchSorts(jobs, outcome.results) : { matched: [], missing: jobs };
    for (const [job, raw] of matched) await place(job, raw);
    if (missing.length > 0) await this.sortAgain(missing, writer, moved);
  }

  /**
   * Tries a batch's unanswered clips once more, together. A sort is text
   * alone, so there is no picture that could fail its neighbours, and on
   * Power-Up a call per clip would cost a unit per clip. What is still
   * unanswered fails, for Retry failed.
   */
  private async sortAgain(missing: SortJob[], writer: DescribeWriter, moved: Moved[]): Promise<void> {
    if (this.stopped) {
      if (!this.cancelled) for (const job of missing) this.fail(job.path);
      return;
    }
    const jobs = missing.map((job, id) => ({ ...job, id }));
    const timeout = jobs.length > 1 ? this.options.batchTimeoutMs : this.options.singleTimeoutMs;
    const outcome = await this.sortJobsCall(jobs, timeout);
    if (this.cancelled) return;
    const { matched, missing: still } = outcome.ok ? matchSorts(jobs, outcome.results) : { matched: [], missing: jobs };
    for (const [job, raw] of matched) await this.place(job.path, raw, writer, moved);
    for (const job of still) this.fail(job.path);
  }

  /**
   * Files one clip as its answer says. Checked again first: a clip filed by
   * hand while its batch was out stays where it was put.
   */
  private async place(path: string, raw: RawSort, writer: DescribeWriter, moved: Moved[]): Promise<void> {
    const registry = this.deps.registry();
    const record = this.deps.record(path);
    if (!record || !isSortable(record, registry)) {
      this.tick(path);
      return;
    }
    const decision = checkSort(raw, path, registry, this.deps.icons);
    const sorted = this.sorted;
    if (decision.grid) {
      const before = { grid: record.grid, folder: record.folder };
      const after = { grid: decision.grid, folder: decision.folder };
      const target = decision.grid;
      const filed: ClipStatus = {
        step: "filed",
        grid: target,
        folder: decision.folder,
        icon: registry.grids.find((grid) => grid.name === target)?.icon ?? "layout-grid",
      };
      // Said before the write, so a wall showing the clip holds on to its tile
      // for the landing and the flight; the write takes it off the wall.
      this.deps.status(path, filed);
      if (await writer.move(path, after)) {
        moved.push({ path, before, after });
        sorted?.moved.set(decision.grid, (sorted.moved.get(decision.grid) ?? 0) + 1);
        this.pending = withoutUnsorted(this.pending, path);
        this.tick(path, filed);
      } else {
        this.fail(path);
      }
      return;
    }
    if (sorted) sorted.left++;
    if (decision.proposal) {
      const pending = withoutUnsorted(this.pending, path);
      this.pending = { ...pending, grids: addPendingGrid(pending.grids, path, decision.proposal) };
      const name = this.pending.grids.find((grid) => grid.paths.includes(path))?.name ?? decision.proposal.name;
      sorted?.grids.add(name);
      this.tick(path, { step: "suggested", grid: name, icon: decision.proposal.icon });
      return;
    }
    // No grid fits: it waits in the review all the same, where a grid can be
    // typed for it or it can be let be.
    if (!this.pending.unsorted.includes(path)) {
      this.pending = { ...this.pending, unsorted: [...this.pending.unsorted, path] };
    }
    this.tick(path, { step: "unsorted" });
  }
}

function withoutUnsorted(store: PendingStore, path: string): PendingStore {
  return store.unsorted.includes(path) ? { ...store, unsorted: store.unsorted.filter((p) => p !== path) } : store;
}

/** What one run has done so far, for its undo entries and the tiles it must let go of. */
interface RunState {
  written: Written[];
  moved: Moved[];
  /** Every clip a phase took on, so a stop clears the tiles of those that never landed. */
  touched: Set<string>;
}
