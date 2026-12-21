import { describe, expect, it } from "vitest";
import { DescribeRunner, HALTS } from "../src/core/describe-run";
import type { DescribeEngine, DescribeWriter, Placement } from "../src/core/describe-run";
import type { DescribeJob, RawResult, RunOutcome } from "../src/core/claude-engine";
import type { PendingStore } from "../src/core/describe";
import { summaryText } from "../src/core/describing";
import type { FrontmatterWrite } from "../src/core/editable";
import type { HistoryEntry } from "../src/core/history";
import type { ClippingRecord } from "../src/core/scan";
import type { GridSpace } from "../src/core/spaces";
import type { RawSort, SortJob } from "../src/core/sort-engine";

const rec = (path: string, categories: string[] = []): ClippingRecord => ({
  path,
  title: path,
  source: "",
  description: "",
  categories,
  status: "unread",
  created: "",
  cover: "",
  grid: "",
  folder: "",
  media: [],
  haystack: "",
  properties: categories.length ? { categories } : {},
});

const answer = (id: number, over: Partial<RawResult> = {}): RawResult => ({
  id,
  categories: ["design"],
  proposals: [],
  fallback: "design",
  caption: `Caption ${id}.`,
  media_text: "",
  ...over,
});

const allGood = async (jobs: DescribeJob[]): Promise<RunOutcome> => ({
  ok: true,
  results: jobs.map((job) => answer(job.id)),
});

interface Harness {
  runner: DescribeRunner;
  writer: DescribeWriter;
  events: string[];
  notices: string[];
  /** Each clip's steps, as "step:path", with what a landing added. */
  statuses: string[];
  progress: Array<string | null>;
  written: Array<[string, FrontmatterWrite]>;
  entries: HistoryEntry[];
  /** Each move, as "path→grid/folder". */
  moves: string[];
  /** Grids made and taken away, as "+name" and "-name". */
  gridEvents: string[];
  records: Map<string, ClippingRecord>;
  grids: GridSpace[];
}

function harness(
  options: {
    paths?: string[];
    filed?: ClippingRecord[];
    run?: DescribeEngine["run"];
    prepare?: (path: string, id: number) => Promise<DescribeJob | null>;
    write?: (path: string, values: FrontmatterWrite) => Promise<boolean>;
    cancelAll?: () => void;
    concurrency?: number;
    batchSize?: number;
    /** Clippings beyond the plain ones in `paths`. */
    extra?: ClippingRecord[];
    grids?: GridSpace[];
    sort?: DescribeEngine["sort"];
    sortAfter?: boolean;
    sortBatchSize?: number;
    move?: (path: string, place: Placement) => Promise<boolean>;
  } = {}
): Harness {
  const events: string[] = [];
  const notices: string[] = [];
  const statuses: string[] = [];
  const progress: Array<string | null> = [];
  const written: Array<[string, FrontmatterWrite]> = [];
  const entries: HistoryEntry[] = [];
  const records = new Map<string, ClippingRecord>();
  // One filed clipping gives the wall its vocabulary.
  for (const r of options.filed ?? [rec("filed.md", ["design", "media"])]) records.set(r.path, r);
  for (const path of options.paths ?? []) records.set(path, rec(path));
  for (const r of options.extra ?? []) records.set(r.path, r);
  const run = options.run ?? allGood;
  const moves: string[] = [];
  const gridEvents: string[] = [];
  const grids: GridSpace[] = options.grids ?? [];
  const sort = options.sort ?? (async (jobs: SortJob[]) => ({ ok: true as const, results: jobs.map((job) => sorted(job.id)) }));

  const runner = new DescribeRunner(
    {
      engine: {
        run: (jobs, vocabulary, timeoutMs, depth) => {
          events.push(`run:${jobs.map((job) => job.path).join(",")}`);
          events.push(`depth:${depth}`);
          return run(jobs, vocabulary, timeoutMs, depth);
        },
        sort: (jobs, setup, timeoutMs) => {
          events.push(`sort:${jobs.map((job) => job.path).join(",")}`);
          if (setup.suggested.length > 0) events.push(`suggested:${setup.suggested.join("+")}`);
          return sort(jobs, setup, timeoutMs);
        },
        cancelAll: () => {
          events.push("cancel");
          options.cancelAll?.();
        },
      },
      prepare:
        options.prepare ??
        (async (path, id) =>
          records.has(path)
            ? { id, path, image: null, title: path, description: "", domain: "", body: "" }
            : null),
      record: (path) => records.get(path),
      records: () => [...records.values()],
      save: async () => {
        events.push("save");
      },
      wait: async () => {
        events.push("wait");
      },
      registry: () => ({ home: "Inbox", grids, folders: [{ name: "Japan", icon: "folder", grid: "Travel", width: 1 }] }),
      icons: ["layout-grid", "utensils"],
      sortAfter: () => options.sortAfter ?? false,
      progress: (state) => progress.push(state ? `${state.sorting ? "sort " : ""}${state.done}/${state.total}` : null),
      status: (path, status) =>
        statuses.push(
          status.step === "labelled"
            ? `labelled:${path}:${status.added.join("+")}:${status.review}`
            : `${status.step}:${path}`
        ),
      finished: (summary) => notices.push(`Oriko: ${summaryText(summary)}`),
      notify: (text) => notices.push(text),
    },
    {
      batchSize: options.batchSize ?? 1,
      concurrency: options.concurrency ?? 1,
      rateLimitWaitMs: 0,
      batchTimeoutMs: 1000,
      singleTimeoutMs: 1000,
      sortBatchSize: options.sortBatchSize ?? 25,
      sortConcurrency: 1,
    }
  );
  const writer: DescribeWriter = {
    write:
      options.write ??
      (async (path, values) => {
        written.push([path, values]);
        return true;
      }),
    move: async (path, place) => {
      if (options.move && !(await options.move(path, place))) return false;
      moves.push(`${path}→${place.grid}/${place.folder}`);
      const found = records.get(path);
      if (found) records.set(path, { ...found, grid: place.grid, folder: place.folder });
      return true;
    },
    createGrid: async (name, icon) => {
      const existing = grids.find((g) => g.name.toLowerCase() === name.toLowerCase());
      if (existing) return { name: existing.name, created: false };
      grids.push({ name, icon });
      gridEvents.push(`+${name}`);
      return { name, created: true };
    },
    removeGrid: async (name) => {
      const index = grids.findIndex((g) => g.name === name);
      if (index >= 0) grids.splice(index, 1);
      gridEvents.push(`-${name}`);
    },
    record: (entry) => entries.push(entry),
  };
  return { runner, writer, events, notices, statuses, progress, written, entries, moves, gridEvents, records, grids };
}

const sorted = (id: number, over: Partial<RawSort> = {}): RawSort => ({
  id,
  grid: "Travel",
  folder: "",
  new_grid: "",
  icon: "",
  ...over,
});

const pending = (store: PendingStore): PendingStore => store;

describe("DescribeRunner", () => {
  it("writes each answer and records the run as one undo step", async () => {
    const h = harness({ paths: ["a.md", "b.md"] });
    await h.runner.describe(["a.md", "b.md"], h.writer);
    expect(h.written.map(([path]) => path)).toEqual(["a.md", "b.md"]);
    expect(h.written[0][1]).toEqual({ caption: "Caption 0.", media_text: "", categories: ["design"] });
    expect(h.entries.map((e) => e.label)).toEqual(["Describe 2 clippings"]);
    expect(h.notices.at(-1)).toBe("Oriko: 2 described");
  });

  it("keeps undo and fails only the rest when a batch throws", async () => {
    const h = harness({
      paths: ["a.md", "b.md", "c.md"],
      prepare: async (path, id) => {
        if (path === "b.md") throw new Error("read failed");
        return { id, path, image: null, title: path, description: "", domain: "", body: "" };
      },
    });
    await h.runner.describe(["a.md", "b.md", "c.md"], h.writer);
    expect(h.written.map(([path]) => path)).toEqual(["a.md", "c.md"]);
    expect(h.entries).toHaveLength(1);
    expect(h.runner.context([]).failed).toBe(1);
    expect(h.notices.at(-1)).toBe("Oriko: 2 described, 1 failed");
  });

  it("halts after a rate limit that outlasts one wait", async () => {
    const h = harness({
      paths: ["a.md", "b.md"],
      run: async () => ({ ok: false, failure: "rate-limit", message: "429" }),
    });
    await h.runner.describe(["a.md", "b.md"], h.writer);
    expect(h.events.filter((e) => e.startsWith("run:"))).toHaveLength(2);
    expect(h.events).toContain("wait");
    expect(h.notices.at(-1)).toBe(HALTS["rate-limit"]);
  });

  it("halts at once when Claude Code is missing", async () => {
    const h = harness({
      paths: ["a.md", "b.md"],
      run: async () => ({ ok: false, failure: "not-found", message: "Claude Code was not found" }),
    });
    await h.runner.describe(["a.md", "b.md"], h.writer);
    expect(h.events.filter((e) => e.startsWith("run:"))).toHaveLength(1);
    expect(h.notices.at(-1)).toBe(HALTS["not-found"]);
  });

  it("halts at once on a refused key, an empty account, or third-party billing", async () => {
    for (const failure of ["key-rejected", "no-credit", "third-party"] as const) {
      const h = harness({
        paths: ["a.md", "b.md"],
        run: async () => ({ ok: false, failure, message: failure }),
      });
      await h.runner.describe(["a.md", "b.md"], h.writer);
      expect(h.events.filter((e) => e.startsWith("run:"))).toHaveLength(1);
      expect(h.notices.at(-1)).toBe(HALTS[failure]);
    }
  });

  it("halts at once on an Power-Up license, device, allowance or availability problem", async () => {
    for (const failure of ["license-rejected", "license-inactive", "device-limit", "allowance-used", "plus-unavailable", "plus-refused"] as const) {
      const h = harness({
        paths: ["a.md", "b.md"],
        run: async () => ({ ok: false, failure, message: failure }),
      });
      await h.runner.describe(["a.md", "b.md"], h.writer);
      expect(h.events.filter((e) => e.startsWith("run:"))).toHaveLength(1);
      expect(h.notices.at(-1)).toBe(HALTS[failure]);
    }
  });

  it("keeps a batch already on its way when another lane halts the run, since it was paid for", async () => {
    const h = harness({
      paths: ["a.md", "b.md"],
      concurrency: 2,
      run: async (jobs) => {
        if (jobs[0].path === "a.md") {
          await new Promise((resolve) => setTimeout(resolve, 5));
          return { ok: false, failure: "allowance-used", message: "used" };
        }
        await new Promise((resolve) => setTimeout(resolve, 30));
        return { ok: true, results: jobs.map((job) => answer(job.id)) };
      },
    });
    await h.runner.describe(["a.md", "b.md"], h.writer);
    expect(h.written.map(([path]) => path)).toEqual(["b.md"]);
    expect(h.notices.at(-1)).toBe(HALTS["allowance-used"]);
  });

  it("keeps a lone clip's answer that lands after another lane halts the run", async () => {
    let bCalls = 0;
    const h = harness({
      paths: ["a.md", "b.md"],
      concurrency: 2,
      run: async (jobs) => {
        if (jobs[0].path === "a.md") {
          await new Promise((resolve) => setTimeout(resolve, 10));
          return { ok: false, failure: "allowance-used", message: "used" };
        }
        bCalls++;
        if (bCalls === 1) return { ok: false, failure: "error", message: "bad batch" };
        await new Promise((resolve) => setTimeout(resolve, 30));
        return { ok: true, results: [answer(0)] };
      },
    });
    await h.runner.describe(["a.md", "b.md"], h.writer);
    expect(h.written.map(([path]) => path)).toEqual(["b.md"]);
  });

  it("fails the clips still waiting for a one-by-one retry when the run halts, so Retry failed finds them", async () => {
    const h = harness({
      paths: ["x.md", "y.md", "z.md"],
      concurrency: 2,
      batchSize: 2,
      run: async (jobs) => {
        if (jobs.some((job) => job.path === "z.md")) {
          await new Promise((resolve) => setTimeout(resolve, 15));
          return { ok: false, failure: "allowance-used", message: "used" };
        }
        if (jobs.length === 2) return { ok: false, failure: "error", message: "bad batch" };
        await new Promise((resolve) => setTimeout(resolve, 30));
        return { ok: true, results: [answer(0)] };
      },
    });
    await h.runner.describe(["x.md", "y.md", "z.md"], h.writer);
    expect(h.written.map(([path]) => path)).toEqual(["x.md"]);
    expect(h.statuses).toContain("failed:y.md");
  });

  it("fails what a batch landing after a halt didn't label, so Retry failed finds it", async () => {
    const h = harness({
      paths: ["a.md", "b.md", "c.md"],
      concurrency: 3,
      run: async (jobs) => {
        if (jobs[0].path === "a.md") return { ok: false, failure: "allowance-used", message: "used" };
        await new Promise((resolve) => setTimeout(resolve, 20));
        if (jobs[0].path === "b.md") return { ok: true, results: [] };
        return { ok: false, failure: "error", message: "bad batch" };
      },
    });
    await h.runner.describe(["a.md", "b.md", "c.md"], h.writer);
    expect(h.statuses).toEqual(expect.arrayContaining(["failed:b.md", "failed:c.md"]));
  });

  it("says why a run halted the moment it does, not once the last batch lands", async () => {
    let release: () => void = () => undefined;
    const h = harness({
      paths: ["a.md", "b.md"],
      concurrency: 2,
      run: async (jobs) => {
        if (jobs[0].path === "a.md") return { ok: false, failure: "plus-unavailable", message: "down" };
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return { ok: true, results: jobs.map((job) => answer(job.id)) };
      },
    });
    const done = h.runner.describe(["a.md", "b.md"], h.writer);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(h.notices).toEqual([HALTS["plus-unavailable"]]);
    release();
    await done;
    expect(h.notices).toEqual([HALTS["plus-unavailable"]]);
  });

  it("drops a batch on its way when the user stops the run", async () => {
    let release: () => void = () => undefined;
    const h = harness({
      paths: ["a.md"],
      run: (jobs) =>
        new Promise((resolve) => {
          release = () => resolve({ ok: true, results: jobs.map((job) => answer(job.id)) });
        }),
    });
    const done = h.runner.describe(["a.md"], h.writer);
    await new Promise((resolve) => setTimeout(resolve, 5));
    h.runner.stop();
    release();
    await done;
    expect(h.written).toEqual([]);
  });

  it("doesn't blame Claude for a limit Power-Up may have set", () => {
    expect(HALTS["rate-limit"]).not.toMatch(/Claude/);
  });

  it("fails a lost batch without retrying its clips one by one, which would charge them twice", async () => {
    const h = harness({
      paths: ["a.md", "b.md"],
      run: async () => ({ ok: false, failure: "batch-lost", message: "Power-Up did not answer in time" }),
    });
    await h.runner.describe(["a.md", "b.md"], h.writer);
    // The harness batches one clip at a time: one call each, and no second.
    expect(h.events.filter((e) => e.startsWith("run:"))).toEqual(["run:a.md", "run:b.md"]);
    expect(h.runner.context([]).failed).toBe(2);
  });

  it("points a stopped Claude Code run at the API-key engine", () => {
    expect(HALTS["third-party"]).toMatch(/API key/);
    expect(HALTS["not-logged-in"]).toMatch(/API key/);
  });

  it("saves suggestions as each batch finishes", async () => {
    const h = harness({
      paths: ["a.md", "b.md"],
      run: async (jobs) => ({
        ok: true,
        results: jobs.map((job) => answer(job.id, { categories: [], proposals: [{ term: "food", definition: "D" }] })),
      }),
    });
    await h.runner.describe(["a.md", "b.md"], h.writer);
    expect(h.events.indexOf("save")).toBeGreaterThan(-1);
    expect(h.events.indexOf("save")).toBeLessThan(h.events.indexOf("run:b.md"));
  });

  it("counts only this run's suggestions in its summary", async () => {
    const h = harness({
      paths: ["a.md"],
      run: async (jobs) => ({
        ok: true,
        results: jobs.map((job) => answer(job.id, { categories: [], proposals: [{ term: "food", definition: "D" }] })),
      }),
    });
    h.runner.setPending(pending({ terms: [{ term: "old", definition: "", paths: ["x.md"] }], fallbacks: {}, grids: [], unsorted: [] }));
    await h.runner.describe(["a.md"], h.writer);
    expect(h.notices.at(-1)).toBe("Oriko: 1 described, 1 category to review");
    expect(h.runner.context([]).review?.total).toBe(2);
  });

  it("leaves a filed clipping out of the suggestions", async () => {
    const h = harness({
      filed: [rec("filed.md", ["design"])],
      run: async (jobs) => ({
        ok: true,
        results: jobs.map((job) => answer(job.id, { proposals: [{ term: "food", definition: "D" }] })),
      }),
    });
    await h.runner.describe(["filed.md"], h.writer);
    expect(h.runner.context([]).review).toBeNull();
    expect(h.written[0][1]).toEqual({ caption: "Caption 0.", media_text: "" });
  });

  it("refuses to apply a review while a run is going", async () => {
    let release: (outcome: RunOutcome) => void = () => undefined;
    const h = harness({
      paths: ["a.md", "b.md"],
      run: (jobs) =>
        jobs[0].path === "a.md"
          ? new Promise<RunOutcome>((resolve) => (release = resolve))
          : allGood(jobs),
    });
    h.runner.setPending(pending({ terms: [{ term: "food", definition: "", paths: ["b.md"] }], fallbacks: {}, grids: [], unsorted: [] }));
    h.runner.shown();
    h.runner.toggle("b.md", "food");
    const running = h.runner.describe(["a.md"], h.writer);
    await new Promise((r) => setTimeout(r, 0));
    await h.runner.apply(h.writer);
    expect(h.written).toEqual([]);
    expect(h.notices.at(-1)).toBe("Oriko: wait for describing to finish, then apply the review");
    release({ ok: true, results: [answer(0)] });
    await running;
  });

  it("reports skipped clippings and keeps failed writes for the next review", async () => {
    const h = harness({
      paths: ["b.md", "c.md"],
      write: async (path, values) => {
        if (path === "b.md") return false;
        return Boolean(values);
      },
    });
    h.runner.setPending(
      pending({ terms: [{ term: "food", definition: "D", paths: ["a.md", "b.md", "c.md"] }], fallbacks: {}, grids: [], unsorted: [] })
    );
    for (const path of ["a.md", "b.md", "c.md"]) {
      if (path !== "a.md") h.runner.step(1);
      else h.runner.shown();
      h.runner.toggle(path, "food");
    }
    await h.runner.apply(h.writer);
    expect(h.notices.at(-1)).toBe(
      "Oriko: categories updated on 1 clipping, 1 skipped (renamed or deleted), 1 failed (kept for the next review)"
    );
    const review = h.runner.context([]).review;
    expect(review?.total).toBe(1);
    expect(review?.path).toBe("b.md");
    expect(review?.terms).toEqual([{ term: "food", definition: "D", ticked: true }]);
  });

  it("applies only the clips that were reviewed and keeps the rest", async () => {
    const h = harness({ paths: ["a.md", "b.md"] });
    h.runner.setPending(
      pending({ terms: [{ term: "food", definition: "D", paths: ["a.md", "b.md"] }], fallbacks: {}, grids: [], unsorted: [] })
    );
    h.runner.shown();
    h.runner.toggle("a.md", "food");
    await h.runner.apply(h.writer);
    expect(h.written).toEqual([["a.md", { categories: ["food"] }]]);
    expect(h.entries.map((e) => e.label)).toEqual(["Apply 1 suggested label"]);
    expect(h.runner.context([]).review?.path).toBe("b.md");
  });

  it("shows the current clip and its ticks in the context", () => {
    const h = harness();
    h.runner.setPending(pending({ terms: [{ term: "food", definition: "D", paths: ["a.md"] }], fallbacks: {}, grids: [], unsorted: [] }));
    h.runner.shown();
    h.runner.toggle("a.md", "food");
    expect(h.runner.context([]).review).toEqual({
      position: 1,
      total: 1,
      path: "a.md",
      terms: [{ term: "food", definition: "D", ticked: true }],
      grid: null,
      // a.md isn't on this wall, so there is nothing to move.
      canMove: false,
      counts: { labels: 1, grids: 0, clips: 1 },
    });
  });

  it("discards the clip on show and moves to the next", async () => {
    const h = harness({ paths: ["a.md", "b.md"] });
    h.runner.setPending(
      pending({ terms: [{ term: "food", definition: "D", paths: ["a.md", "b.md"] }], fallbacks: { "a.md": "media" }, grids: [], unsorted: [] })
    );
    h.runner.shown();
    h.runner.toggle("a.md", "food");
    await h.runner.discardClip(h.writer);
    expect(h.written).toEqual([["a.md", { categories: ["media"] }]]);
    expect(h.entries.map((e) => e.label)).toEqual(["Discard suggestions for 1 clip"]);
    const review = h.runner.context([]).review;
    expect(review?.path).toBe("b.md");
    expect(review?.total).toBe(1);
  });

  it("discards every suggestion at once and the review goes away", async () => {
    const h = harness({ paths: ["a.md", "b.md"] });
    h.runner.setPending(
      pending({
        terms: [{ term: "food", definition: "D", paths: ["a.md", "b.md"] }],
        fallbacks: { "a.md": "media", "b.md": "reference" }, grids: [], unsorted: []
      })
    );
    h.runner.shown();
    h.runner.toggle("a.md", "food");
    await h.runner.discardAll(h.writer);
    expect(h.written).toEqual([
      ["a.md", { categories: ["media"] }],
      ["b.md", { categories: ["reference"] }],
    ]);
    expect(h.runner.context([]).review).toBeNull();
    expect(h.events.at(-1)).toBe("save");
    expect(h.notices.at(-1)).toBe("Oriko: suggestions discarded");
  });

  it("stops when asked and keeps what it wrote", async () => {
    let release: (outcome: RunOutcome) => void = () => undefined;
    const h = harness({
      paths: ["a.md", "b.md"],
      run: (jobs) =>
        jobs[0].path === "b.md" ? new Promise<RunOutcome>((resolve) => (release = resolve)) : allGood(jobs),
      cancelAll: () => release({ ok: false, failure: "error", message: "killed" }),
    });
    const running = h.runner.describe(["a.md", "b.md"], h.writer);
    while (!h.events.includes("run:b.md")) await new Promise((r) => setTimeout(r, 0));
    h.runner.stop();
    await running;
    expect(h.written.map(([path]) => path)).toEqual(["a.md"]);
    expect(h.entries).toHaveLength(1);
    expect(h.notices.at(-1)).toBe("Oriko: 1 described (stopped)");
  });
});

describe("DescribeRunner on the wall", () => {
  it("marks each clip describing as its call goes out, then labelled with what it added", async () => {
    const h = harness({ paths: ["a.md", "b.md"] });
    await h.runner.describe(["a.md", "b.md"], h.writer);
    expect(h.statuses).toEqual([
      "describing:a.md",
      "labelled:a.md:design:0",
      "describing:b.md",
      "labelled:b.md:design:0",
    ]);
  });

  it("says how many suggestions a clip left for review", async () => {
    const h = harness({
      paths: ["a.md"],
      run: async (jobs) => ({
        ok: true,
        results: jobs.map((job) => answer(job.id, { proposals: [{ term: "food", definition: "D" }] })),
      }),
    });
    await h.runner.describe(["a.md"], h.writer, { selected: true });
    expect(h.statuses.at(-1)).toBe("labelled:a.md:design:1");
  });

  it("marks a clip failed when no call could describe it", async () => {
    const h = harness({ paths: ["a.md"], run: async () => ({ ok: false, failure: "error", message: "bad" }) });
    await h.runner.describe(["a.md"], h.writer);
    expect(h.statuses.at(-1)).toBe("failed:a.md");
  });

  it("clears a clip deleted since the run began", async () => {
    const h = harness({ paths: ["a.md"] });
    await h.runner.describe(["a.md", "gone.md"], h.writer);
    expect(h.statuses).toContain("cleared:gone.md");
  });

  it("clears what was still in flight when the run stops", async () => {
    let release: (outcome: RunOutcome) => void = () => undefined;
    const h = harness({
      paths: ["a.md", "b.md", "c.md"],
      run: (jobs) =>
        jobs[0].path === "b.md" ? new Promise<RunOutcome>((resolve) => (release = resolve)) : allGood(jobs),
      cancelAll: () => release({ ok: false, failure: "error", message: "killed" }),
    });
    const running = h.runner.describe(["a.md", "b.md", "c.md"], h.writer);
    while (!h.events.includes("run:b.md")) await new Promise((r) => setTimeout(r, 0));
    h.runner.stop();
    await running;
    expect(h.statuses.slice(-2)).toEqual(["cleared:b.md", "cleared:c.md"]);
  });

  it("counts up as clips finish and takes the count down at the end", async () => {
    const h = harness({ paths: ["a.md", "b.md"] });
    await h.runner.describe(["a.md", "b.md"], h.writer);
    expect(h.progress).toEqual(["0/2", "1/2", "2/2", null]);
  });

  it("closes a halted run with the reason alone, no summary", async () => {
    const h = harness({
      paths: ["a.md"],
      run: async () => ({ ok: false, failure: "not-logged-in", message: "Not logged in" }),
    });
    await h.runner.describe(["a.md"], h.writer);
    expect(h.notices).toEqual([HALTS["not-logged-in"]]);
  });
});

describe("DescribeRunner depth", () => {
  it("sends the chosen depth to the engine", async () => {
    const h = harness({ paths: ["a.md"] });
    await h.runner.describe(["a.md"], h.writer, { depth: "specific" });
    expect(h.events).toContain("depth:specific");
  });

  it("uses Standard when no depth is given", async () => {
    const h = harness({ paths: ["a.md"] });
    await h.runner.describe(["a.md"], h.writer);
    expect(h.events).toContain("depth:standard");
  });

  it("adds a specific label to a selected clipping that already has some", async () => {
    const h = harness({
      filed: [rec("reel.md", ["gear", "shopping"]), rec("tv.md", ["projector"])],
      run: async (jobs) => ({
        ok: true,
        results: jobs.map((job) => answer(job.id, { categories: ["gear", "projector"] })),
      }),
    });
    await h.runner.describe(["reel.md"], h.writer, { depth: "specific", selected: true });
    expect(h.written[0][1].categories).toEqual(["gear", "shopping", "projector"]);
  });

  it("puts a new specific term up for review on a selected clipping", async () => {
    const h = harness({
      filed: [rec("reel.md", ["gear", "shopping"])],
      run: async (jobs) => ({
        ok: true,
        results: jobs.map((job) =>
          answer(job.id, { categories: ["gear"], proposals: [{ term: "projector", definition: "Projectors." }] })
        ),
      }),
    });
    await h.runner.describe(["reel.md"], h.writer, { depth: "specific", selected: true });
    expect(h.written[0][1]).toEqual({ caption: "Caption 0.", media_text: "" });
    expect(h.runner.context([]).review?.path).toBe("reel.md");
    expect(h.runner.context([]).review?.terms).toEqual([
      { term: "projector", definition: "Projectors.", ticked: false },
    ]);
  });

  it("retries failed clippings at the depth they were asked for", async () => {
    let calls = 0;
    const h = harness({
      paths: ["a.md"],
      run: async (jobs) => {
        calls++;
        // A failed batch of one is retried once on its own before it counts as failed.
        return calls <= 2 ? { ok: false, failure: "error", message: "x" } : allGood(jobs);
      },
    });
    await h.runner.describe(["a.md"], h.writer, { depth: "broad" });
    await h.runner.retryFailed(h.writer);
    expect(h.events.filter((e) => e.startsWith("depth:"))).toEqual(["depth:broad", "depth:broad", "depth:broad"]);
  });
});

describe("DescribeRunner sorting", () => {
  const GRIDS: GridSpace[] = [
    { name: "Travel", icon: "plane" },
    { name: "Manga", icon: "book-open" },
    { name: "iOS Design", icon: "star", rules: { categories: ["ios", "design"] } },
  ];
  const described = (path: string, over: Partial<ClippingRecord> = {}): ClippingRecord => ({
    ...rec(path),
    properties: { caption: [`About ${path}.`] },
    ...over,
  });
  const grids = () => GRIDS.map((g) => ({ ...g }));

  it("sorts what Describe described when sorting after describing is on", async () => {
    const h = harness({ paths: ["a.md", "b.md"], grids: grids(), sortAfter: true });
    await h.runner.describe(["a.md", "b.md"], h.writer);
    expect(h.events.filter((e) => e.startsWith("sort:"))).toEqual(["sort:a.md,b.md"]);
    expect(h.moves).toEqual(["a.md→Travel/", "b.md→Travel/"]);
    expect(h.entries.map((e) => e.label)).toEqual(["Describe 2 clippings", "Sort 2 clippings into grids"]);
    expect(h.progress).toContain("sort 2/2");
    expect(h.notices.at(-1)).toBe("Oriko: 2 described, sorted 2");
  });

  it("leaves Describe alone when sorting after describing is off", async () => {
    const h = harness({ paths: ["a.md"], grids: grids() });
    await h.runner.describe(["a.md"], h.writer);
    expect(h.events.some((e) => e.startsWith("sort:"))).toBe(false);
    expect(h.notices.at(-1)).toBe("Oriko: 1 described");
  });

  it("never sorts a clip that is already on a grid, even one it just described", async () => {
    const h = harness({ extra: [described("filed.md", { grid: "Manga" })], grids: grids(), sortAfter: true, paths: ["a.md"] });
    await h.runner.describe(["filed.md", "a.md"], h.writer, { selected: true });
    expect(h.events.filter((e) => e.startsWith("sort:"))).toEqual(["sort:a.md"]);
  });

  it("describes the clips with no caption first, then sorts every loose one", async () => {
    const h = harness({ paths: ["new.md"], extra: [described("old.md"), described("filed.md", { grid: "Manga" })], grids: grids() });
    await h.runner.sort(["new.md", "old.md", "filed.md"], h.writer);
    expect(h.events.filter((e) => e.startsWith("run:") || e.startsWith("sort:"))).toEqual(["run:new.md", "sort:new.md,old.md"]);
    expect(h.moves).toEqual(["new.md→Travel/", "old.md→Travel/"]);
  });

  it("files into a folder on the chosen grid, and leaves a clip with no fitting grid in home", async () => {
    const h = harness({
      extra: [described("a.md"), described("b.md"), described("c.md")],
      grids: grids(),
      sort: async (jobs) => ({
        ok: true,
        results: [
          sorted(jobs[0].id, { folder: "Japan" }),
          sorted(jobs[1].id, { grid: "" }),
          sorted(jobs[2].id, { grid: "iOS Design" }),
        ],
      }),
    });
    await h.runner.sort(["a.md", "b.md", "c.md"], h.writer);
    expect(h.moves).toEqual(["a.md→Travel/Japan"]);
    expect(h.notices.at(-1)).toBe("Oriko: Sorted 1");
  });

  it("sends the first batch alone, then offers the grids it suggested to the rest", async () => {
    const h = harness({
      extra: ["a", "b", "c", "d"].map((p) => described(`${p}.md`)),
      grids: grids(),
      sortBatchSize: 2,
      sort: async (jobs) => ({
        ok: true,
        results: jobs.map((job) => sorted(job.id, { grid: "", new_grid: "Recipes", icon: "utensils" })),
      }),
    });
    await h.runner.sort(["a.md", "b.md", "c.md", "d.md"], h.writer);
    expect(h.events.filter((e) => e.startsWith("sort:") || e.startsWith("suggested:"))).toEqual([
      "sort:a.md,b.md",
      "sort:c.md,d.md",
      "suggested:Recipes",
    ]);
    const review = h.runner.context([]).review;
    expect(review?.grid).toEqual({ name: "Recipes", icon: "utensils", ticked: false, picked: false, exists: false });
    expect(review?.total).toBe(4);
    expect(h.moves).toEqual([]);
    expect(h.notices.at(-1)).toBe("Oriko: Nothing sorted");
  });

  it("turns a suggestion naming an existing grid into a move", async () => {
    const h = harness({
      extra: [described("a.md")],
      grids: grids(),
      sort: async (jobs) => ({ ok: true, results: [sorted(jobs[0].id, { grid: "", new_grid: "travels" })] }),
    });
    await h.runner.sort(["a.md"], h.writer);
    expect(h.moves).toEqual(["a.md→Travel/"]);
    expect(h.runner.context([]).review).toBeNull();
  });

  it("does nothing when there is no grid to file onto", async () => {
    const h = harness({ extra: [described("a.md")], grids: [] });
    await h.runner.sort(["a.md"], h.writer);
    expect(h.events.some((e) => e.startsWith("sort:"))).toBe(false);
  });

  it("leaves a clip someone filed by hand while its batch was out", async () => {
    let h: Harness | null = null;
    h = harness({
      extra: [described("a.md"), described("b.md")],
      grids: grids(),
      sort: async (jobs) => {
        const record = h?.records.get("a.md");
        if (record) h?.records.set("a.md", { ...record, grid: "Manga" });
        return { ok: true, results: jobs.map((job) => sorted(job.id)) };
      },
    });
    await h.runner.sort(["a.md", "b.md"], h.writer);
    expect(h.moves).toEqual(["b.md→Travel/"]);
  });

  it("retries a batch's missing answers once, together, and fails what is still missing", async () => {
    let call = 0;
    const h = harness({
      extra: [described("a.md"), described("b.md"), described("c.md")],
      grids: grids(),
      sort: async () => {
        call++;
        // First the batch answers only a; the retry of b and c answers only b (now id 0).
        return { ok: true, results: call === 1 ? [sorted(0)] : [sorted(0, { grid: "Manga" })] };
      },
    });
    await h.runner.sort(["a.md", "b.md", "c.md"], h.writer);
    expect(h.events.filter((e) => e.startsWith("sort:"))).toEqual(["sort:a.md,b.md,c.md", "sort:b.md,c.md"]);
    expect(h.moves).toEqual(["a.md→Travel/", "b.md→Manga/"]);
    expect(h.runner.context([]).failed).toBe(1);
  });

  it("halts on a failure that would fail every batch, and retries what it missed in the sort phase", async () => {
    let fail = true;
    const h = harness({
      extra: [described("a.md")],
      grids: grids(),
      sort: async (jobs) =>
        fail
          ? { ok: false, failure: "allowance-used", message: "used" }
          : { ok: true, results: jobs.map((job) => sorted(job.id)) },
    });
    await h.runner.sort(["a.md"], h.writer);
    expect(h.notices).toContain(HALTS["allowance-used"]);
    expect(h.runner.context([]).failed).toBe(1);
    fail = false;
    await h.runner.retryFailed(h.writer);
    expect(h.events.filter((e) => e.startsWith("run:"))).toEqual([]);
    expect(h.moves).toEqual(["a.md→Travel/"]);
  });

  it("undoes a sort by putting each clip back where it was", async () => {
    const h = harness({ extra: [described("a.md", { grid: "Old grid" }), described("b.md")], grids: grids() });
    await h.runner.sort(["a.md", "b.md"], h.writer);
    await h.entries[0].undo();
    expect(h.moves.slice(2)).toEqual(["a.md→Old grid/", "b.md→/"]);
    await h.entries[0].redo();
    expect(h.moves.slice(4)).toEqual(["a.md→Travel/", "b.md→Travel/"]);
  });

  it("makes an approved grid, moves its clips onto it, and takes both back on undo", async () => {
    const h = harness({
      extra: [described("a.md"), described("b.md")],
      grids: grids(),
      sort: async (jobs) => ({ ok: true, results: jobs.map((job) => sorted(job.id, { grid: "", new_grid: "Recipes", icon: "utensils" })) }),
    });
    await h.runner.sort(["a.md", "b.md"], h.writer);
    h.runner.shown();
    h.runner.toggleGrid("a.md");
    h.runner.step(1);
    await h.runner.apply(h.writer);
    expect(h.gridEvents).toEqual(["+Recipes"]);
    expect(h.moves).toEqual(["a.md→Recipes/"]);
    expect(h.notices.at(-1)).toBe("Oriko: 1 clipping moved to Recipes");
    // b was seen and left unticked: its suggestion is dropped and it stays in home.
    expect(h.runner.context([]).review).toBeNull();
    const apply = h.entries.at(-1);
    expect(apply?.label).toBe("Apply 1 new grid");
    await apply?.undo();
    expect(h.moves.at(-1)).toBe("a.md→/");
    expect(h.gridEvents.at(-1)).toBe("-Recipes");
  });

  it("files approved clips onto a grid of that name made since, instead of making another", async () => {
    const h = harness({
      extra: [described("a.md")],
      grids: grids(),
      sort: async (jobs) => ({ ok: true, results: [sorted(jobs[0].id, { grid: "", new_grid: "Recipes" })] }),
    });
    await h.runner.sort(["a.md"], h.writer);
    h.grids.push({ name: "recipes", icon: "star" });
    h.runner.shown();
    h.runner.toggleGrid("a.md");
    await h.runner.apply(h.writer);
    expect(h.gridEvents).toEqual([]);
    expect(h.moves).toEqual(["a.md→recipes/"]);
  });

  it("skips an approved clip that was filed by hand since it was suggested", async () => {
    const h = harness({
      extra: [described("a.md")],
      grids: grids(),
      sort: async (jobs) => ({ ok: true, results: [sorted(jobs[0].id, { grid: "", new_grid: "Recipes" })] }),
    });
    await h.runner.sort(["a.md"], h.writer);
    const record = h.records.get("a.md");
    if (record) h.records.set("a.md", { ...record, grid: "Manga" });
    h.runner.shown();
    h.runner.toggleGrid("a.md");
    await h.runner.apply(h.writer);
    expect(h.gridEvents).toEqual([]);
    expect(h.notices.at(-1)).toBe("Oriko: categories updated on 0 clippings, 1 skipped (renamed, deleted or already filed)");
  });

  it("discards a suggested grid with the rest of the clip's suggestions", async () => {
    const h = harness({
      extra: [described("a.md")],
      grids: grids(),
      sort: async (jobs) => ({ ok: true, results: [sorted(jobs[0].id, { grid: "", new_grid: "Recipes" })] }),
    });
    await h.runner.sort(["a.md"], h.writer);
    await h.runner.discardAll(h.writer);
    expect(h.runner.context([]).review).toBeNull();
  });
});

describe("DescribeRunner sorting, quietly", () => {
  it("says nothing about sorting when everything it described was already filed", async () => {
    const h = harness({
      extra: [{ ...rec("filed.md"), grid: "Manga" }],
      grids: [{ name: "Manga", icon: "book-open" }],
      sortAfter: true,
    });
    await h.runner.describe(["filed.md"], h.writer);
    expect(h.notices.at(-1)).toBe("Oriko: 1 described");
  });
});

describe("DescribeRunner picking a grid in the review", () => {
  const described = (path: string): ClippingRecord => ({ ...rec(path), properties: { caption: [`About ${path}.`] } });
  const suggestRecipes = async (jobs: SortJob[]) => ({
    ok: true as const,
    results: jobs.map((job) => sorted(job.id, { grid: "", new_grid: "Recipes", icon: "utensils" })),
  });

  it("moves the clip onto an existing grid typed in place of the suggestion, making no grid", async () => {
    const h = harness({ extra: [described("a.md")], grids: [{ name: "Travel", icon: "plane" }], sort: suggestRecipes });
    await h.runner.sort(["a.md"], h.writer);
    h.runner.shown();
    h.runner.pickGrid("a.md", "travel");
    expect(h.runner.context([]).review?.grid).toEqual({ name: "Travel", icon: "plane", ticked: true, picked: true, exists: true });
    await h.runner.apply(h.writer);
    expect(h.gridEvents).toEqual([]);
    expect(h.moves).toEqual(["a.md→Travel/"]);
  });

  it("makes a typed new grid on apply, and takes it away on undo", async () => {
    const h = harness({ extra: [described("a.md")], grids: [{ name: "Travel", icon: "plane" }], sort: suggestRecipes });
    await h.runner.sort(["a.md"], h.writer);
    h.runner.shown();
    h.runner.pickGrid("a.md", "Desserts");
    expect(h.runner.context([]).review?.grid).toMatchObject({ name: "Desserts", icon: "layout-grid", exists: false });
    await h.runner.apply(h.writer);
    expect(h.gridEvents).toEqual(["+Desserts"]);
    expect(h.moves).toEqual(["a.md→Desserts/"]);
    await h.entries.at(-1)?.undo();
    expect(h.gridEvents.at(-1)).toBe("-Desserts");
  });

  it("goes back to the suggestion, with its icon, when its name is typed again", async () => {
    const h = harness({ extra: [described("a.md")], grids: [{ name: "Travel", icon: "plane" }], sort: suggestRecipes });
    await h.runner.sort(["a.md"], h.writer);
    h.runner.pickGrid("a.md", "Travel");
    h.runner.pickGrid("a.md", "Recipes");
    expect(h.runner.context([]).review?.grid).toEqual({ name: "Recipes", icon: "utensils", ticked: true, picked: false, exists: false });
  });

  it("files a clip that had only label suggestions onto a grid typed for it", async () => {
    const h = harness({ paths: ["a.md"], grids: [{ name: "Travel", icon: "plane" }] });
    h.runner.setPending(pending({ terms: [{ term: "food", definition: "", paths: ["a.md"] }], fallbacks: {}, grids: [], unsorted: [] }));
    expect(h.runner.context([]).review?.canMove).toBe(true);
    h.runner.shown();
    h.runner.pickGrid("a.md", "Travel");
    await h.runner.apply(h.writer);
    expect(h.moves).toEqual(["a.md→Travel/"]);
  });
});

describe("DescribeRunner: grids read once, and clips left for the review", () => {
  const described = (path: string, over: Partial<ClippingRecord> = {}): ClippingRecord => ({
    ...rec(path),
    properties: { caption: [`About ${path}.`] },
    ...over,
  });

  it("shows every batch the grids as they stood when the sort began", async () => {
    const counts: number[] = [];
    const h = harness({
      extra: [described("t.md", { grid: "Travel" }), ...["a", "b", "c", "d"].map((p) => described(`${p}.md`))],
      grids: [{ name: "Travel", icon: "plane" }],
      sortBatchSize: 2,
      sort: async (jobs, setup) => {
        counts.push(setup.destinations[0].count);
        return { ok: true, results: jobs.map((job) => sorted(job.id)) };
      },
    });
    await h.runner.sort(["a.md", "b.md", "c.md", "d.md"], h.writer);
    expect(h.moves).toHaveLength(4);
    // Two moved into Travel by the first batch, but the second still sees the one it held.
    expect(counts).toEqual([1, 1]);
  });

  it("keeps a clip no grid fits in the review, where a grid can be picked for it", async () => {
    const h = harness({
      extra: [described("a.md")],
      grids: [{ name: "Travel", icon: "plane" }],
      sort: async (jobs) => ({ ok: true, results: [sorted(jobs[0].id, { grid: "" })] }),
    });
    await h.runner.sort(["a.md"], h.writer);
    const review = h.runner.context([]).review;
    expect(review).toMatchObject({ path: "a.md", terms: [], grid: null, canMove: true });
    h.runner.shown();
    h.runner.pickGrid("a.md", "Travel");
    await h.runner.apply(h.writer);
    expect(h.moves).toEqual(["a.md→Travel/"]);
    expect(h.runner.context([]).review).toBeNull();
  });

  it("lets a clip with no grid go on apply when nothing is picked, leaving it in home", async () => {
    const h = harness({
      extra: [described("a.md")],
      grids: [{ name: "Travel", icon: "plane" }],
      sort: async (jobs) => ({ ok: true, results: [sorted(jobs[0].id, { grid: "" })] }),
    });
    await h.runner.sort(["a.md"], h.writer);
    h.runner.shown();
    await h.runner.apply(h.writer);
    expect(h.moves).toEqual([]);
    expect(h.runner.context([]).review).toBeNull();
  });

  it("drops a clip waiting on a grid once it has been filed by hand", async () => {
    const h = harness({ extra: [described("a.md", { grid: "Travel" })], grids: [{ name: "Travel", icon: "plane" }] });
    h.runner.setPending({ terms: [], fallbacks: {}, grids: [], unsorted: ["a.md"] });
    expect(h.runner.context([]).review).toBeNull();
  });

  it("takes a clip out of the clips waiting on a grid when a later sort files it", async () => {
    let fit = false;
    const h = harness({
      extra: [described("a.md")],
      grids: [{ name: "Travel", icon: "plane" }],
      sort: async (jobs) => ({ ok: true, results: [sorted(jobs[0].id, { grid: fit ? "Travel" : "" })] }),
    });
    await h.runner.sort(["a.md"], h.writer);
    fit = true;
    await h.runner.sort(["a.md"], h.writer);
    expect(h.runner.context([]).review).toBeNull();
  });
});

describe("DescribeRunner: what a sort shows on each tile", () => {
  const described = (path: string): ClippingRecord => ({ ...rec(path), properties: { caption: [`About ${path}.`] } });

  it("says where a clip is going before writing it, so its tile can stay for the flight", async () => {
    const order: string[] = [];
    let h: Harness | null = null;
    h = harness({
      extra: [described("a.md")],
      grids: [{ name: "Travel", icon: "plane" }],
      move: async (path) => {
        order.push(`move:${path}`);
        return true;
      },
    });
    const statuses = h.statuses;
    const before = statuses.length;
    const push = statuses.push.bind(statuses);
    statuses.push = (...items: string[]) => {
      order.push(...items);
      return push(...items);
    };
    await h.runner.sort(["a.md"], h.writer);
    expect(order.filter((e) => e.startsWith("filed:") || e.startsWith("move:"))).toEqual(["filed:a.md", "move:a.md", "filed:a.md"]);
    expect(statuses.length).toBeGreaterThan(before);
  });

  it("shows a suggested grid and a clip no grid fits as their own steps", async () => {
    const h = harness({
      extra: [described("a.md"), described("b.md")],
      grids: [{ name: "Travel", icon: "plane" }],
      sort: async (jobs) => ({
        ok: true,
        results: [sorted(jobs[0].id, { grid: "", new_grid: "Recipes", icon: "utensils" }), sorted(jobs[1].id, { grid: "" })],
      }),
    });
    await h.runner.sort(["a.md", "b.md"], h.writer);
    expect(h.statuses).toContain("suggested:a.md");
    expect(h.statuses).toContain("unsorted:b.md");
  });

  it("lets a tile go when its move fails, after saying it was leaving", async () => {
    const h = harness({
      extra: [described("a.md")],
      grids: [{ name: "Travel", icon: "plane" }],
      move: async () => false,
    });
    await h.runner.sort(["a.md"], h.writer);
    const steps = h.statuses.filter((s) => s.endsWith(":a.md"));
    expect(steps.slice(-2)).toEqual(["filed:a.md", "failed:a.md"]);
  });
});

describe("DescribeRunner: icons for grids typed in the review", () => {
  it("gives a typed new grid the icon its name asks for", async () => {
    const h = harness({
      extra: [{ ...rec("a.md"), properties: { caption: ["About a."] } }],
      grids: [{ name: "Travel", icon: "plane" }],
      sort: async (jobs) => ({ ok: true, results: [sorted(jobs[0].id, { grid: "", new_grid: "Desserts", icon: "layout-grid" })] }),
    });
    await h.runner.sort(["a.md"], h.writer);
    h.runner.pickGrid("a.md", "Cooking");
    expect(h.runner.context([]).review?.grid).toMatchObject({ name: "Cooking", icon: "utensils", exists: false });
    h.runner.shown();
    await h.runner.apply(h.writer);
    expect(h.grids.find((g) => g.name === "Cooking")?.icon).toBe("utensils");
  });
});
