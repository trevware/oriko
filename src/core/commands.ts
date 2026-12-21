import type { Depth } from "./claude-engine";
import { colorAliases, colorDot, hexQuery } from "./colors";
import type { EngineBlocker } from "./engines";
import { isEmptyValue, valueLabel } from "./filter";
import type { FacetDef, FacetValue, FilterState } from "./filter";
import type { FolderSpace } from "./folders";
import { GRID_NAME_LIMIT } from "./sort";
import { hotkeyPosition, isSmartGrid } from "./spaces";
import type { GridSpace } from "./spaces";
import { REVISIT_SIZE } from "./revisit";
import type { RevisitForget, RevisitMark } from "./revisit";

/**
 * Everything the palette can do, built fresh from the wall's current state.
 *
 * Deliberately its own list rather than a rendering of the context menus.
 * The two surfaces want different things: a menu wants submenus, inert rows
 * that keep the set legible, and an anchor point, while the palette wants
 * stable ids, words to search on that it never shows, and no dead rows at
 * all, because a row you cannot pick is a row that should not have survived
 * your query. What they share is the work itself: every run() below calls
 * the same view method its menu row calls.
 */

export type PaletteSection = "Selection" | "Describe" | "Grids" | "Filters" | "Edit" | "Capture";

export interface PaletteStage {
  /** Shown as a chip in the input while the stage is open. */
  title: string;
  placeholder: string;
  /**
   * Rebuilt on each render rather than captured, so a keepOpen row shows the
   * state its own last click produced instead of the state it opened in.
   * Given what has been typed, for a stage that can offer the query itself
   * as a row (a hex code in the colour stage).
   */
  items: (query?: string) => PaletteCommand[];
  /**
   * The clippings this stage acts on, shown above its rows so the choice is
   * made looking at them. Display only: nothing in it can be picked.
   */
  subject?: string[];
  /** Labels about to be added to the subject's clip, shown as "+ label" in the panel. */
  adding?: string[];
  /** The panel's badge, such as "3 of 12". Without it the palette counts the subject itself. */
  position?: string;
  /** Tab and Shift-Tab. Without it, Tab steps through the subject in the panel. */
  step?: (delta: 1 | -1) => void;
  /** Called when the stage opens. */
  onShow?: () => void;
  /** Shift-Backspace: drops what the stage is showing (the review's current clip). */
  discard?: () => void;
  /**
   * ← and →, taken by the stage while nothing is typed: Revisit's forget and
   * keep. Without it they back out of the stage and move the caret as usual.
   */
  arrows?: { left: () => void; right: () => void };
}

export interface PaletteCommand {
  id: string;
  label: string;
  icon: string;
  section: PaletteSection;
  /** Right-hand text: a shortcut hint, a count, or a tally. */
  detail?: string;
  /**
   * Right-hand icon, shown in place of `detail`. A row whose state is worth
   * marking says so where its count was, rather than in a left-hand gutter
   * every other row then reserves while saying nothing.
   */
  detailIcon?: string;
  /** Draws a rule above this row, for grouping without a heading. Mirrors MenuItem.divider. */
  divider?: boolean;
  /** A CSS colour drawn as a dot where the icon goes, for a row that is a colour. */
  swatch?: string;
  /** Extra words to match on that the row never displays. */
  keywords?: string;
  /**
   * The part of the label the search should rank on, when the whole label is
   * the wrong thing to rank on. A facet value row reads "Categories: ios" but
   * matches only "ios", so that typing "categories" gives you the one row that
   * opens the whole facet rather than every value inside it. Highlight ranges
   * come back indexed into this, and the caller shifts them by the prefix; the
   * label is therefore built as prefix + matchOn, and nothing else.
   */
  matchOn?: string;
  destructive?: boolean;
  /** Leaves the palette open after running, for rows used several at a time. */
  keepOpen?: boolean;
  /**
   * With keepOpen: clears what was typed after running, for a row the typing
   * was only there to find (a grid picked in the review), so the stage's own
   * rows come back.
   */
  clearsQuery?: boolean;
  /** Opens a second stage instead of running. */
  stage?: PaletteStage;
  run?: () => void;
}

/** Whether a selection can be described now: Describe is ready on this device and no run is going. */
export function offersDescribe(describe: DescribeContext | null): boolean {
  return describe !== null && !describe.running;
}

/** What Describe can offer right now. Null hides every Describe row. */
export interface DescribeContext {
  running: boolean;
  /** Clippings finished in the current run, and how many it has. */
  done: number;
  total: number;
  /** Clippings with no categories and no caption, which the bulk run picks up. */
  uncategorized: string[];
  /** Clippings loose in home that Sort would file. Empty when there are no grids to file onto. */
  sortable: string[];
  /** Clippings the last run could not describe. */
  failed: number;
  /** The review on its current clip, or null when nothing is waiting. */
  review: ReviewView | null;
}

/** The review as the palette shows it: the clip on show and its suggested labels. */
export interface ReviewView {
  position: number;
  total: number;
  path: string;
  terms: Array<{ term: string; definition: string; ticked: boolean }>;
  /** The grid the clip would move onto: its suggestion, or one picked in the review. Null for neither. */
  grid: { name: string; icon: string; ticked: boolean; picked: boolean; exists: boolean } | null;
  /** The clip is loose in home, so the review can move it onto any grid typed. */
  canMove: boolean;
  /** Ticked labels and grid moves on seen clips, and how many clips have been seen. */
  counts: { labels: number; grids: number; clips: number };
}

/** What Revisit can offer on this wall. Null hides the row. */
export interface RevisitContext {
  /** Clips on this wall a new pass would draw from. */
  available: number;
  /** The pass under way, or null when none is. */
  session: RevisitView | null;
  /** What Forget does once the pass is finished. */
  forget: RevisitForget;
}

/** The pass as the palette shows it: the clip on show and how it is marked. */
export interface RevisitView {
  position: number;
  total: number;
  path: string;
  mark: RevisitMark | null;
  counts: { kept: number; forgotten: number };
  /** Every clip has been kept or forgotten. */
  finished: boolean;
}

/** The work behind the rows, all of it already implemented by the view. */
export interface PaletteActions {
  openNote(id: string): void;
  exportSelection(ids: string[]): void;
  reveal(id: string): void;
  move(ids: string[], grid: string): void;
  remove(ids: string[]): void;
  switchGrid(name: string): void;
  newGrid(): void;
  moveToFolder(ids: string[], folder: string): void;
  /** Opens the folder editor; on save the seeded paths are moved in. */
  newFolder(seed: string[]): void;
  openFolder(name: string): void;
  undo(): void;
  redo(): void;
  editGrid(): void;
  deleteGrid(): void;
  manageGrids(): void;
  toggleFacet(id: string, value: string): void;
  clearFilters(): void;
  clip(): void;
  archiveAll(): void;
  selectAll(): void;
  resetZoom(): void;
  describeUncategorized(depth: Depth): void;
  describeSelected(ids: string[], depth: Depth): void;
  /** Sorts these clips into grids, describing any with no caption first. */
  sortClips(ids: string[]): void;
  toggleGridSuggestion(path: string): void;
  /** Moves the review's clip onto this grid instead, existing or new. */
  pickGrid(path: string, name: string): void;
  stopDescribing(): void;
  retryDescribeFailed(): void;
  toggleSuggestion(path: string, term: string): void;
  stepReview(delta: 1 | -1): void;
  reviewShown(): void;
  discardClip(): void;
  discardAll(): void;
  /** Says how to fix something, for a row that can only explain. */
  showHint(text: string): void;
  applySuggestions(): void;
  startRevisit(): void;
  decideRevisit(mark: RevisitMark): void;
  stepRevisit(delta: 1 | -1): void;
  revisitShown(): void;
  finishRevisit(): void;
}

export interface PaletteContext {
  /** Note paths currently selected on the wall. */
  selection: string[];
  /** Every grid, home first, in switcher order. */
  grids: GridSpace[];
  activeGrid: string;
  homeGrid: string;
  /** The folders on the active grid, in stored order. */
  folders: FolderSpace[];
  /** False on a smart grid, where nothing is filed and so nothing is foldered. */
  canFile: boolean;
  /** What ⌘Z and ⌘⇧Z would take back or do again, or null for nothing. */
  undoLabel: string | null;
  redoLabel: string | null;
  /** The facets on offer, in menu order. */
  facetDefs: FacetDef[];
  facets: Record<string, FacetValue[]>;
  filter: FilterState;
  /**
   * How many clippings a hex code finds, for its row's count. A hex code is
   * not a value the wall's tally holds, so it has to be asked about.
   */
  countColor?: (value: string) => number;
  /** False off desktop, where there is no Finder and no Downloads folder. */
  hasSystem: boolean;
  /**
   * Whether a copy can be saved out of Obsidian at all: into ~/Downloads on
   * desktop, through the share sheet on a phone. Kept apart from hasSystem
   * because mobile can do that one and not the other, and folding them back
   * together would take the export row away from the platform that now has
   * somewhere to put it.
   */
  canExport: boolean;
  /** Null off desktop, with Describe switched off, or when its engine can't run. */
  describe: DescribeContext | null;
  /** What the engine is missing when Describe is on but can't run, shown in place of its rows. */
  describeBlocked?: EngineBlocker | null;
  /** Null off desktop, where there is no room for the clip beside the palette. */
  revisit?: RevisitContext | null;
  actions: PaletteActions;
}

/** Grid hotkeys are ⌘1..⌘9 by position, so only the first nine have one. */
function gridHotkey(position: number): string | undefined {
  return hotkeyPosition(String(position + 1)) === position ? `⌘${position + 1}` : undefined;
}

function historyCommands(context: PaletteContext): PaletteCommand[] {
  const { actions } = context;
  const items: PaletteCommand[] = [];
  // Only offered when there is something to do: a palette row that would do
  // nothing is a row that should not have survived the query.
  if (context.undoLabel) {
    items.push({
      id: "history:undo",
      label: `Undo ${context.undoLabel}`,
      icon: "undo-2",
      section: "Edit",
      detail: "\u2318Z",
      keywords: "revert back take back",
      run: () => actions.undo(),
    });
  }
  if (context.redoLabel) {
    items.push({
      id: "history:redo",
      label: `Redo ${context.redoLabel}`,
      icon: "redo-2",
      section: "Edit",
      detail: "\u2318\u21e7Z",
      keywords: "again repeat",
      run: () => actions.redo(),
    });
  }
  return items;
}

function selectionCommands(context: PaletteContext): PaletteCommand[] {
  const { selection, actions } = context;
  if (selection.length === 0) return [];

  const count = `${selection.length} selected`;
  const one = selection.length === 1;
  const items: PaletteCommand[] = [];

  if (one) {
    items.push({
      id: "selection:open-note",
      label: "Open note",
      icon: "file-text",
      section: "Selection",
      keywords: "markdown edit source text",
      run: () => actions.openNote(selection[0]),
    });
  }

  if (context.canExport) {
    items.push({
      id: "selection:export",
      label: context.hasSystem ? "Export to Downloads" : "Save to device",
      icon: "download",
      section: "Selection",
      detail: one ? "⌘E" : count,
      keywords: "save copy download file share",
      run: () => actions.exportSelection(selection),
    });
  }

  // Revealing picks one file, so a selection of many has no single answer.
  // Finder on a desktop, a tab on a phone, which has no file manager behind
  // it to reveal anything in.
  if (one) {
    items.push({
      id: "selection:reveal",
      label: context.hasSystem ? "Reveal in Finder" : "Open file",
      icon: context.hasSystem ? "folder" : "file",
      section: "Selection",
      keywords: "finder show file folder disk open",
      run: () => actions.reveal(selection[0]),
    });
  }

  // Moving to the grid you are already in does nothing, and every selected
  // tile is in it by definition, so a single-grid vault has no target.
  const targets = context.grids.filter((grid) => grid.name !== context.activeGrid);
  if (targets.length > 0) {
    items.push({
      id: "selection:move",
      label: "Move to grid",
      icon: "corner-up-right",
      section: "Selection",
      detail: one ? undefined : count,
      keywords: "file assign wall board send",
      stage: {
        title: "Move to grid",
        placeholder: "Move to…",
        items: () =>
          targets.map((grid) => ({
            id: `selection:move:${grid.name}`,
            label: grid.name,
            icon: grid.icon,
            section: "Selection" as const,
            run: () => actions.move(selection, grid.name),
          })),
      },
    });
  }

  if (context.canFile) {
    const folderRows = (): PaletteCommand[] => [
      ...context.folders.map((folder) => ({
        id: `selection:folder:${folder.name}`,
        label: folder.name,
        icon: folder.icon,
        section: "Selection" as const,
        run: () => actions.moveToFolder(selection, folder.name),
      })),
      {
        id: "selection:folder:new",
        label: "New folder…",
        icon: "folder-plus",
        section: "Selection" as const,
        divider: context.folders.length > 0,
        run: () => actions.newFolder(selection),
      },
    ];
    items.push({
      id: "selection:folder",
      label: "Move to folder",
      icon: "folder",
      section: "Selection",
      detail: one ? undefined : count,
      keywords: "file put pile collect group",
      stage: {
        title: "Move to folder",
        placeholder: "Move to…",
        items: folderRows,
      },
    });
  }

  if (offersDescribe(context.describe)) {
    items.push({
      id: "describe:selected",
      label: "Describe",
      icon: "sparkles",
      section: "Selection",
      detail: one ? undefined : count,
      // The row's old name, so typing it still finds the row.
      keywords: `describe selected ${DESCRIBE_WORDS}`,
      stage: depthStage("Describe selected", selection, (depth) => actions.describeSelected(selection, depth)),
    });
    const sortable = new Set(context.describe?.sortable ?? []);
    const loose = selection.filter((id) => sortable.has(id));
    if (loose.length > 0) {
      items.push({
        id: "sort:selected",
        label: "Sort into grids",
        icon: "corner-up-right",
        section: "Selection",
        detail: one ? undefined : String(loose.length),
        keywords: `sort selected file grid auto organize ${DESCRIBE_WORDS}`,
        run: () => actions.sortClips(loose),
      });
    }
  }

  items.push({
    id: "selection:delete",
    label: "Delete",
    icon: "trash-2",
    section: "Selection",
    detail: count,
    destructive: true,
    keywords: "remove trash bin",
    run: () => actions.remove(selection),
  });

  return items;
}

function gridCommands(context: PaletteContext): PaletteCommand[] {
  const { actions } = context;
  const items: PaletteCommand[] = [];

  context.grids.forEach((grid, position) => {
    // Switching to where you already are is not an action.
    if (grid.name === context.activeGrid) return;
    items.push({
      id: `grid:switch:${grid.name}`,
      label: grid.name,
      icon: grid.icon,
      section: "Grids",
      detail: gridHotkey(position),
      keywords: "switch go to grid wall open",
      run: () => actions.switchGrid(grid.name),
    });
  });

  items.push({
    id: "grid:new",
    label: "New grid",
    icon: "layers",
    section: "Grids",
    keywords: "create add wall board",
    run: () => actions.newGrid(),
  });

  if (context.canFile) {
    for (const folder of context.folders) {
      items.push({
        id: `folder:open:${folder.name}`,
        label: folder.name,
        icon: folder.icon,
        section: "Grids",
        detail: "Folder",
        keywords: "open folder pile go to",
        run: () => actions.openFolder(folder.name),
      });
    }
    items.push({
      id: "folder:new",
      label: "New folder",
      icon: "folder-plus",
      section: "Grids",
      keywords: "create add pile collect group",
      run: () => actions.newFolder([]),
    });
  }

  items.push({
    id: "grid:edit",
    label: "Edit this grid",
    icon: "pencil",
    section: "Grids",
    detail: context.activeGrid,
    keywords: "rename icon name",
    run: () => actions.editGrid(),
  });

  // Home is where an unknown grid falls back to, so it always has to exist.
  if (context.activeGrid !== context.homeGrid) {
    items.push({
      id: "grid:delete",
      label: "Delete this grid",
      icon: "trash-2",
      section: "Grids",
      detail: context.activeGrid,
      destructive: true,
      keywords: "remove wall board",
      run: () => actions.deleteGrid(),
    });
  }

  items.push({
    id: "grid:manage",
    label: "Manage grids",
    icon: "layers",
    section: "Grids",
    detail: `${context.grids.length} grids`,
    keywords: "reorder rename all",
    run: () => actions.manageGrids(),
  });

  return items;
}

function filterCommands(context: PaletteContext): PaletteCommand[] {
  const { actions } = context;
  const items: PaletteCommand[] = [];

  for (const def of context.facetDefs) {
    const values = context.facets[def.id] ?? [];
    // A facet nothing on the wall carries has nothing to offer. The menu
    // shows it disabled so its set reads whole; a search result cannot.
    if (values.length === 0) continue;

    const chosen = context.filter[def.id] ?? [];
    // Built from the label rather than stored alongside it, so a property the
    // user adds reads the same as one the plugin ships knowing about.
    const label = `Filter by ${def.label.toLowerCase()}`;
    items.push({
      id: `filter:${def.id}`,
      label,
      icon: def.icon,
      section: "Filters",
      detail: chosen.length > 0 ? `${chosen.length}` : undefined,
      keywords: def.keywords,
      stage: {
        title: label,
        placeholder: `${label}…`,
        items: (query = "") =>
          def.source === "color"
            ? colorStageItems(context, def, query)
            : (context.facets[def.id] ?? []).map((entry) => ({
            id: `filter:${def.id}:${entry.value}`,
            // Read as words where the value is a marker: the empty row's
            // value is the blank string, which drew a row with no text.
            label: valueLabel(def, entry.value),
            // Absence is set apart from the values it is the absence of.
            divider: isEmptyValue(def, entry.value),
            // No left icon at all, so the list drops the gutter. A chosen
            // value marks itself where its count was: the count of a value
            // you have already picked is not what you read that row for.
            icon: "",
            section: "Filters" as const,
            detail: String(entry.count),
            detailIcon: (context.filter[def.id] ?? []).includes(entry.value)
              ? "check"
              : undefined,
            keepOpen: true,
            run: () => actions.toggleFacet(def.id, entry.value),
          })),
      },
    });
  }

  const active = Object.values(context.filter).reduce((total, values) => total + values.length, 0);
  if (active > 0) {
    items.push({
      id: "filter:clear",
      label: "Clear filters",
      icon: "circle-slash",
      section: "Filters",
      detail: `${active} active`,
      keywords: "reset show all remove narrow",
      run: () => actions.clearFilters(),
    });
  }

  return items;
}

/**
 * Every value on the wall as a row of its own, so a filter you can name is a
 * filter you can reach by naming it.
 *
 * The same work as the stage rows above, and deliberately the same ids: this
 * is the same toggle, offered a step earlier. What it is not is part of the
 * root list, because there are as many of these as the wall has distinct
 * values, and a few hundred rows is not an opening screen. searchPalette
 * holds them back until there is a query worth answering.
 */
export function facetValueCommands(context: PaletteContext, query = ""): PaletteCommand[] {
  const { actions } = context;
  const items: PaletteCommand[] = [];

  for (const def of context.facetDefs) {
    for (const entry of context.facets[def.id] ?? []) {
      // A date facet's values are groups and comparisons rather than words a
      // clipping carries, so they are read back as words here, and matched as
      // the words they are read as: "empty" is shown as "Is empty", and that
      // is what the highlight ranges have to index into.
      const shown = valueLabel(def, entry.value);
      const color = def.source === "color";
      items.push({
        id: `filter:${def.id}:${entry.value}`,
        label: `${def.label}: ${shown}`,
        matchOn: shown,
        icon: def.icon,
        swatch: color ? colorDot(entry.value) : undefined,
        // Burgundy finds maroon, gray finds grey.
        keywords: color ? colorAliases(entry.value).join(" ") : undefined,
        section: "Filters",
        detail: String(entry.count),
        detailIcon: (context.filter[def.id] ?? []).includes(entry.value) ? "check" : undefined,
        keepOpen: true,
        run: () => actions.toggleFacet(def.id, entry.value),
      });
    }

    if (def.source === "color") {
      const row = hexRow(context, def, query, `${def.label}: `);
      if (row) items.push(row);
    }
  }

  return items;
}

/**
 * A typed hex code as a colour to filter by. Only ever offered for the code
 * typed, never listed in advance: there are sixteen million of them, and
 * the one worth a row is the one you have just pasted.
 */
function hexRow(
  context: PaletteContext,
  def: FacetDef,
  query: string,
  prefix: string
): PaletteCommand | null {
  const hex = hexQuery(query);
  if (!hex) return null;
  const count = context.countColor?.(hex);
  return {
    id: `filter:${def.id}:${hex}`,
    label: `${prefix}${hex}`,
    matchOn: hex,
    icon: prefix ? def.icon : "",
    swatch: hex,
    section: "Filters",
    detail: count === undefined ? undefined : String(count),
    detailIcon: (context.filter[def.id] ?? []).includes(hex) ? "check" : undefined,
    keepOpen: true,
    run: () => context.actions.toggleFacet(def.id, hex),
  };
}

/**
 * The colour stage: the wall's colours, each with its dot, then any hex
 * code already chosen (no tally holds one, so without this there would be
 * no row to switch it off with), then the hex code being typed.
 */
function colorStageItems(context: PaletteContext, def: FacetDef, query: string): PaletteCommand[] {
  const chosen = context.filter[def.id] ?? [];
  const entries = context.facets[def.id] ?? [];
  const row = (value: string, detail: string | undefined): PaletteCommand => ({
    id: `filter:${def.id}:${value}`,
    label: value,
    icon: "",
    swatch: colorDot(value),
    keywords: colorAliases(value).join(" "),
    section: "Filters",
    detail,
    detailIcon: chosen.includes(value) ? "check" : undefined,
    keepOpen: true,
    run: () => context.actions.toggleFacet(def.id, value),
  });

  const items = entries.map((entry) => row(entry.value, String(entry.count)));
  for (const value of chosen) {
    if (entries.some((entry) => entry.value === value)) continue;
    const count = context.countColor?.(value);
    items.push(row(value, count === undefined ? undefined : String(count)));
  }

  const typed = hexRow(context, def, query, "");
  if (typed && !items.some((item) => item.id === typed.id)) items.push(typed);
  return items;
}

function captureCommands(context: PaletteContext): PaletteCommand[] {
  const { actions } = context;

  return [
    {
      id: "capture:clip",
      label: "Clip from clipboard",
      icon: "clipboard-paste",
      section: "Capture",
      detail: "⌘N",
      keywords: "paste url link picture image video add new save web screenshot",
      run: () => actions.clip(),
    },
    {
      id: "capture:archive-all",
      label: "Archive media",
      icon: "hard-drive-download",
      section: "Capture",
      keywords: "download local backup repair missing",
      run: () => actions.archiveAll(),
    },
    {
      id: "view:select-all",
      label: "Select all",
      icon: "box-select",
      section: "Edit",
      detail: "⌘A",
      keywords: "everything whole wall",
      run: () => actions.selectAll(),
    },
    {
      id: "view:reset-zoom",
      label: "Reset zoom",
      icon: "maximize",
      section: "Edit",
      detail: "⌘0",
      keywords: "fit zoom out home view camera",
      run: () => actions.resetZoom(),
    },
  ];
}

const DESCRIBE_WORDS = "claude ai tag caption categorize label text ocr";

/** How much Describe says about each clip, wherever it is offered: the palette, the selection bar and the right-click menu. */
export const DESCRIBE_DEPTHS: Array<{ depth: Depth; label: string; icon: string; detail: string }> = [
  { depth: "broad", label: "Broad", icon: "signal-low", detail: "1–2 general labels" },
  { depth: "standard", label: "Standard", icon: "signal-medium", detail: "up to 4 labels" },
  { depth: "specific", label: "Specific", icon: "signal-high", detail: "up to 6 labels" },
];

/** The depth choice a describe row opens, over the clippings it will describe. */
function depthStage(title: string, subject: string[], run: (depth: Depth) => void): PaletteStage {
  return {
    title,
    placeholder: "Pick a depth…",
    subject,
    items: () =>
      DESCRIBE_DEPTHS.map((d) => ({
        id: `describe:depth:${d.depth}`,
        label: d.label,
        icon: d.icon,
        section: "Describe",
        detail: d.detail,
        keywords: `${d.depth} labels detail deep`,
        run: () => run(d.depth),
      })),
  };
}

function count(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/**
 * The grids the review's clip can be moved onto instead: every hand-filled
 * grid by name, and the typed name as a new grid when no grid has it. For a
 * clip with a suggestion they wait until something is typed, so the review
 * stays a short list of what was suggested; a clip Sort found no grid for
 * has nothing else to show, so it lists them all from the start.
 */
function gridPickRows(context: PaletteContext, review: ReviewView, query: string): PaletteCommand[] {
  const typed = query.trim().replace(/\s+/g, " ");
  if (!typed && review.grid) return [];
  const { actions } = context;
  const lower = (name: string) => name.toLowerCase();
  const current = review.grid ? lower(review.grid.name) : "";
  const hand = context.grids.filter((grid) => !isSmartGrid(grid) && grid.name !== context.homeGrid);
  const rows: PaletteCommand[] = hand
    .filter((grid) => lower(grid.name) !== current)
    .map((grid) => ({
      id: `describe:pick:${grid.name}`,
      label: `Move to ${grid.name}`,
      matchOn: grid.name,
      icon: grid.icon,
      section: "Describe" as const,
      keepOpen: true,
      clearsQuery: true,
      run: () => actions.pickGrid(review.path, grid.name),
    }));
  const taken = context.grids.some((grid) => lower(grid.name) === lower(typed)) || lower(typed) === current;
  if (typed && !taken && typed.length <= GRID_NAME_LIMIT) {
    rows.push({
      id: "describe:pick:new",
      label: `Move to new grid ${typed}`,
      matchOn: typed,
      icon: "plus",
      section: "Describe",
      detail: "new grid",
      keepOpen: true,
      clearsQuery: true,
      run: () => actions.pickGrid(review.path, typed),
    });
  }
  return rows;
}

/** The review, one clip at a time: its suggested labels, then the way on and the way out. */
function reviewStage(review: ReviewView, context: PaletteContext): PaletteStage {
  const { actions } = context;
  return {
    title: `Review · clip ${review.position} of ${review.total}`,
    placeholder:
      review.terms.length === 0 && !review.grid
        ? "No grid fits this clip. Pick one or type a new name…"
        : "Tick the labels this clip should get…",
    subject: [review.path],
    adding: review.terms.filter((t) => t.ticked).map((t) => t.term),
    position: `${review.position} of ${review.total}`,
    step: (delta) => actions.stepReview(delta),
    onShow: () => actions.reviewShown(),
    discard: () => actions.discardClip(),
    items: (query = "") => {
      const rows: PaletteCommand[] = review.terms.map((t) => ({
        id: `describe:term:${t.term}`,
        label: t.term,
        icon: "tag",
        section: "Describe",
        ...(t.ticked ? { detailIcon: "check" } : { detail: "new" }),
        keywords: t.definition,
        keepOpen: true,
        run: () => actions.toggleSuggestion(review.path, t.term),
      }));
      const grid = review.grid;
      if (grid) {
        rows.push({
          id: `describe:grid:${grid.name}`,
          label: `Move to ${grid.name}`,
          icon: grid.icon,
          section: "Describe",
          ...(grid.ticked ? { detailIcon: "check" } : grid.exists ? {} : { detail: "new grid" }),
          keywords: `${grid.name} grid sort move`,
          keepOpen: true,
          run: () => actions.toggleGridSuggestion(review.path),
        });
      }
      if (review.canMove) rows.push(...gridPickRows(context, review, query));
      let first = true;
      const after = (row: PaletteCommand): void => {
        rows.push({ ...row, divider: first });
        first = false;
      };
      if (review.position < review.total) {
        after({
          id: "describe:next",
          label: "Next clip",
          icon: "arrow-right",
          section: "Describe",
          detail: "⇥",
          keepOpen: true,
          run: () => actions.stepReview(1),
        });
      }
      if (review.position > 1) {
        after({
          id: "describe:previous",
          label: "Previous clip",
          icon: "arrow-left",
          section: "Describe",
          detail: "⇧⇥",
          keepOpen: true,
          run: () => actions.stepReview(-1),
        });
      }
      after({
        id: "describe:apply",
        label: "Apply",
        icon: "check-check",
        section: "Describe",
        detail: [
          count(review.counts.labels, "label", "labels"),
          ...(review.counts.grids > 0 ? [count(review.counts.grids, "move", "moves")] : []),
          count(review.counts.clips, "clip", "clips"),
        ].join(" · "),
        run: () => actions.applySuggestions(),
      });
      rows.push(
        {
          id: "describe:discard-clip",
          label: "Discard",
          icon: "x",
          section: "Describe",
          detail: "⇧⌫",
          destructive: true,
          divider: true,
          keepOpen: true,
          run: () => actions.discardClip(),
        },
        {
          id: "describe:discard-all",
          label: "Discard all",
          icon: "trash-2",
          section: "Describe",
          detail: count(review.total, "clip", "clips"),
          destructive: true,
          run: () => actions.discardAll(),
        }
      );
      return rows;
    },
  };
}

function describeCommands(context: PaletteContext): PaletteCommand[] {
  const describe = context.describe;
  const { actions } = context;
  if (!describe) {
    // Describe is on and has nothing to offer: say why, so the rows aren't
    // simply gone with no clue where they went.
    const blocked = context.describeBlocked;
    if (!blocked) return [];
    return [
      {
        id: "describe:blocked",
        label: blocked.label,
        icon: "sparkles",
        section: "Describe",
        keywords: `describe uncategorized selected ${DESCRIBE_WORDS} setup key license`,
        run: () => actions.showHint(blocked.hint),
      },
    ];
  }
  const items: PaletteCommand[] = [];

  if (describe.running) {
    items.push({
      id: "describe:stop",
      label: "Stop describing",
      icon: "square",
      section: "Describe",
      detail: `${describe.done} of ${describe.total}`,
      keywords: `${DESCRIBE_WORDS} cancel`,
      run: () => actions.stopDescribing(),
    });
  } else {
    if (describe.uncategorized.length > 0) {
      items.push({
        id: "describe:uncategorized",
        label: "Describe uncategorized",
        icon: "sparkles",
        section: "Describe",
        detail: String(describe.uncategorized.length),
        keywords: `describe uncategorized clippings ${DESCRIBE_WORDS}`,
        stage: depthStage("Describe uncategorized", describe.uncategorized, (depth) =>
          actions.describeUncategorized(depth)
        ),
      });
    }
    if (describe.sortable.length > 0) {
      items.push({
        id: "sort:home",
        label: `Sort ${context.homeGrid} into grids`,
        icon: "corner-up-right",
        section: "Describe",
        detail: String(describe.sortable.length),
        keywords: `sort inbox home file grids auto organize tidy ${DESCRIBE_WORDS}`,
        run: () => actions.sortClips(describe.sortable),
      });
    }
    if (describe.failed > 0) {
      items.push({
        id: "describe:retry",
        label: "Retry failed",
        icon: "rotate-ccw",
        section: "Describe",
        detail: String(describe.failed),
        keywords: `${DESCRIBE_WORDS} describe again`,
        run: () => actions.retryDescribeFailed(),
      });
    }
  }

  // Not while a run is going: applying would race the run's own writes.
  if (describe.review && !describe.running) {
    items.push({
      id: "describe:review",
      label: "Review suggestions",
      icon: "list-checks",
      section: "Describe",
      detail: count(describe.review.total, "clip", "clips"),
      keywords: `review suggested categories ${DESCRIBE_WORDS} new approve`,
      stage: reviewStage(describe.review, context),
    });
  }
  return items;
}

const REVISIT_WORDS = "serendipity random shuffle rediscover forgotten old declutter tidy clean keep forget";

/** The pass, one clip at a time: keep or forget it, then the way back and the way out. */
function revisitStage(revisit: RevisitContext, actions: PaletteActions): PaletteStage {
  const view = revisit.session;
  const placeholder = "Keep it or forget it…";
  if (!view) {
    // Opening the row starts a pass, and the render that follows shows it.
    // The placeholder is set from this stage, so it already says the right thing.
    return { title: "Revisit", placeholder, items: () => [], onShow: () => actions.startRevisit() };
  }
  const marked = view.mark === "forget" ? " · forgetting" : view.mark === "keep" ? " · keeping" : "";
  const archive = revisit.forget === "archive";
  return {
    title: `Revisit · ${view.position} of ${view.total}`,
    placeholder,
    subject: [view.path],
    position: `${view.position} of ${view.total}${marked}`,
    step: (delta) => actions.stepRevisit(delta),
    onShow: () => actions.revisitShown(),
    arrows: { left: () => actions.decideRevisit("forget"), right: () => actions.decideRevisit("keep") },
    items: () => {
      const finish: PaletteCommand = {
        id: "revisit:finish",
        label: "Finish",
        icon: "check-check",
        section: "Grids",
        detail:
          view.counts.forgotten > 0
            ? `${archive ? "archive" : "forget"} ${count(view.counts.forgotten, "clip", "clips")}`
            : "nothing to forget",
        keywords: "done end close",
        run: () => actions.finishRevisit(),
      };
      const rows: PaletteCommand[] = [
        {
          id: "revisit:keep",
          label: "Keep",
          icon: "heart",
          section: "Grids",
          ...(view.mark === "keep" ? { detailIcon: "check" } : { detail: "→" }),
          keepOpen: true,
          run: () => actions.decideRevisit("keep"),
        },
        {
          id: "revisit:forget",
          label: "Forget",
          icon: archive ? "archive" : "trash-2",
          section: "Grids",
          ...(view.mark === "forget" ? { detailIcon: "check" } : { detail: "←" }),
          destructive: true,
          keepOpen: true,
          run: () => actions.decideRevisit("forget"),
        },
      ];
      if (view.position > 1) {
        rows.push({
          id: "revisit:previous",
          label: "Previous clip",
          icon: "arrow-left",
          section: "Grids",
          detail: "⇧⇥",
          keepOpen: true,
          run: () => actions.stepRevisit(-1),
        });
      }
      // Once every clip is decided, finishing is the one thing left to do.
      if (view.finished) return [finish, ...rows.map((row, i) => ({ ...row, divider: i === 0 }))];
      return [...rows, { ...finish, divider: true }];
    },
  };
}

function revisitCommands(context: PaletteContext): PaletteCommand[] {
  const revisit = context.revisit;
  if (!revisit || (!revisit.session && revisit.available === 0)) return [];
  const view = revisit.session;
  return [
    {
      id: "revisit",
      label: "Revisit",
      icon: "shuffle",
      section: "Grids",
      detail: view
        ? `${view.position} of ${view.total}`
        : count(Math.min(REVISIT_SIZE, revisit.available), "clip", "clips"),
      keywords: REVISIT_WORDS,
      stage: revisitStage(revisit, context.actions),
    },
  ];
}

/**
 * In section order, which is the order the palette shows them in. Undo and
 * Redo come ahead of Select all and Reset zoom, which share their section.
 */
export function buildCommands(context: PaletteContext): PaletteCommand[] {
  return [
    ...selectionCommands(context),
    ...describeCommands(context),
    ...revisitCommands(context),
    ...gridCommands(context),
    ...filterCommands(context),
    ...historyCommands(context),
    ...captureCommands(context),
  ];
}
