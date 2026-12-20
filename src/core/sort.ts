import { sameTerm } from "./describe";
import type { FolderSpace } from "./folders";
import { domainOf } from "./scan";
import type { ClippingRecord } from "./scan";
import { effectiveGrid, isSmartGrid } from "./spaces";
import type { GridSpace } from "./spaces";
import type { RawSort, SortDestination, SortJob, SortSetup } from "./sort-engine";

/**
 * Sort's decisions, all of them pure: which clips may be moved, how the grids
 * are shown to Claude, what to keep from an answer, and how suggested grids
 * gather. The run itself is in describe-run.ts, beside Describe's.
 *
 * A clip is only ever moved out of home, and only when it sits there loose.
 * Everything else was put where it is by hand, and Sort never second-guesses
 * that.
 */

/** Text-only, so a call holds many more clips than a Describe batch. */
export const SORT_BATCH_SIZE = 25;
export const SORT_CONCURRENCY = 3;
/** The text in a clip's media, as much as a sort needs of it. */
export const SORT_MEDIA_TEXT_LIMIT = 500;
/** How long a suggested grid's name may be. */
export const GRID_NAME_LIMIT = 40;
/** How many of a grid's clips show Claude what it holds, and of a folder's. */
export const GRID_EXAMPLES = 5;
export const FOLDER_EXAMPLES = 3;
const EXAMPLE_LIMIT = 200;

/** The grids and folders as they stand, which is all Sort needs to know about the registry. */
export interface GridRegistry {
  home: string;
  grids: readonly GridSpace[];
  folders: readonly FolderSpace[];
}

/** A folder on home, whichever way its grid is spelled. */
function onHome(folder: FolderSpace, home: string): boolean {
  return folder.grid === "" || folder.grid === home;
}

/**
 * Loose in home: on home by the same rule the wall uses (no key, or a key no
 * grid answers to), and in none of home's folders. A folder on home is a
 * place a clip was put by hand.
 */
export function isSortable(record: ClippingRecord, registry: GridRegistry): boolean {
  const registered = new Set(registry.grids.map((grid) => grid.name));
  if (effectiveGrid(record, registry.home, registered) !== registry.home) return false;
  const folder = record.folder.trim();
  return !folder || !registry.folders.some((f) => onHome(f, registry.home) && f.name === folder);
}

export function sortablePaths(records: readonly ClippingRecord[], registry: GridRegistry): string[] {
  return records.filter((record) => isSortable(record, registry)).map((record) => record.path);
}

/** The grids a clip can be filed onto: those filled by hand. Home is where it already is, and a smart view fills itself. */
export function sortTargets(registry: GridRegistry): GridSpace[] {
  return registry.grids.filter((grid) => !isSmartGrid(grid) && grid.name !== registry.home);
}

function single(values: readonly string[] | undefined): string {
  return (values ?? []).join(" ").replace(/\s+/g, " ").trim();
}

function cut(value: string, limit: number): string {
  return value.length > limit ? `${value.slice(0, limit - 1).trimEnd()}…` : value;
}

/** A record's caption, which Describe writes and Sort reads. */
export function captionOf(record: ClippingRecord): string {
  return single(record.properties.caption);
}

/** What a clip shows Claude as an example of its grid: its caption, or failing that its title and source. */
function example(record: ClippingRecord): string {
  const caption = captionOf(record);
  if (caption) return cut(caption, EXAMPLE_LIMIT);
  const domain = domainOf(record.source);
  return cut(domain ? `${record.title} (${domain})` : record.title, EXAMPLE_LIMIT);
}

/** Newest first: what a grid holds lately says most about what it is for now. */
function newestFirst(a: ClippingRecord, b: ClippingRecord): number {
  return (b.born ?? 0) - (a.born ?? 0) || b.created.localeCompare(a.created) || a.path.localeCompare(b.path);
}

/** How many of a grid's most used labels it is shown with. */
export const GRID_LABELS = 6;

/**
 * A grid's most used labels, most first. A label only one clip carries says
 * little about the grid, so a grid of several needs it on two.
 */
function commonLabels(records: readonly ClippingRecord[]): string[] {
  const counts = new Map<string, number>();
  for (const record of records) {
    for (const label of new Set(record.categories.map((c) => c.trim()).filter(Boolean))) {
      counts.set(label, (counts.get(label) ?? 0) + 1);
    }
  }
  const least = records.length > 1 ? 2 : 1;
  return [...counts.entries()]
    .filter(([, n]) => n >= least)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, GRID_LABELS)
    .map(([label]) => label);
}

/** Described clips make better examples than titles, so within each group they go first. */
function examples(groups: ReadonlyArray<readonly ClippingRecord[]>, count: number): string[] {
  const ordered = groups.flatMap((group) => [
    ...group.filter((r) => captionOf(r)),
    ...group.filter((r) => !captionOf(r)),
  ]);
  return ordered.slice(0, count).map(example);
}

/**
 * The grids as Claude is shown them, each by a few of its own clips. Names
 * alone say too little: a grid called Sites or Reels is a format, and only
 * what is in it says which.
 */
export function sortSetup(
  records: readonly ClippingRecord[],
  registry: GridRegistry,
  icons: readonly string[],
  suggested: readonly string[] = []
): SortSetup {
  const registered = new Set(registry.grids.map((grid) => grid.name));
  const sorted = [...records].sort(newestFirst);
  const destinations: SortDestination[] = sortTargets(registry).map((grid) => {
    const members = sorted.filter((record) => effectiveGrid(record, registry.home, registered) === grid.name);
    const folders = registry.folders.filter((folder) => folder.grid === grid.name);
    const inFolder = (record: ClippingRecord, name: string) => record.folder.trim() === name;
    const named = new Set(folders.map((folder) => folder.name));
    const loose = members.filter((record) => !named.has(record.folder.trim()));
    const filed = members.filter((record) => named.has(record.folder.trim()));
    return {
      name: grid.name,
      count: members.length,
      labels: commonLabels(members),
      // The grid's own loose clips first: they say what the grid is for, where
      // a folder's say what the folder is for.
      examples: examples([loose, filed], GRID_EXAMPLES),
      folders: folders.map((folder) => ({
        name: folder.name,
        examples: examples([members.filter((record) => inFolder(record, folder.name))], FOLDER_EXAMPLES),
      })),
    };
  });
  const taken = [registry.home, ...registry.grids.filter(isSmartGrid).map((grid) => grid.name)];
  return { destinations, taken, icons, suggested: [...suggested] };
}

/** One clip as a sort batch carries it. */
export function sortJob(record: ClippingRecord, id: number): SortJob {
  return {
    id,
    path: record.path,
    title: record.title,
    domain: domainOf(record.source),
    categories: [...record.categories],
    caption: captionOf(record),
    mediaText: cut(single(record.properties.media_text), SORT_MEDIA_TEXT_LIMIT),
  };
}

export interface GridProposal {
  name: string;
  icon: string;
}

/** One clip's answer after Oriko has checked it. */
export interface SortDecision {
  path: string;
  /** The grid to move it onto, spelled as the registry spells it, or null to leave it in home. */
  grid: string | null;
  /** A folder on that grid, or "" for none. */
  folder: string;
  /** A new grid to suggest, only ever when `grid` is null. */
  proposal: GridProposal | null;
}

function same(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/** A name as Claude wrote it, without the quotes it was shown in. */
function bare(name: string): string {
  return name.replace(/^["'“”]+|["'“”]+$/g, "").replace(/\s+/g, " ").trim();
}

/**
 * Checks one answer against the grids as they are. A grid that isn't there,
 * or isn't one Sort may file onto, reads as no grid; a folder that isn't on
 * the chosen grid is dropped and the clip goes onto the grid loose. A new
 * grid whose name is an existing grid's, near enough, is a move to that grid;
 * one whose name is home's or a smart view's is dropped.
 */
export function checkSort(
  raw: RawSort,
  path: string,
  registry: GridRegistry,
  icons: readonly string[]
): SortDecision {
  const targets = sortTargets(registry);
  const folderOn = (grid: string, name: string): string => {
    if (!name) return "";
    return registry.folders.find((folder) => folder.grid === grid && same(folder.name, name))?.name ?? "";
  };

  const chosen = targets.find((grid) => same(grid.name, bare(raw.grid)));
  if (chosen) return { path, grid: chosen.name, folder: folderOn(chosen.name, bare(raw.folder)), proposal: null };

  const name = cut(bare(raw.new_grid), GRID_NAME_LIMIT);
  if (!name) return { path, grid: null, folder: "", proposal: null };
  const existing = targets.find((grid) => sameTerm(grid.name, name));
  if (existing) return { path, grid: existing.name, folder: "", proposal: null };
  const taken = [registry.home, ...registry.grids.map((grid) => grid.name)];
  if (taken.some((other) => sameTerm(other, name) || same(other, name))) {
    return { path, grid: null, folder: "", proposal: null };
  }
  const icon = icons.includes(raw.icon) ? raw.icon : (icons[0] ?? "layout-grid");
  return { path, grid: null, folder: "", proposal: { name, icon } };
}

/** Pairs a sort batch's answers with its jobs; a job with no answer goes back for a retry on its own. */
export function matchSorts<T extends { id: number }>(
  jobs: readonly T[],
  results: readonly RawSort[]
): { matched: Array<[T, RawSort]>; missing: T[] } {
  const byId = new Map<number, RawSort>();
  for (const result of results) if (!byId.has(result.id)) byId.set(result.id, result);
  const matched: Array<[T, RawSort]> = [];
  const missing: T[] = [];
  for (const job of jobs) {
    const result = byId.get(job.id);
    if (result) matched.push([job, result]);
    else missing.push(job);
  }
  return { matched, missing };
}

/** A suggested grid and the clips it was suggested for, waiting for review. */
export interface PendingGrid {
  name: string;
  icon: string;
  paths: string[];
}

/**
 * Adds a clip's suggested grid to those waiting. Suggestions that name the
 * same grid, near enough, gather under the first spelling, so "Recipe" and
 * "Recipes" from two batches are one grid to approve. A clip waits on one
 * grid at most: a newer suggestion replaces its older one.
 */
export function addPendingGrid(grids: readonly PendingGrid[], path: string, proposal: GridProposal): PendingGrid[] {
  const next = grids
    .map((grid) => ({ ...grid, paths: grid.paths.filter((p) => p !== path) }))
    .filter((grid) => grid.paths.length > 0);
  const found = next.find((grid) => sameTerm(grid.name, proposal.name) || same(grid.name, proposal.name));
  if (found) found.paths.push(path);
  else next.push({ name: proposal.name, icon: proposal.icon, paths: [path] });
  return next;
}

/** Clips moved per grid, most first, for a run's closing line. */
export function movedSummary(moves: ReadonlyMap<string, number>): Array<[string, number]> {
  return [...moves.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}
