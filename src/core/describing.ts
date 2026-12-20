import type { FrontmatterWrite } from "./editable";

/**
 * How a clip being described looks on the wall, decided away from the DOM.
 *
 * The tile keeps its own picture and wears the clip-in-progress card's pill:
 * the step's icon and its words, which shimmer while work goes on. Each step
 * is one the run really reaches, so the pill never cycles through steps on a
 * timer to look busy. A clip lands with the check that draws itself, and the
 * labels it gained pop on beside it before the pill fades.
 */

export type ClipStatus =
  | { step: "preparing" }
  | { step: "describing" }
  | { step: "sorting" }
  /** Sort moved it: the pill names where it went, then the tile flies off to the grid switcher. */
  | { step: "filed"; grid: string; folder: string; icon: string }
  /** Sort suggested a new grid for it, waiting in the review. */
  | { step: "suggested"; grid: string; icon: string }
  /** Sort found no grid for it; it waits in the review. */
  | { step: "unsorted" }
  | { step: "labelled"; added: string[]; review: number }
  | { step: "failed" }
  | { step: "cleared" };

export interface DescribeLook {
  icon: string;
  label: string;
  /** Work still going: the words shimmer. */
  busy: boolean;
  /** A light sweeps across the tile, while Claude has it. */
  sweep: boolean;
  /** Labels popped on beside the pill as it lands. */
  labels: string[];
  /** How long a landed pill stays before it fades, or 0 while work goes on. */
  holdMs: number;
  /** After the hold the tile leaves the wall, flying to the grid switcher, instead of only losing its pill. */
  departs: boolean;
}

const LANDED_MS = 1800;
/** Long enough to read where a sorted clip went before it flies there. */
const FILED_MS = 1100;
/** A clip with suggestions waiting, or one that failed, is worth a longer look. */
const NOTICE_MS = 3200;

export function describeLook(status: ClipStatus, kind: string): DescribeLook | null {
  const look = (icon: string, label: string, over: Partial<DescribeLook> = {}): DescribeLook => ({
    icon,
    label,
    busy: false,
    sweep: false,
    labels: [],
    holdMs: 0,
    departs: false,
    ...over,
  });
  switch (status.step) {
    case "preparing":
      return kind === "video"
        ? look("film", "Picking frames", { busy: true })
        : look("image", "Reading picture", { busy: true });
    case "describing":
      return look("sparkles", "Describing", { busy: true, sweep: true });
    case "sorting":
      // Claude has it, as with Describe, so the same light crosses the card.
      return look("corner-up-right", "Sorting", { busy: true, sweep: true });
    case "filed":
      return look(status.icon, status.folder ? `${status.grid} › ${status.folder}` : status.grid, {
        holdMs: FILED_MS,
        departs: true,
      });
    case "suggested":
      return look(status.icon || "list-checks", `Suggests ${status.grid}`, { holdMs: NOTICE_MS });
    case "unsorted":
      return look("list-checks", "No grid fits", { holdMs: NOTICE_MS });
    case "labelled":
      if (status.review > 0) {
        return look("list-checks", `${status.review} to review`, { labels: status.added, holdMs: NOTICE_MS });
      }
      return look("check", status.added.length > 0 ? "Labelled" : "Described", {
        labels: status.added,
        holdMs: LANDED_MS,
      });
    case "failed":
      return look("alert-triangle", "Couldn't describe", { holdMs: NOTICE_MS });
    case "cleared":
      return null;
  }
}

/** The categories a write adds to the ones a clipping had, in the write's order. */
export function addedLabels(before: readonly string[], write: FrontmatterWrite): string[] {
  const after = write.categories;
  if (!Array.isArray(after)) return [];
  const had = new Set(before);
  return after.filter((term) => !had.has(term));
}

/** How far a run has got. A run that sorts counts its sorting on its own, once describing is done. */
export interface RunProgress {
  done: number;
  total: number;
  sorting?: boolean;
}

/** What a run's sort phase did. */
export interface SortSummary {
  /** Clips moved per grid, most first. */
  moved: Array<[string, number]>;
  /** Clips that stayed in home, including those waiting on a suggested grid. */
  left: number;
  /** Distinct new grids suggested. */
  grids: number;
  /** Home's name, as the closing line says it. */
  home: string;
}

export interface RunSummary {
  described: number;
  failed: number;
  /** Distinct new terms the run suggested. */
  suggested: number;
  stopped: boolean;
  /** Present when the run sorted. */
  sorted?: SortSummary;
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** How many grids are named outright before the rest are counted. */
const NAMED_GRIDS = 3;

/** The sort's part of the closing line: "sorted 42: Travel 12, Manga 9 and 5 more grids". */
function sortedText(sorted: SortSummary): string[] {
  const total = sorted.moved.reduce((n, [, count]) => n + count, 0);
  const parts: string[] = [];
  if (total === 0) {
    parts.push("nothing sorted");
  } else {
    const named = sorted.moved.slice(0, NAMED_GRIDS).map(([grid, count]) => `${grid} ${count}`);
    const more = sorted.moved.length - NAMED_GRIDS;
    const list = more > 0 ? `${named.join(", ")} and ${plural(more, "more grid", "more grids")}` : named.join(", ");
    parts.push(`sorted ${total}: ${list}`);
  }
  if (sorted.grids > 0) parts.push(`${plural(sorted.grids, "new grid", "new grids")} to review`);
  if (sorted.left > 0) parts.push(`${sorted.left} left in ${sorted.home}`);
  return parts;
}

/** The run's closing line, as the wall's progress pill and a notice both say it. */
export function summaryText(summary: RunSummary): string {
  const parts: string[] = [];
  if (summary.described > 0 || !summary.sorted) parts.push(`${summary.described} described`);
  if (summary.sorted) parts.push(...sortedText(summary.sorted));
  if (summary.failed > 0) parts.push(`${summary.failed} failed`);
  if (summary.suggested > 0) parts.push(`${plural(summary.suggested, "category", "categories")} to review`);
  const line = parts.join(", ");
  return `${line.charAt(0).toUpperCase()}${line.slice(1)}${summary.stopped ? " (stopped)" : ""}`;
}
