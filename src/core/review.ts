import type { Proposal } from "./claude-engine";
import { retainPending } from "./describe";
import type { PendingStore, ReviewWrite } from "./describe";
import type { GridProposal } from "./sort";

/**
 * The review, clip by clip: which clip is on show, which of its suggested
 * labels are ticked, and which clips have been seen. Apply writes only clips
 * that have been seen; the rest keep waiting. Pure, so the whole walk is
 * tested; the runner holds one and rebuilds it when a run adds suggestions.
 */

export interface ReviewClip {
  path: string;
  terms: Proposal[];
  /** A new grid Sort suggested for it, or null. */
  grid: GridProposal | null;
}

/** A suggested grid's clip, approved: the grid to make and the clip to move onto it. */
export interface ReviewMove {
  path: string;
  name: string;
  icon: string;
}

/**
 * Each clip waiting for review once, with its suggestions, in first-suggested
 * order: clips with suggested labels first, then those waiting only on a
 * grid, then those Sort found no grid for.
 */
export function reviewClips(store: PendingStore): ReviewClip[] {
  const clips = new Map<string, ReviewClip>();
  const clip = (path: string): ReviewClip => {
    let found = clips.get(path);
    if (!found) {
      found = { path, terms: [], grid: null };
      clips.set(path, found);
    }
    return found;
  };
  for (const t of store.terms) {
    for (const path of t.paths) clip(path).terms.push({ term: t.term, definition: t.definition });
  }
  for (const g of store.grids) {
    for (const path of g.paths) clip(path).grid = { name: g.name, icon: g.icon };
  }
  // Last: Sort found no grid for these, and they wait for one to be typed.
  for (const path of store.unsorted) clip(path);
  return [...clips.values()];
}

const pair = (path: string, term: string): string => `${path}\u0000${term}`;
/** A grid's tick, kept apart from any label that could share its name. */
const gridPair = (path: string, name: string): string => `${path}\u0000\u0001${name}`;

export class ReviewSession {
  readonly clips: ReviewClip[];
  private index = 0;
  private ticks = new Set<string>();
  private reviewed = new Set<string>();
  /** Grids picked in the review in place of a clip's suggestion, or for a clip that had none. */
  private picked = new Map<string, GridProposal>();

  /** Built from the store; `previous` carries its ticks, reviewed marks and place onto clips still waiting. */
  constructor(store: PendingStore, previous?: ReviewSession) {
    this.clips = reviewClips(store);
    if (!previous) return;
    for (const clip of this.clips) {
      if (previous.reviewed.has(clip.path)) this.reviewed.add(clip.path);
      for (const t of clip.terms) {
        if (previous.ticks.has(pair(clip.path, t.term))) this.ticks.add(pair(clip.path, t.term));
      }
      const pick = previous.picked.get(clip.path);
      if (pick) this.picked.set(clip.path, pick);
      const target = this.target(clip.path);
      if (target && previous.ticks.has(gridPair(clip.path, target.name))) {
        this.ticks.add(gridPair(clip.path, target.name));
      }
    }
    const at = previous.current()?.path;
    const found = at ? this.clips.findIndex((clip) => clip.path === at) : -1;
    // The clip on show was dropped (discarded): stay at its place, which is now the next clip.
    this.index = found >= 0 ? found : Math.min(previous.index, Math.max(0, this.clips.length - 1));
  }

  get position(): number {
    return this.clips.length > 0 ? this.index + 1 : 0;
  }

  get total(): number {
    return this.clips.length;
  }

  current(): ReviewClip | null {
    return this.clips[this.index] ?? null;
  }

  /** The clip on show has been seen, so apply may write it. */
  markShown(): void {
    const clip = this.current();
    if (clip) this.reviewed.add(clip.path);
  }

  step(delta: 1 | -1): void {
    if (this.clips.length === 0) return;
    this.index = Math.min(this.clips.length - 1, Math.max(0, this.index + delta));
  }

  toggle(path: string, term: string): void {
    const key = pair(path, term);
    if (this.ticks.has(key)) this.ticks.delete(key);
    else this.ticks.add(key);
  }

  isTicked(path: string, term: string): boolean {
    return this.ticks.has(pair(path, term));
  }

  /** The grid the clip would move onto: one picked in the review, else its suggestion. */
  target(path: string): (GridProposal & { picked: boolean }) | null {
    const pick = this.picked.get(path);
    if (pick) return { ...pick, picked: true };
    const grid = this.clips.find((c) => c.path === path)?.grid;
    return grid ? { ...grid, picked: false } : null;
  }

  /** Ticks or unticks moving the clip onto its grid. */
  toggleGrid(path: string): void {
    const target = this.target(path);
    if (!target) return;
    const key = gridPair(path, target.name);
    if (this.ticks.has(key)) this.ticks.delete(key);
    else this.ticks.add(key);
  }

  /**
   * Picks a different grid for the clip, typed in the review: one that
   * exists, or a new one to make on apply. Picking is choosing, so it ticks.
   */
  pick(path: string, grid: GridProposal): void {
    if (!this.clips.some((c) => c.path === path)) return;
    const before = this.target(path);
    if (before) this.ticks.delete(gridPair(path, before.name));
    const suggested = this.clips.find((c) => c.path === path)?.grid;
    if (suggested && suggested.name === grid.name) this.picked.delete(path);
    else this.picked.set(path, grid);
    this.ticks.add(gridPair(path, grid.name));
  }

  isGridTicked(path: string): boolean {
    const target = this.target(path);
    return target ? this.ticks.has(gridPair(path, target.name)) : false;
  }

  ticked(path: string): string[] {
    const clip = this.clips.find((c) => c.path === path);
    return clip ? clip.terms.filter((t) => this.isTicked(path, t.term)).map((t) => t.term) : [];
  }

  /** Ticked labels and grid moves on seen clips, and how many clips have been seen. */
  counts(): { labels: number; grids: number; clips: number } {
    const seen = this.clips.filter((clip) => this.reviewed.has(clip.path));
    return {
      labels: seen.reduce((n, clip) => n + this.ticked(clip.path).length, 0),
      grids: seen.filter((clip) => this.isGridTicked(clip.path)).length,
      clips: seen.length,
    };
  }

  /**
   * The approved grid moves: each seen clip whose suggested grid is ticked.
   * `movable` answers whether the clip may still be moved, which it may not
   * once it is gone or someone has filed it by hand since; those are skipped.
   */
  moves(movable: (path: string) => boolean): { moves: ReviewMove[]; skipped: number } {
    const moves: ReviewMove[] = [];
    let skipped = 0;
    for (const clip of this.clips) {
      const target = this.target(clip.path);
      if (!target || !this.reviewed.has(clip.path) || !this.isGridTicked(clip.path)) continue;
      if (movable(clip.path)) moves.push({ path: clip.path, name: target.name, icon: target.icon });
      else skipped++;
    }
    return { moves, skipped };
  }

  /**
   * What apply writes: each seen clip's ticked labels added to its
   * categories, and a seen clip with nothing ticked and no categories gets
   * its fallback. `current` answers null for a clip that is gone.
   */
  writes(
    store: PendingStore,
    current: (path: string) => readonly string[] | null
  ): { writes: ReviewWrite[]; skipped: number } {
    const writes: ReviewWrite[] = [];
    let skipped = 0;
    for (const clip of this.clips) {
      if (!this.reviewed.has(clip.path)) continue;
      const now = current(clip.path);
      if (now === null) {
        skipped++;
        continue;
      }
      const next = [...now];
      for (const term of this.ticked(clip.path)) if (!next.includes(term)) next.push(term);
      const fallback = store.fallbacks[clip.path];
      if (next.length === 0 && fallback) next.push(fallback);
      if (next.length !== now.length) writes.push({ path: clip.path, categories: next });
    }
    return { writes, skipped };
  }

  /** The store left after apply: clips never seen, and seen ones whose write failed. */
  remaining(store: PendingStore, failed: readonly string[]): PendingStore {
    const waiting = this.clips.filter((clip) => !this.reviewed.has(clip.path)).map((clip) => clip.path);
    return retainPending(store, [...waiting, ...failed]);
  }
}
