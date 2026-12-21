import { ORIKO_ICON_ID } from "./core/icon";
import { ItemView, Notice, Platform, TFile, WorkspaceLeaf, normalizePath } from "obsidian";
import { absolutePath, vaultOnDisk } from "./convert";
import { copyToDownloads, revealInFinder, systemAvailable } from "./core/system";
import { canShareFiles, shareFiles, shareNotice } from "./core/share";
import type { ShareItem } from "./core/share";
import { mimeForPath } from "./core/formats";
import { ActionBar } from "./action-bar";
import { DESCRIBE_DEPTHS, buildCommands, facetValueCommands, offersDescribe } from "./core/commands";
import type { DescribeContext, PaletteContext, RevisitContext } from "./core/commands";
import { ConfirmDeleteModal } from "./confirm";
import { isDateToken, todayISO } from "./core/dates";
import { settled } from "./core/settle";
import { Sheet } from "./sheet";
import type { SheetRow } from "./sheet";
import { holdingAcross, isEditable, toggleAcross, withValue } from "./core/editable";
import { ContextMenu } from "./context-menu";
import {
  openDeleteGrid,
  openGridEditor,
  openGridsManager,
  openNewSmartGrid,
  openNewGrid,
  openRemoveFolders,
  openFolderEditor,
  openRemoveFolder,
} from "./grid-sheets";
import { DetailView } from "./detail";
import { classifyDrop, describeSkipped, titleForDropped, wantsDrop } from "./core/drop";
import type { MenuItem } from "./context-menu";
import type { FoldersController, GridsController } from "./grid-sheets";
import { FOLDER_WIDTHS, folderTileId, partitionWall, planFolderMove } from "./core/folders";
import { resolveLook } from "./core/look";
import { slotCandidates, surveyProperties } from "./core/facet-catalog";
import type { GridLook, ResolvedLook } from "./core/look";
import { History } from "./core/history";
import type { FolderSpace, FolderTileModel, FolderWidth } from "./core/folders";
import { GridRenderer } from "./grid";
import { groupedMenu } from "./core/layout";
import type OrikoPlugin from "./main";
import { Palette } from "./palette";
import { resourceUrl } from "./convert";
import { PlaybackController } from "./core/playback";
import { isHttpUrl } from "./core/resolve";
import type { ProgressState } from "./core/progress";
import type { PropertyVocabulary } from "./core/filter";
import {
  activeCount,
  smartMembers,
  emptyFilter,
  facetDefs,
  facetLabel,
  facetsOf,
  heldFirst,
  isEmptyValue,
  isFilterEmpty,
  matchesFilter,
  propertyVocabulary,
  pruneFilter,
  rankByColor,
  toggleFacet,
  typedFacets,
  valueLabel,
  withHeldValues,
} from "./core/filter";
import type { FacetDef, FilterState } from "./core/filter";
import { PENDING_RETRY_MS, PendingSources } from "./core/pending";
import { SpaceBar } from "./space-bar";
import { STAGES, expandStage, shrinkStage, stageLabel } from "./core/density";
import type { DensityStage } from "./core/density";
import { describeFiles, savableFiles } from "./core/media-refs";
import { orphansAfterDeleting, removeMedia } from "./sweep";
import {
  effectiveGrid,
  filterByGrid,
  groupedGrids,
  hotkeyPosition,
  isSmartGrid,
  membersOf,
  orderedGrids,
  validateGridName,
} from "./core/spaces";
import type { GridSpace, PlacedGrid } from "./core/spaces";
import { sortTargets, sortablePaths } from "./core/sort";
import { emptyWall } from "./core/empty-wall";
import type { EmptyAction } from "./core/empty-wall";
import { EmptyWallPanel } from "./empty-wall-panel";
import type { GridRegistry } from "./core/sort";
import { BUILDING_PREFIX, buildTiles, buildingTile, colorSource, previewOf } from "./core/tile";
import { colorDot, isBroadColor, isHexColor } from "./core/colors";
import { advance } from "./core/building";
import type { TileLooks, TileModel } from "./core/tile";
import type { PostSite } from "./core/posts";
import { postCardMode } from "./core/settings";
import type { ClippingRecord } from "./core/scan";
import { steamAppId } from "./core/steam";
import { needsDescribing } from "./core/describe";
import type { FrontmatterWrite } from "./core/editable";
import type { DescribeWriter } from "./describe-service";
import { summaryText } from "./core/describing";
import type { ClipStatus } from "./core/describing";
import type { ClipMedia } from "./clip-panel";


export const VIEW_TYPE_GRID = "oriko";

/** The longest a sorted clip is kept on the wall for its pill, should the wall never let it go. */
const DEPART_LIMIT_MS = 8000;
/** Dash and gap for the drop frame, in pixels, before they are rounded to fit
    the perimeter. Small: the frame is the size of the pane, and dashes big
    enough to count read as a barber's pole rather than a border. */
const DASH = 5;
const GAP = 6;

/**
 * Most clippings the palette lists at once. A cap rather than a scroll to
 * the horizon: past a handful you are not reading the list any more, you are
 * typing more of the query, and leaving room below them is what keeps the
 * commands reachable without scrolling.
 */
const PALETTE_CLIPPINGS = 8;

/**
 * How long a just-clipped note stays worth flying to.
 *
 * The flight waits for the tile rather than firing on the spot, because a
 * fresh clipping often has no cover until the archiver resolves one. Some
 * never get a renderable cover at all, and without a deadline that clipping
 * would leave a reveal armed to go off on whatever unrelated repaint came
 * next, minutes later.
 */
const REVEAL_WINDOW_MS = 20000;
/**
 * How long a finished clip's card waits for its clipping to reach the wall
 * before letting go. The arrival is a frame or two away; this only bounds
 * the case where it lands somewhere this wall does not show.
 */
const BUILD_GRACE_MS = 1500;
/** How long the pane has to hold still before the wall is laid out for it. */
const RESIZE_SETTLE_MS = 120;

export class OrikoView extends ItemView {
  private grid: GridRenderer | null = null;
  private observer: ResizeObserver | null = null;
  private playback: PlaybackController | null = null;
  /**
   * Cards for clips in progress, newest last. Each stands at the front of
   * the wall until its note exists and the wall shows it, then hands itself
   * to that clipping (see applyFilter). A finished one whose clipping this
   * wall does not show is let go.
   */
  private builds: Array<{
    id: string;
    tile: TileModel;
    path: string;
    finishedAt: number;
    /** A blob: URL made for a pasted picture's preview, released once the card is gone. */
    blob: string;
  }> = [];
  private buildSeq = 0;
  private actionBar: ActionBar | null = null;
  private menu: ContextMenu | null = null;
  private detail: DetailView | null = null;
  private spaceBar: SpaceBar | null = null;
  private palette: Palette | null = null;
  /** Stops this wall watching Describe runs. */
  private unwatchDescribe: (() => void) | null = null;
  /** A clipping just made here, to fly to as soon as it has a tile. */
  private pendingReveal: { path: string; until: number } | null = null;
  private onGridKey: ((event: KeyboardEvent) => void) | null = null;
  private refreshFrame = 0;
  /** A refresh that arrived while a menu, sheet or selection was up. */
  private refreshHeld = false;
  /**
   * The narrowing on the grid now showing. Dropped on a switch and never
   * written to disk: a filter hides things, and one that outlives the grid it
   * was set on becomes a wall that looks emptier than it is for a reason
   * nobody remembers. Each grid opens whole.
   */
  private filter: FilterState = emptyFilter();
  /**
   * The folder open on the wall, or null for the grid whole. Session state
   * beside the filter: never saved, dropped on a grid switch.
   */
  private openFolder: string | null = null;
  /** The grid's folder tiles before filtering, beside `facets`. */
  private folderTiles: FolderTileModel[] = [];
  /**
   * Undo and redo for this wall's actions. Session state: an action from
   * an earlier session has nothing captured to restore.
   */
  private history = new History();
  /**
   * Covers that failed to load, keyed by note path and remembered by
   * signature. Recording the signature is what lets a clipping return once
   * archiving gives it a different, working cover.
   */
  private unloadable = new Map<string, string>();
  /** The site cards this wall draws, and how, as the settings say right now. */
  private looks(): TileLooks {
    return {
      steam: (record: ClippingRecord) => this.plugin.steam.lookFor(record),
      post: (record: ClippingRecord) => this.plugin.posts.lookFor(record),
      steamMode: this.plugin.settings.steamCards,
      postMode: (site: PostSite) => postCardMode(this.plugin.settings, site),
    };
  }
  /**
   * Covers waiting on a file the vault has not registered yet, kept apart
   * from `unloadable` because they are not failures: an attachment written a
   * moment ago resolves to nothing for a beat and then resolves fine.
   */
  private pending = new PendingSources();
  private sheet: Sheet | null = null;
  /**
   * Values set from the open menu, before the vault has confirmed them.
   *
   * The tick has to land on the click that caused it, and a write is a disk
   * round trip and a metadata event away. The menu therefore reads this first
   * and the note second. Dropped when a menu opens, and on a failed write, so
   * it can never disagree with the vault for longer than one menu.
   */
  private edited = new Map<string, string[]>();
  /**
   * One property's values, frozen for the life of an open menu.
   *
   * Recounting on every tick reordered the rows under the pointer, because
   * the list is ordered by how many clippings carry each value and ticking
   * one changes that. What a menu offers should not move while you are using
   * it.
   */
  private vocabularies = new Map<string, PropertyVocabulary>();

  constructor(leaf: WorkspaceLeaf, private plugin: OrikoPlugin) {
    super(leaf);
  }

  getViewType(): string {
    return VIEW_TYPE_GRID;
  }

  getDisplayText(): string {
    return "Oriko";
  }

  getIcon(): string {
    return ORIKO_ICON_ID;
  }

  async onOpen(): Promise<void> {
    this.contentEl.empty();
    this.contentEl.addClass("oriko-view");

    const capture = this.plugin.capture;
    capture.onBegin = (source) => this.beginBuild(source);
    capture.onProgress = (state) => this.progressBuild(state);
    capture.onPreview = (url) => this.previewBuild(url);
    capture.onCreating = (path) => {
      const build = this.activeBuild();
      if (build) build.path = path;
    };
    capture.onFinished = (_label, path) => {
      const build = this.builds.find((b) => b.path === path);
      if (build) {
        build.finishedAt = performance.now();
        // A fallback, for a clipping that lands somewhere this wall does not
        // show: the paint its arrival schedules normally hands the card over.
        window.setTimeout(() => {
          if (this.builds.includes(build)) this.applyFilter({});
        }, BUILD_GRACE_MS + 100);
      }
      // Armed, not flown: the tile does not exist until the index change
      // this capture is about to cause has been painted.
      this.pendingReveal = { path, until: performance.now() + REVEAL_WINDOW_MS };
      this.reportCaptureHome(path);
      // Clipped while a folder was open: it goes into the folder, which is
      // where you were looking. The note is the plugin's own and a minute
      // old, so a second frontmatter write here is not a rewrite of anything
      // clipped.
      if (this.openFolder) void this.assign([path], this.activeGrid().name, this.openFolder);
    };

    this.grid = new GridRenderer(this.app, this.contentEl);
    this.grid.onDeparted = (id) => this.departed(id);
    this.emptyWall = new EmptyWallPanel(this.contentEl, (action) => this.emptyAction(action));
    this.grid.setDensity(this.look().tileSize);
    this.grid.setTileSlots(this.tileSlots());
    this.playback = new PlaybackController(this.grid.viewportEl, this.look().autoplayVideo);

    this.grid.onRendered = () => {
      this.playback?.prune();
      for (const media of this.grid?.mountedMedia() ?? []) {
        this.playback?.observe(media);
      }
    };

    // Hovering a card plays it even when autoplay is off, which is the only
    // way a video moves on such a wall.
    this.grid.onHoverMedia = (media) => this.playback?.hover(media);

    this.grid.onDeleteRequested = (ids: string[]) => {
      const folders = this.selectedFolders();
      if (folders.length > 0) this.confirmRemoveFolders(folders);
      else this.confirmDelete(ids);
    };
    this.grid.onPropertiesRequested = (ids: string[]) => {
      const anchor = this.actionBar?.propertiesAnchor() ?? { x: 0, y: 0 };
      this.editProperties(ids, anchor.x, anchor.y);
    };

    this.actionBar = new ActionBar(this.contentEl, {
      onProperties: (x, y) => this.editProperties(this.grid?.selectedIds() ?? [], x, y),
      onDescribe: (x, y) => this.menu?.open(this.describeRows(this.grid?.selectedIds() ?? []), x, y),
      onDelete: () => this.removeSelection(),
      // Both routed by what is picked: the bar is the same buttons
      // whichever it is, and the kind is what they mean.
      onMoveToGrid: (x, y) => {
        const folders = this.selectedFolders();
        const rows =
          folders.length > 0
            ? this.folderGridMoveRows(folders)
            : this.gridMoveRows(this.grid?.selectedIds() ?? []);
        this.menu?.open(rows, x, y);
      },
      onMoveToFolder: (x, y) =>
        this.menu?.open(this.folderMoveRows(this.grid?.selectedIds() ?? []), x, y),
      onDone: () => this.grid?.clearSelection(),
    });
    this.grid.onSelectionChanged = (ids: string[]) => {
      this.actionBar?.setSelection(
        ids,
        this.grid?.selectionKind() === "folders" ? "folders" : "clippings"
      );
      this.actionBar?.setFolderable(this.canFile());
      this.actionBar?.setDescribable(offersDescribe(this.describeContext()));
      if (ids.length === 0) this.releaseRefresh();
      // The wall's own controls give up the bottom to the selection bar,
      // there being room for only one of them across a phone.
      if (Platform.isMobile) this.spaceBar?.setHidden(ids.length > 0);
    };

    this.menu = new ContextMenu(this.contentEl);
    this.sheet = new Sheet(this.contentEl);
    this.menu.onClosed = () => this.releaseRefresh();
    this.sheet.onClosed = () => this.releaseRefresh();
    // The same rows as the wall's plus button: right-clicking the wall is
    // the other way of asking what can be made here.
    this.grid.onSpaceContextRequested = (x, y) => this.openCreate(x, y);

    this.grid.onContextRequested = (ids, x, y) => {
      this.edited.clear();
      this.vocabularies.clear();
      // Rebuilt on each tick: the property rows are keepOpen, so without this
      // the menu would go on showing the values the clipping had when it
      // opened. Same reason the filter menu passes one.
      this.menu?.open(this.menuItems(ids), x, y, () => this.menuItems(ids));
    };

    this.spaceBar = new SpaceBar(this.contentEl, {
      onSwitcher: (x, y) => this.openSwitcher(x, y),
      onCreate: (x, y) => this.openCreate(x, y),
      onSettings: (x, y) => this.openSettings(x, y),
      onFilter: (x, y) => this.openFilter(x, y),
      onBack: () => this.leaveFolder(),
      onDescribe: () => this.palette?.open(),
      onReview: () => this.palette?.openStage("describe:review"),
    });
    this.spaceBar.setActive(this.activeGrid());
    this.unwatchDescribe = this.plugin.describer.watch({
      status: (path, status) => {
        this.noteDeparture(path, status);
        this.grid?.setDescribeStatus(path, status);
      },
      progress: (state) => {
        this.spaceBar?.setDescribeProgress(state);
        this.grid?.setDescribeRun(state !== null);
        this.actionBar?.setDescribable(offersDescribe(this.describeContext()));
      },
      finished: (summary) => this.spaceBar?.finishDescribe(summaryText(summary)),
      pending: () => this.spaceBar?.setReview(this.describeContext()?.review?.total ?? 0),
    });
    this.watchBottomInset();

    /*
     * Wakes up :active on the wall's chrome, on touch.
     *
     * WebKit applies :active to an element only when a touch handler is
     * attached to it or to something above it. The plugin's one touch
     * handler is on the viewport, and every floating control, the space bar,
     * the selection bar, the detail view's own buttons,
     * is a sibling of the viewport rather than a descendant. So none of them
     * were ever in the active state, their press transitions had nothing to
     * animate, and every tap landed with no feedback at all.
     *
     * This handler exists to be attached and does nothing else, which is the
     * documented way to ask for the behaviour. Passive, so it cannot affect
     * scrolling by even the appearance of intent.
     */
    this.registerDomEvent(this.contentEl, "touchstart", () => {}, { passive: true });

    this.palette = new Palette(this.contentEl, {
      pools: (query) => {
        // One context for both, for the reason paletteContext builds its defs
        // once: reading the wall is the expensive half of a keystroke.
        const context = this.paletteContext();
        return { commands: buildCommands(context), values: facetValueCommands(context, query) };
      },
      // Every clipping in the vault, not just this wall's: the whole point
      // of searching is to find the one you cannot remember filing.
      clippings: () => this.plugin.index.records(),
      options: () => ({
        limit: PALETTE_CLIPPINGS,
        activeGrid: this.activeGrid().name,
        homeGrid: this.plugin.settings.homeGridName,
        registered: this.registered(),
      }),
      onClipping: (path) => this.revealClipping(path),
      preview: (path) => this.previewUrl(path),
      clipMedia: (path) => this.clipMedia(path),
    });

    this.onGridKey = (event: KeyboardEvent) => {
      if (this.app.workspace.getActiveViewOfType(OrikoView) !== this) return;
      // The detail view registers in the capture phase too and owns its keys
      // while it is up.
      if (this.detail?.isOpen) return;

      // Escape backs out of a folder once nothing else is up to close: the
      // palette, a sheet, a menu and the selection all take it first.
      if (
        event.key === "Escape" &&
        this.openFolder &&
        !this.palette?.isOpen &&
        !this.sheet?.isOpen &&
        !this.menu?.isOpen &&
        (this.grid?.selectedIds().length ?? 0) === 0
      ) {
        event.preventDefault();
        this.leaveFolder();
        return;
      }

      // Undo and redo, while the wall has the keyboard: a sheet, a menu or
      // a text field takes the chord for its own.
      if (
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        event.key.toLowerCase() === "z" &&
        !this.palette?.isOpen &&
        !this.sheet?.isOpen &&
        !(event.target as HTMLElement | null)?.closest("input, textarea, [contenteditable='true']")
      ) {
        event.preventDefault();
        event.stopPropagation();
        void (event.shiftKey ? this.redo() : this.undo());
        return;
      }

      if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey) return;

      // Fallback only. ⌘K is claimed by Obsidian's own dispatcher, so the
      // command in main.ts is what actually carries it; this catches ctrl+K
      // and any platform where the chord does reach the document. Skipped
      // when the command already ran, or the two would open and close it in
      // the same keystroke.
      if (event.key.toLowerCase() === "k") {
        if (event.defaultPrevented) return;
        event.preventDefault();
        event.stopPropagation();
        this.togglePalette();
        return;
      }

      // The palette has the keyboard while it is up, grid hotkeys included:
      // switching walls out from under a search would leave it answering
      // about a wall that is no longer there.
      if (this.palette?.isOpen) return;

      const position = hotkeyPosition(event.key);
      if (position === null) return;
      const grid = this.allGrids()[position];
      if (!grid) return;

      // Obsidian binds these to tab switching, so this only wins while the
      // wall has focus, the same bargain the zoom keys already make.
      event.preventDefault();
      event.stopPropagation();
      this.activate(grid.name);
    };
    document.addEventListener("keydown", this.onGridKey, true);
    this.grid.onExportRequested = (ids) => void this.exportToDownloads(ids);
    this.grid.onOpenFolder = (name) => this.enterFolder(name);
    this.grid.onFolderContextRequested = (name, x, y) => this.openFolderMenu(name, x, y);
    this.grid.onFolderResized = (name, width) => void this.resizeFolder(name, width);

    this.detail = new DetailView(this.app, this.contentEl, {
      onExport: (id) => void this.exportToDownloads([id]),
      onReveal: (id) => this.revealFirstFile(id),
      onDelete: (id) => this.confirmDelete([id]),
      onOpenNote: (id) => this.openNote(id),
      onEditProperties: (id, x, y) => this.editProperties([id], x, y),
      isMenuOpen: () => this.menu?.isOpen ?? false,
    }, () => this.look().filterProperties, () => this.plugin.settings.openMuted, this.paletteOf);
    this.detail.onClosed = () => {
      this.grid?.focusTile(null);
      this.playback?.setEnabled(this.look().autoplayVideo);
    };
    this.grid.onOpenDetail = (model, origin) => {
      // Hidden when the stage appears, not on click: the media's true size
      // is resolved first, and hiding early leaves a hole in the meantime.
      const detail = this.detail;
      if (!detail) return;
      detail.onStageReady = () => {
        this.grid?.focusTile(model.id);
        // Nothing behind the backdrop is worth decoding. This mattered less
        // when only four tiles could play at once.
        this.playback?.setEnabled(false);
      };
      void detail.open(model, origin, () => this.grid?.tileRect(model.id) ?? null);
    };

    this.detail.onNavigate = (current, direction) => {
      const next = this.grid?.neighbor(current.id, direction);
      if (!next || !this.detail?.isOpen) return;
      // The wall follows behind the overlay, so the tile is mounted and the
      // eventual close flight has somewhere real to land.
      this.grid?.focusTile(next.id);
      this.grid?.reveal(next.id, { fit: false, select: false });
      void this.detail.show(next, () => this.grid?.tileRect(next.id) ?? null);
    };

    this.grid.onSourceFailed = (id: string, signature: string) => {
      if (this.unloadable.get(id) === signature) return;
      this.unloadable.set(id, signature);
      this.refresh();
    };

    this.grid.onSourcePending = (id: string, signature: string) => {
      // Still worth waiting for: paint again shortly and see if the vault has
      // caught up. Only once its patience is spent does the cover count as
      // one that will never load.
      if (this.pending.wait(id, signature)) {
        window.setTimeout(() => {
          // The view can close inside the wait, and a repaint would then run
          // against a grid that is already gone.
          if (this.grid) this.refresh();
        }, PENDING_RETRY_MS);
        return;
      }
      if (this.unloadable.get(id) === signature) return;
      this.unloadable.set(id, signature);
      this.refresh();
    };

    this.plugin.index.onChange(() => this.refresh());
    this.plugin.archiver.onChange(() => this.refresh());
    this.plugin.steam.onChange(() => this.refresh());
    this.plugin.posts.onChange(() => this.refresh());
    // New palettes change nothing on a wall no colour is chosen on: the
    // counts are read when the menu opens. Only a colour filter or a colour
    // smart grid has anything to re-rank.
    this.plugin.colors.onChange(() => {
      if (this.colorChosen()) this.refresh();
    });

    // The stage is a fixed frame: the wall pans inside it, and nothing else
    // may move it. Overflow: hidden stops a user scrolling it but not the
    // browser doing so on someone's behalf, which focus, scrollIntoView and
    // an overscrolling child list all ask for. One rule, enforced here,
    // rather than a promise every new surface has to remember to keep.
    this.registerDomEvent(this.contentEl, "scroll", () => {
      if (this.contentEl.scrollTop !== 0) this.contentEl.scrollTop = 0;
      if (this.contentEl.scrollLeft !== 0) this.contentEl.scrollLeft = 0;
    });

    // The wall waits for the pane to stop moving. A sidebar toggle animates
    // its width over a couple of hundred milliseconds, and laying the wall
    // out on every frame of that rewrote every visible tile's size and
    // re-rasterized every video each time, which is what the toggle spent
    // its animation on. One layout at the end, restaged like a grid switch
    // rather than glided. The detail panel is a single element and keeps
    // following live.
    const relayoutSettled = settled(
      () => this.grid?.relayout({ restage: true }),
      RESIZE_SETTLE_MS,
      window
    );
    this.register(() => relayoutSettled.cancel());
    this.observer = new ResizeObserver(() => {
      relayoutSettled.call();
      this.detail?.relayout();
    });
    this.observer.observe(this.contentEl);

    // Paste a link anywhere in the grid to clip it, the way you would drop
    // a URL into a board app.
    this.registerDomEvent(document, "paste", (event: ClipboardEvent) => {
      if (this.app.workspace.getActiveViewOfType(OrikoView) !== this) return;
      // Pasting into the palette's search box is typing, not clipping.
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, [contenteditable='true']")) return;
      const data = event.clipboardData;
      if (!data) return;

      // Media data first: copying an image from a browser also puts its URL
      // on the clipboard, and the bytes in hand beat a link to fetch.
      const file = Array.from(data.files).find(
        (f) => f.type.startsWith("image/") || f.type.startsWith("video/")
      );
      if (file) {
        event.preventDefault();
        void this.plugin.capture.captureMedia(file);
        return;
      }

      const text = data.getData("text/plain")?.trim();
      if (!text) return;
      event.preventDefault();
      void this.plugin.capture.capture(text);
    });

    this.installDropTarget();

    this.refresh();
  }

  /**
   * Dropping pictures, videos or a web link onto the wall clips them, the same
   * three things a paste can carry.
   *
   * dragover has to cancel the event on every single move, not merely once on
   * entry: the drop event never fires otherwise, and Obsidian takes the file
   * instead and imports it as an attachment beside the note you last had open.
   */
  private installDropTarget(): void {
    const el = this.contentEl;

    // The frame's dashes, as a stroke rather than a border, because a CSS
    // border cannot have its dash offset animated and a stroke can. One rect,
    // so the dashes run continuously round the corners instead of four edges
    // meeting at seams. Made once and hidden by CSS until a drag arrives.
    const frame = el.createSvg("svg", { cls: "pg-drop-frame" });
    frame.setAttribute("aria-hidden", "true");
    const dashes = frame.createSvg("rect");

    // dragleave fires again every time the pointer crosses into a child, and
    // the wall is nothing but children. Counting entries against leaves is
    // what stops the target strobing the whole way across the grid.
    let depth = 0;
    /**
     * Fits the dash pattern to the frame it is going round.
     *
     * A dash pattern restarts at the path's start point, so unless the
     * perimeter divides evenly by one dash plus one gap, the last dash lands
     * on top of the first and the top left corner wears a join. Rounding the
     * period to whatever divides the actual perimeter costs a fraction of a
     * pixel each and leaves no seam at all.
     *
     * The perimeter is worked out from the box rather than asked of the path.
     * getTotalLength on a rect whose geometry comes from CSS depends on style
     * and layout having already run, and this is called in the same tick as
     * the class that reveals it, so it was reporting nothing and leaving the
     * seam it exists to remove. Arithmetic on a rounded rectangle needs
     * neither.
     */
    const fitDashes = (): void => {
      const box = el.getBoundingClientRect();
      // 11px a side: the overlay's 10px inset plus half the 2px stroke.
      const width = box.width - 22;
      const height = box.height - 22;
      if (width <= 0 || height <= 0) return;

      const radius = Math.min(
        parseFloat(window.getComputedStyle(dashes).rx) || 0,
        width / 2,
        height / 2
      );
      // Four straights shortened by a radius at each end, plus the four
      // quarter-circles of the corners, which together make one whole one.
      const length = 2 * (width + height) - 8 * radius + 2 * Math.PI * radius;
      if (!(length > 0)) return;

      const count = Math.max(1, Math.round(length / (DASH + GAP)));
      const period = length / count;
      const dash = period * (DASH / (DASH + GAP));
      dashes.style.strokeDasharray = `${dash} ${period - dash}`;
      // One whole period per cycle, so the loop closes on itself.
      el.style.setProperty("--pg-drop-period", `${period}px`);
    };

    const show = (on: boolean): void => {
      if (!on) depth = 0;
      // Named while it is up, because a drop does not always land where you
      // are looking: nothing is filed into a smart grid, so one on screen
      // sends the clipping home and the frame should say so before the drop
      // rather than a toast after it. Carried as a custom property, the label
      // being ::after content and there being no element to set text on.
      if (on) {
        const space = this.activeGrid();
        const target = isSmartGrid(space) ? this.plugin.settings.homeGridName : space.name;
        el.style.setProperty("--pg-drop-label", JSON.stringify(`Drop to add to ${target}`));
      }
      el.toggleClass("is-drop-target", on);
      // After the class, never before: the frame is display none until it is
      // there, and a hidden path has no length to measure.
      if (on) fitDashes();
    };

    this.registerDomEvent(el, "dragenter", (event: DragEvent) => {
      const types = Array.from(event.dataTransfer?.types ?? []);
      // Files are sealed until the drop, so the list of types is the whole of
      // what can be known while there is still time to show a target.
      if (!wantsDrop(types)) return;
      event.preventDefault();
      depth++;
      show(true);
    });

    this.registerDomEvent(el, "dragover", (event: DragEvent) => {
      if (!wantsDrop(Array.from(event.dataTransfer?.types ?? []))) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    });

    this.registerDomEvent(el, "dragleave", () => {
      depth = Math.max(0, depth - 1);
      if (depth === 0) show(false);
    });

    this.registerDomEvent(el, "drop", (event: DragEvent) => {
      const data = event.dataTransfer;
      if (!data) return;

      const plan = classifyDrop(
        Array.from(data.files).map((file) => ({ name: file.name, type: file.type })),
        data.getData("text/uri-list") || data.getData("text/plain") || ""
      );
      // Left alone deliberately, so Obsidian's own drags still do what they
      // have always done rather than dying against a preventDefault.
      if (plan.kind === "ignore") return;

      event.preventDefault();
      show(false);

      if (plan.kind === "unsupported") {
        new Notice(`Oriko: ${describeSkipped(plan.skipped)}`);
        return;
      }

      if (plan.kind === "url") {
        void this.plugin.capture.capture(plan.url);
        return;
      }

      if (plan.skipped.length > 0) {
        new Notice(`Oriko: ${describeSkipped(plan.skipped)}`);
      }
      void this.captureDropped(data.files, plan.files.map((file) => file.name));
    });

    // A drag that ends outside the window never sends a leave, so the target
    // would stay lit over a wall that is no longer expecting anything.
    this.registerDomEvent(window, "dragend", () => show(false));
    this.registerDomEvent(window, "blur", () => show(false));
  }

  /**
   * Saves dropped files one at a time.
   *
   * Sequential rather than in parallel: each capture writes an attachment and
   * a note and drives the one progress bar, and several racing each other
   * would fight over the bar and over the unique-name check that keeps two
   * files landing in the same second from overwriting one another.
   */
  private async captureDropped(files: FileList, wanted: string[]): Promise<void> {
    const taking = new Set(wanted);
    for (const file of Array.from(files)) {
      if (!taking.has(file.name)) continue;
      await this.plugin.capture.captureMedia(file, titleForDropped(file.name));
    }
  }

  /**
   * Public: the settings tab calls this when the property list changes, so an
   * open wall picks up a new facet without a reload. Filters left over from a
   * facet that has just been switched off are pruned by activeFilter on the
   * way through.
   */
  refreshFacets(): void {
    this.applyFilter({ replace: true });
  }

  /** Settings changed a tile corner; the wall redraws its badges in place. */
  refreshTileProperties(): void {
    this.grid?.setTileSlots(this.tileSlots());
  }

  /**
   * Puts the five look settings onto the wall.
   *
   * Called on a grid switch, after an edit to a look, and after the settings
   * tab moves a shared value, since any of the three can change what is in
   * force here without a tile changing. Filter properties need no call: the
   * filter menu and the detail panel both read the accessor as they open.
   */
  applyLook(): void {
    const look = this.look();
    this.grid?.setDensity(look.tileSize);
    this.grid?.setTileSlots({ date: look.tileDate, property: look.tileProperty });
    // The detail view restores playback on close, so obeying the setting
    // underneath it would set the wall playing behind the backdrop.
    if (!this.detail?.isOpen) this.playback?.setEnabled(look.autoplayVideo);
  }

  private tileSlots(): { date: string; property: string } {
    const look = this.look();
    return { date: look.tileDate, property: look.tileProperty };
  }

  /** Public: the ⌘K command in main.ts drives the palette through this. */
  togglePalette(): void {
    if (this.detail?.isOpen) return;
    this.palette?.toggle();
  }

  /**
   * Keeps the wall's floating controls clear of Obsidian's mobile navbar.
   *
   * The navbar is a bar of its own laid over the view, not something the
   * view is sized above, so the space bar and the action bar sit underneath
   * it and the filter and create buttons cannot be reached.
   *
   * There is no height to read: Obsidian publishes --safe-area-inset-bottom
   * and --mobile-toolbar-height, but the latter is the editor's toolbar and
   * neither describes the navbar. So the overlap is measured, which is more
   * honest than a constant anyway: it answers with nothing at all when the
   * navbar is hidden, on a phone that has none, and on desktop.
   */
  private syncBottomInset(): void {
    const navbar = document.body.querySelector<HTMLElement>(".mobile-navbar");
    if (!navbar || !navbar.isShown()) {
      this.contentEl.style.removeProperty("--pg-bottom-inset");
      return;
    }

    const content = this.contentEl.getBoundingClientRect();
    // A view in a background tab is display:none and measures as all
    // zeros, which would pin the inset to 0px until the next resize.
    // Skipped instead: onResize re-measures the moment the tab is shown.
    if (content.width === 0 && content.height === 0) return;

    const bar = navbar.getBoundingClientRect();
    // How much of our own bottom edge the navbar covers, rather than how
    // tall it is: the two differ whenever the view does not run to the
    // bottom of the window.
    const overlap = Math.max(0, content.bottom - bar.top);
    this.contentEl.style.setProperty("--pg-bottom-inset", `${Math.round(overlap)}px`);
  }

  /**
   * Obsidian calls this when the leaf's size changes, which includes going
   * from a hidden background tab to the visible one. That transition fires
   * no workspace resize, so without this a wall opened behind another tab
   * kept a stale inset until it was closed and reopened.
   */
  onResize(): void {
    if (Platform.isMobile) this.syncBottomInset();
  }

  /**
   * The navbar comes and goes, with the keyboard and with rotation, so the
   * measurement is repeated rather than taken once at open.
   */
  private watchBottomInset(): void {
    if (!Platform.isMobile) return;
    this.syncBottomInset();
    this.registerEvent(this.app.workspace.on("resize", () => this.syncBottomInset()));
    this.registerDomEvent(window, "orientationchange", () => this.syncBottomInset());
    // Layout settling after open can move the navbar under us a frame late.
    this.app.workspace.onLayoutReady(() => this.syncBottomInset());
  }

  async onClose(): Promise<void> {
    this.cancelRefresh();
    for (const leaving of this.departing.values()) window.clearTimeout(leaving.timer);
    this.departing.clear();
    this.emptyWall?.destroy();
    this.emptyWall = null;
    if (this.onGridKey) document.removeEventListener("keydown", this.onGridKey, true);
    this.onGridKey = null;
    this.palette?.close();
    this.palette = null;
    this.unwatchDescribe?.();
    this.unwatchDescribe = null;
    this.spaceBar?.destroy();
    this.spaceBar = null;
    this.observer?.disconnect();
    this.observer = null;
    this.playback?.destroy();
    this.playback = null;
    this.plugin.capture.onBegin = null;
    this.plugin.capture.onProgress = null;
    this.plugin.capture.onPreview = null;
    this.plugin.capture.onCreating = null;
    this.plugin.capture.onFinished = null;
    for (const build of this.builds) this.releaseBuild(build);
    this.builds = [];
    this.actionBar?.destroy();
    this.actionBar = null;
    this.menu?.close();
    this.menu = null;
    this.detail?.close(true);
    this.detail = null;
    this.grid?.destroy();
    this.grid = null;
  }

  /** What Export, Reveal and Save to device hand over for a clipping. */
  private filesFor(id: string): string[] {
    const record = this.plugin.index.get(id);
    if (!record) return [];
    return savableFiles(record, this.plugin.archiver.cache);
  }

  /**
   * The rows for editing every editable property of a selection.
   *
   * One clipping or many: each value row reads across the whole selection, a
   * tick where all hold it, a dash where some do, and a tap makes it
   * everywhere or nowhere (toggleAcross). Shared with the detail view's bar
   * and the action bar so every surface offers the same rows and reaches the
   * same single writer, one file at a time.
   */
  propertyRows(ids: string[]): MenuItem[] {
    const rows: MenuItem[] = [];
    for (const def of this.defs()) {
      if (def.source !== "property" || !def.key || !isEditable(def.key)) continue;
      rows.push({
        icon: def.icon,
        label: def.label,
        submenu: this.propertyMenu(ids, def.key),
      });
    }
    return rows;
  }

  /**
   * Grouped by what a row acts on: reaching the clipping, describing it,
   * filing it, destroying it.
   *
   * Describing and filing are ruled apart because the code draws that line
   * too, and for the same reason: a property goes through setProperty behind
   * isEditable, while `grid` is excluded from it and has its own path in
   * assign. One is saying what a clipping is, the other is saying where it
   * lives.
   */
  private menuItems(ids: string[]): MenuItem[] {
    const n = ids.length;
    const count = n === 1 ? "1 selected" : `${n} selected`;

    const reach: MenuItem[] = [];
    const describe: MenuItem[] = [];
    const file: MenuItem[] = [];
    const destroy: MenuItem[] = [];

    if (n === 1) {
      // Touch has no modifier key, so this is the way into selecting more
      // than one thing. Only offered where that is true, and only for a
      // single card, since a menu opened on a selection is already in it.
      if (Platform.isMobile) {
        reach.push({
          icon: "check-circle",
          label: "Select",
          onSelect: () => this.grid?.beginTouchSelection(ids[0]),
        });
      }
      reach.push({
        icon: "file-text",
        label: "Open note",
        onSelect: () => this.openNote(ids[0]),
      });
      const source = this.plugin.index.get(ids[0])?.source ?? "";
      if (isHttpUrl(source)) {
        reach.push({
          icon: "globe",
          label: "Open in browser",
          onSelect: () => {
            window.open(source);
          },
        });
      }
    }

    // Desktop copies into ~/Downloads; mobile hands the file to the share
    // sheet. Same row, same method behind it, and the label says which.
    if (this.onDisk() || canShareFiles(navigator)) {
      reach.push({
        icon: "download",
        label: this.onDisk() ? "Export to Downloads" : "Save to device",
        detail: "⌘E",
        onSelect: () => void this.exportToDownloads(ids),
      });
    }

    // Revealing picks one file, so a selection of many has no single answer.
    // Finder on a desktop, a tab on a phone, and the label says which.
    if (n === 1) {
      reach.push({
        icon: this.onDisk() ? "folder" : "file",
        label: this.onDisk() ? "Reveal in Finder" : "Open file",
        onSelect: () => this.revealFirstFile(ids[0]),
      });
    }

    if (offersDescribe(this.describeContext())) {
      describe.push({
        icon: "sparkles",
        label: "Describe",
        submenu: this.describeRows(ids),
      });
    }
    describe.push(...this.propertyRows(ids));

    if (this.canFile()) {
      file.push({
        icon: "folder",
        label: "Move to folder",
        submenu: this.folderMoveRows(ids),
      });
    }

    // No longer gated on there being a second grid: the submenu now ends in
    // New grid, so on a vault with one grid it is the row that makes the
    // second one rather than a list of nowhere to go.
    file.push({
      icon: "corner-up-right",
      label: "Move to grid",
      submenu: this.gridMoveRows(ids),
    });

    destroy.push({
      icon: "trash-2",
      label: "Delete",
      detail: count,
      destructive: true,
      onSelect: () => this.confirmDelete(ids),
    });

    return groupedMenu([reach, describe, file, destroy]);
  }

  /** The grids a selection can be moved to, ending in New grid, which takes
      the selection with it. Folders offer the same, and a selection that has
      nowhere to go is the reason: the way out of a wall with one grid on it
      is to make the second one from here. */
  /** What Describe can offer on this device right now, or null where it is off or not ready. */
  private describeContext(): DescribeContext | null {
    if (!this.plugin.describeAvailable()) return null;
    const records = this.plugin.index.records();
    return this.plugin.describer.context(
      needsDescribing(records).map((r) => r.path),
      this.sortableClips(records)
    );
  }

  /** The grids and folders, as Sort reads them. */
  private registry(): GridRegistry {
    const settings = this.plugin.settings;
    return { home: settings.homeGridName, grids: settings.grids, folders: settings.folders };
  }

  /** Clips loose in home that Sort could file, or none when there is no grid to file them onto. */
  private sortableClips(records: ClippingRecord[]): string[] {
    const registry = this.registry();
    return sortTargets(registry).length > 0 ? sortablePaths(records, registry) : [];
  }

  /** New arrivals, described as Describe uncategorized would describe them. */
  describeArrived(paths: string[]): Promise<void> {
    return this.plugin.describer.describe(paths, this.describeWriter(), { depth: "standard" });
  }

  /** Describe's depths for a selection, as the selection bar and the right-click menu list them. */
  private describeRows(ids: string[]): MenuItem[] {
    return DESCRIBE_DEPTHS.map((d) => ({
      icon: d.icon,
      label: d.label,
      detail: d.detail,
      onSelect: () => void this.plugin.describer.describe(ids, this.describeWriter(), { depth: d.depth, selected: true }),
    }));
  }

  private gridMoveRows(ids: string[]): MenuItem[] {
    const grids = this.allGrids();
    return [
      ...grids.map((grid) => ({
        icon: grid.icon,
        label: grid.name,
        onSelect: () => void this.moveTo(ids, grid.name),
      })),
      {
        icon: "plus",
        label: "New grid\u2026",
        divider: true,
        // Moved rather than followed: the clippings leave this wall, and the
        // notice says where they went, which is how every other move reads.
        onSelect: () => this.promptNewGrid((saved) => void this.moveTo(ids, saved.name)),
      },
    ];
  }

  /** The folders here, ending in New folder, which takes the selection with it. */
  private folderMoveRows(ids: string[]): MenuItem[] {
    const folders = this.foldersHere();
    return [
      ...folders.map((folder) => ({
        icon: folder.icon,
        label: folder.name,
        onSelect: () => void this.moveToFolder(ids, folder.name),
      })),
      {
        icon: "folder-plus",
        label: "New folder…",
        divider: folders.length > 0,
        onSelect: () => this.promptNewFolder(ids),
      },
    ];
  }

  /**
   * Opens the property rows from the detail view's bar, anchored at the button
   * that asked for them.
   *
   * Elevated, because the detail overlay outranks a menu in the normal stack
   * and the panel would otherwise open behind it. Given a rebuild on the same
   * terms as the wall's menu: these rows keep the panel open so several can be
   * ticked in a row, which only reads correctly if each click repaints them
   * from the state it just wrote.
   */
  private editProperties(ids: string[], x: number, y: number): void {
    if (ids.length === 0) return;
    const rows = (): MenuItem[] => this.propertyRows(ids);
    const items = rows();
    if (items.length === 0) {
      new Notice("Oriko: no editable properties are enabled in settings");
      return;
    }
    this.menu?.open(items, x, y, rows, true);
  }

  private openNote(id: string): void {
    const file = this.app.vault.getAbstractFileByPath(id);
    if (file instanceof TFile) void this.app.workspace.getLeaf(false).openFile(file);
  }

  /**
   * Whether this host can be handed a real path, which is what Finder and the
   * copy into Downloads both come down to. Both halves are asked: mobile's
   * node shim answers for "fs" without throwing, so the module alone is not
   * evidence, and the vault adapter is.
   */
  private onDisk(): boolean {
    return systemAvailable() && vaultOnDisk(this.app.vault);
  }

  /**
   * Shows the archived file itself.
   *
   * Desktop hands it to Finder. A phone has no file manager to hand it to, so
   * it opens the file in a tab instead, which is the nearest thing to the
   * same answer: here is the file this clipping is made of. Obsidian shows an
   * image or a video in a leaf on every platform, so that route needs nothing
   * the host may not have.
   */
  private revealFirstFile(id: string): void {
    const path = this.filesFor(id)[0];
    if (!path) {
      new Notice("Oriko: nothing archived for this clipping yet");
      return;
    }

    if (!this.onDisk()) {
      const file = this.app.vault.getAbstractFileByPath(normalizePath(path));
      if (!(file instanceof TFile)) {
        new Notice("Oriko: that file is no longer in the vault");
        return;
      }
      void this.app.workspace.getLeaf(false).openFile(file);
      return;
    }

    const absolute = absolutePath(this.app.vault, normalizePath(path));
    if (!absolute || !revealInFinder(absolute)) {
      new Notice("Oriko: could not reveal the file");
    }
  }

  /**
   * Saves a copy of everything archived for these clippings out of Obsidian.
   *
   * Two destinations, because the platforms have two different ideas of where
   * a saved file goes: ~/Downloads on a desktop, and on a phone wherever the
   * share sheet is pointed, which is the user's call and not ours to make.
   */
  async exportToDownloads(ids: string[]): Promise<void> {
    if (!this.onDisk()) {
      await this.shareToDevice(ids);
      return;
    }

    let copied = 0;
    for (const id of ids) {
      for (const file of this.filesFor(id)) {
        const absolute = absolutePath(this.app.vault, normalizePath(file));
        if (!absolute) continue;
        const name = file.slice(file.lastIndexOf("/") + 1);
        if (copyToDownloads(absolute, name)) copied++;
      }
    }
    new Notice(
      copied === 0
        ? "Oriko: nothing archived to export yet"
        : `Oriko: exported ${copied} file${copied === 1 ? "" : "s"} to Downloads`
    );
  }

  /**
   * The mobile half: the bytes go to the system share sheet, and iOS offers
   * Save Image or Save to Files alongside everything else that accepts a
   * picture.
   *
   * Read through the vault rather than off disk, since there is no disk path
   * to read from here. That means the file is in memory for as long as the
   * sheet is up, which is why nothing is read until the host has said it can
   * share at all.
   */
  private async shareToDevice(ids: string[]): Promise<void> {
    if (!canShareFiles(navigator)) {
      new Notice(shareNotice("unsupported") ?? "");
      return;
    }

    const items: ShareItem[] = [];
    for (const id of ids) {
      for (const path of this.filesFor(id)) {
        const file = this.app.vault.getAbstractFileByPath(normalizePath(path));
        if (!(file instanceof TFile)) continue;
        try {
          items.push({
            name: file.name,
            mime: mimeForPath(file.name),
            data: await this.app.vault.readBinary(file),
          });
        } catch {
          // One unreadable file does not cost the others their sheet.
        }
      }
    }

    const outcome = await shareFiles(
      {
        host: navigator,
        makeFile: (data, name, mime) => new File([data], name, { type: mime }),
      },
      items
    );
    const notice = shareNotice(outcome);
    if (notice) new Notice(notice);
  }

  /** @param after runs once the clippings are gone, never on a cancel. */
  private confirmDelete(ids: string[], after?: () => void): void {
    const titles = ids.map((id) => this.plugin.index.get(id)?.title ?? id);
    const media = this.doomedMedia(ids);
    new ConfirmDeleteModal(
      this.app,
      titles,
      () => void this.deleteClippings(ids, media.paths).then(after),
      media.paths.length > 0 ? describeFiles(media) : undefined
    ).open();
  }

  /** The archived files these clippings would leave behind, and their size. */
  private doomedMedia(ids: string[]) {
    return orphansAfterDeleting(
      this.app,
      this.plugin.index.records(),
      ids,
      this.plugin.archiver.cache,
      this.plugin.settings.attachmentFolder
    );
  }

  /**
   * @param media archived files worked out *before* the notes went, since
   * afterwards the records they were derived from no longer exist. Already
   * reference counted, so nothing a surviving clipping uses is in here.
   */
  private async deleteClippings(ids: string[], media: string[] = []): Promise<void> {
    let removed = 0;
    for (const id of ids) {
      const file = this.app.vault.getAbstractFileByPath(id);
      if (!(file instanceof TFile)) continue;
      try {
        // Obsidian's trash, so this stays recoverable.
        await this.app.fileManager.trashFile(file);
        removed++;
      } catch (error) {
        new Notice(`Oriko: could not delete ${file.basename} (${String(error)})`);
      }
    }

    // Only after the notes are gone: a failed trashFile leaves a clipping
    // pointing at media, and that media should still be there.
    const files = removed === ids.length ? media : [];
    const swept = await removeMedia(this.app, this.plugin.archiver.cache, files);
    if (swept > 0) await this.plugin.archiver.saveCache();

    this.grid?.clearSelection();
    const notes = removed === 1 ? "1 note" : `${removed} notes`;
    new Notice(
      swept > 0
        ? `Oriko: ${notes} and ${swept} media file${swept === 1 ? "" : "s"} moved to trash`
        : `Oriko: ${notes} moved to trash`
    );
  }

  /**
   * Coalesced to one repaint a frame.
   *
   * The archiver emits once per clipping it finishes, so a pass over a few
   * hundred used to run a few hundred full sorts, filters, tile builds and
   * relayouts, most of them landing in the same frame and all but the last
   * discarded. A switch is exempt: it is a direct answer to a click and has
   * to land now.
   */
  refresh(options: { replace?: boolean } = {}): void {
    if (options.replace) {
      this.cancelRefresh();
      this.paint(options);
      return;
    }
    // Held while a menu, a sheet or the selection bar is up. A repaint
    // re-runs the filter, and on a wall narrowed to "is empty" the clipping
    // being given its first category would vanish under the menu before the
    // second could be given. What was changed is on disk already; the wall
    // catches up when the surface comes down (releaseRefresh).
    if (this.holdingRefresh()) {
      this.refreshHeld = true;
      return;
    }
    if (this.refreshFrame) return;
    this.refreshFrame = window.requestAnimationFrame(() => {
      this.refreshFrame = 0;
      this.paint({});
    });
  }

  private cancelRefresh(): void {
    if (this.refreshFrame) window.cancelAnimationFrame(this.refreshFrame);
    this.refreshFrame = 0;
    this.refreshHeld = false;
  }

  private holdingRefresh(): boolean {
    return (
      (this.menu?.isOpen ?? false) ||
      (this.sheet?.isOpen ?? false) ||
      (this.grid?.selectedIds().length ?? 0) > 0
    );
  }

  /**
   * Runs a held refresh once nothing is holding it. A tick later rather than
   * now: the menu's New value row closes the menu and opens the sheet in the
   * same call, and the wall must not repaint in the gap between.
   */
  private releaseRefresh(): void {
    if (!this.refreshHeld) return;
    queueMicrotask(() => {
      if (!this.refreshHeld || this.holdingRefresh()) return;
      this.refreshHeld = false;
      this.refresh();
    });
  }

  /**
   * Settings the wall can adopt where it stands, pushed as they are saved.
   *
   * Only the ones that need nothing rebuilt: anything changing what a tile is
   * or which records are on screen is a refresh, not this. Autoplay qualifies
   * because the controller was always able to be told, and nothing was ever
   * telling it, so the toggle wrote a value the open wall went on ignoring
   * until the view was reopened.
   */
  /**
   * Takes on a grid list that changed outside this device, which is what a
   * sync delivering another device's configuration looks like from here.
   *
   * Re-activating rather than repainting, because the switcher, the hotkey
   * order and the wall all read the list: activeGrid already falls back to
   * home, so a grid deleted on the other device leaves this one on home
   * rather than staring at a wall that no longer has a name.
   */
  refreshGrids(): void {
    // Deliberately not activate(), which returns early when the name has not
    // changed, and after a sync it usually has not: the grid you are standing
    // in is still called what it was called. What changed is what is in it,
    // or its rules, or which other grids exist beside it, so the wall is
    // repainted outright.
    //
    // activeGrid falls back to home, so a grid deleted on the other device
    // leaves this one on home rather than staring at a wall with no name.
    const space = this.activeGrid();
    this.plugin.settings.activeGrid = space.name;
    this.spaceBar?.setActive(space);
    this.refresh({ replace: true });
  }

  /**
   * Called after every settings save, which is how an open wall hears about
   * one. Everything a wall is drawn with goes through the look, so there is
   * one thing to call and no way to add a setting that silently does not
   * take effect.
   */
  applyLiveSettings(): void {
    this.applyLook();
    // A change of how site cards show rebuilds the tiles, which the look
    // alone does not.
    this.refresh();
  }

  private paint(options: { replace?: boolean }): void {
    if (!this.grid) return;

    const space = this.activeGrid();
    const smart = isSmartGrid(space);

    // A smart grid's rules run over the whole vault rather than over one
    // wall's slice, because home stays everything: a clipping filed in Manga
    // is still eligible for a smart grid, and would be missing from it if the
    // rules only ever saw the grid it happened to be filed in.
    const tiles = buildTiles(
      smart ? this.plugin.index.records() : this.wallRecords(space.name),
      this.plugin.archiver.cache,
      this.unloadable,
      this.looks()
    );
    this.plugin.colors.want(this.colorSources(tiles));

    // Facets are counted from the whole grid, not from what survives the
    // filter: counting the result would make options disappear the moment
    // you used one, leaving no way back. For a smart grid the whole grid is
    // what its rules admitted, so its counts are counts within the rule.
    if (smart) {
      this.facets = space.rules ? smartMembers(tiles, space.rules, this.allDefs(tiles)) : tiles;
      this.folderTiles = [];
    } else {
      // A folder tile stands in for its members, so the wall is the loose
      // tiles plus the folders; inside a folder it is the members alone.
      const parts = partitionWall(tiles, this.plugin.settings.folders, this.folderGridKey());
      const open = this.openFolder
        ? parts.folders.find((f) => f.folder.name === this.openFolder)
        : undefined;
      if (this.openFolder && !open) {
        // Removed on another device, or renamed: the grid whole is the only
        // honest fallback, as home is for a grid that has gone.
        this.openFolder = null;
        this.spaceBar?.setFolder(null);
      }
      this.facets = open ? open.members : parts.loose;
      this.folderTiles = open ? [] : parts.folders;
    }
    this.applyFilter(options);
    this.flyToPending();
  }

  /**
   * Moves to a clipping made from this wall, once it has a tile to move to.
   *
   * Left until after the tiles are set, so the layout it needs is the one
   * just computed. A pending that finds no tile is kept rather than dropped:
   * the cover may still be resolving, and the next repaint is the one that
   * will have it.
   */
  /** The clip in progress now: the newest card whose note is not yet written. */
  private activeBuild(): (typeof this.builds)[number] | undefined {
    const build = this.builds[this.builds.length - 1];
    return build && !build.finishedAt ? build : undefined;
  }

  /**
   * Puts a card on the wall for a clip the moment it starts. A store page
   * gets a store card's shape from the start, so nothing jumps when it lands.
   */
  private beginBuild(source: string): void {
    const id = `${BUILDING_PREFIX}${++this.buildSeq}`;
    const tile = buildingTile(id, {
      label: "Starting…",
      progress: 0,
      shape: steamAppId(source) && this.plugin.settings.steamCards !== "never" ? "steam" : "plain",
      band: this.plugin.settings.steamCards === "always",
    });
    this.builds.push({ id, tile, path: "", finishedAt: 0, blob: "" });
    this.applyFilter({});
    this.grid?.reveal(id, { fit: false, select: false });
  }

  /** Shows what the clip is doing on its card; null means it ended with no note. */
  private progressBuild(state: ProgressState | null): void {
    const build = this.activeBuild();
    if (!build) return;
    if (!state) {
      // Nothing was made, so there is nothing to become: the card goes.
      if (!build.path) {
        this.builds = this.builds.filter((b) => b !== build);
        this.releaseBuild(build);
        this.applyFilter({});
      }
      return;
    }
    const building = build.tile.building;
    if (building) {
      build.tile.building = {
        ...building,
        label: state.label,
        progress: advance(building.progress, state.fraction),
      };
    }
    // The grid holds this very model, so a render repaints the card in place.
    this.grid?.render();
  }

  /** The page's own picture for the clip in progress, shown blurred on its card. */
  private previewBuild(url: string): void {
    const build = this.activeBuild();
    if (!build?.tile.building) {
      if (url.startsWith("blob:")) URL.revokeObjectURL(url);
      return;
    }
    if (url.startsWith("blob:")) build.blob = url;
    build.tile.building = { ...build.tile.building, preview: { path: url, remote: true } };
    this.grid?.render();
  }

  /**
   * Lets go of what a card held. A pasted picture's preview outlives the
   * card by its landing, which shows it for a moment longer, so it is
   * released after that rather than at once.
   */
  private releaseBuild(build: { blob: string }): void {
    if (!build.blob) return;
    const blob = build.blob;
    build.blob = "";
    window.setTimeout(() => URL.revokeObjectURL(blob), 4000);
  }

  /**
   * The wall's tiles with the cards for clips in progress in front of them,
   * newest first. A card whose clipping is now among the tiles hands itself
   * over to it instead; one that finished a while ago and whose clipping is
   * nowhere on this wall (a smart grid it does not match, a filter) goes.
   */
  private withBuilds(tiles: TileModel[]): TileModel[] {
    if (this.builds.length === 0) return tiles;
    const present = new Set(tiles.map((t) => t.id));
    const now = performance.now();
    const waiting: TileModel[] = [];
    this.builds = this.builds.filter((build) => {
      if (build.path && present.has(build.path)) {
        this.grid?.handoff(build.id, build.path);
        this.releaseBuild(build);
        return false;
      }
      if (build.finishedAt && now - build.finishedAt > BUILD_GRACE_MS) {
        this.releaseBuild(build);
        return false;
      }
      waiting.unshift(build.tile);
      return true;
    });
    return [...waiting, ...tiles];
  }

  /**
   * Says where a clipping went when it could not go where you were looking.
   *
   * Nothing is filed into a smart grid, so clipping while one is on screen
   * saves to home. Whether that is worth saying depends on what happens next:
   * a clipping the rules do admit turns up on this very wall and the detour is
   * invisible, which is why it is not mentioned. One they do not simply never
   * appears, and a clip that looks like it did nothing is the thing worth a
   * word.
   */
  private reportCaptureHome(path: string): void {
    const space = this.activeGrid();
    if (!isSmartGrid(space) || !space.rules) return;

    const home = this.plugin.settings.homeGridName;
    const record = this.plugin.index.records().find((entry) => entry.path === path);
    const [tile] = record ? buildTiles([record], this.plugin.archiver.cache) : [];

    // No tile yet means the cover is still resolving, so whether the rules
    // admit it cannot be judged. Where it went still can, and is the half of
    // the message that matters.
    if (!tile) {
      new Notice(`Oriko: saved to ${home}`);
      return;
    }

    if (matchesFilter(tile, space.rules, this.allDefs(this.facets))) return;

    new Notice(
      `Oriko: saved to ${home}. It does not match ${space.name}, so it is not on this wall.`
    );
  }

  private flyToPending(): void {
    const pending = this.pendingReveal;
    if (!pending) return;

    if (performance.now() > pending.until) {
      this.pendingReveal = null;
      return;
    }

    // A filter can hide what was just clipped. Nothing is cleared for it:
    // clipping something is not a request to undo the narrowing you set.
    if (!this.grid?.reveal(pending.path, { fit: false, select: false })) return;
    this.pendingReveal = null;
  }

  /**
   * The cheap half of a repaint: the grid's tiles are already built, so
   * narrowing them is a single pass.
   *
   * Toggling a filter changes nothing about the records, so re-sorting them,
   * re-filtering by grid and rebuilding every tile was three passes and a
   * heap of per-record allocation to answer a question that only concerned
   * which of the existing tiles to show.
   */
  private applyFilter(options: { replace?: boolean }): void {
    const filter = this.activeFilter();
    this.spaceBar?.setFilterCount(activeCount(filter));
    const defs = this.defs();
    // A colour is held by degree, so a wall narrowed by one also leads with
    // the clippings that have the most of it. See rankByColor.
    const filters = [filter, this.activeGrid().rules ?? {}];
    const narrow = (tiles: TileModel[]): TileModel[] =>
      rankByColor(
        isFilterEmpty(filter) ? tiles : tiles.filter((tile) => matchesFilter(tile, filter, defs)),
        filters,
        defs
      );
    const shown = this.withBuilds(narrow(this.facets));
    // A folder stays on a narrowed wall only while something in it matches,
    // and its collage shows the matches. An empty folder shows on a wall that
    // is not narrowed: it was just made, and has to be there to be filled.
    const folders = isFilterEmpty(filter)
      ? this.folderTiles
      : this.folderTiles
          .map((f) => ({ ...f, members: narrow(f.members) }))
          .filter((f) => f.members.length > 0);
    this.grid?.setFolders(folders);
    this.grid?.setTiles(shown, options);
    this.showEmpty(shown.length + folders.length, filter);
    // The same list, so a filter narrows both and neither can drift.
  }

  /** The grid's tiles before filtering, which is what the facets count. */
  private facets: TileModel[] = [];

  private emptyWall: EmptyWallPanel | null = null;

  /**
   * Sorted clips kept on the wall they were sorted from while their pill says
   * where they went. The move is written straight away and would take the
   * tile with it at the next paint, before the pill had shown.
   */
  private departing = new Map<string, { from: string; timer: number }>();

  /** A grid's records, with any clip sorted off it whose pill is still showing, in their places. */
  private wallRecords(grid: string): ClippingRecord[] {
    const records = this.plugin.index.records();
    const home = this.plugin.settings.homeGridName;
    const registered = this.registered();
    if (this.departing.size === 0 || this.openFolder) return filterByGrid(records, grid, home, registered);
    return records.filter(
      (record) =>
        effectiveGrid(record, home, registered) === grid || this.departing.get(record.path)?.from === grid
    );
  }

  /** Holds a clip Sort is filing on the wall while its pill shows; any other step lets it go. */
  private noteDeparture(path: string, status: ClipStatus): void {
    if (status.step === "filed") {
      if (this.departing.has(path)) return;
      const timer = window.setTimeout(() => this.departed(path), DEPART_LIMIT_MS);
      this.departing.set(path, { from: this.activeGrid().name, timer });
      return;
    }
    // The move failed, or the clip is on to something else: it is not leaving.
    if (this.departing.has(path)) this.departed(path);
  }

  private departed(path: string): void {
    const leaving = this.departing.get(path);
    if (!leaving) return;
    window.clearTimeout(leaving.timer);
    this.departing.delete(path);
    this.refresh();
  }

  /** The empty state for what is on the wall now, or none when anything is. */
  private showEmpty(shown: number, filter: FilterState): void {
    const space = this.activeGrid();
    const folder = this.openFolder
      ? this.plugin.settings.folders.find((f) => f.name === this.openFolder && f.grid === this.folderGridKey())
      : undefined;
    this.emptyWall?.show(
      emptyWall({
        shown,
        held: this.facets.length + this.folderTiles.length,
        total: this.plugin.index.records().length,
        scanned: this.plugin.index.ready,
        filtered: !isFilterEmpty(filter),
        grid: { name: space.name, icon: space.icon, smart: isSmartGrid(space), rules: space.rules },
        home: this.plugin.settings.homeGridName,
        folder: folder ? { name: folder.name, icon: folder.icon } : null,
        defs: this.defs(),
        mobile: Platform.isMobile,
      })
    );
  }

  private emptyAction(action: EmptyAction): void {
    if (action === "clip") void this.plugin.clipFromClipboard();
    else if (action === "edit-rules") this.editActiveGrid();
    else if (action === "clear-filters") this.setFilter(emptyFilter());
    else this.leaveFolder();
  }

  /**
   * The facets on offer, rebuilt from settings on each read. The list is four
   * or five items long, so caching it would cost more in staleness than it
   * saves; typedFacets samples the wall rather than reading all of it, so the
   * cost does not grow with the vault.
   *
   * Date.now() is read here rather than held, so a wall left open overnight
   * buckets against today when you next touch the filter.
   */
  private defs(): FacetDef[] {
    return typedFacets(
      facetDefs(this.look().filterProperties, this.paletteOf),
      this.facets,
      Date.now()
    );
  }

  /** A tile's palette as this device has read it, for the Color facet. */
  private paletteOf = (tile: TileModel) => {
    const path = colorSource(tile);
    return path ? this.plugin.colors.get(path) : undefined;
  };

  /** The pictures whose colours the Color facet needs, for the colour reader to fetch. */
  private colorSources(tiles: TileModel[]): string[] {
    const paths: string[] = [];
    for (const tile of tiles) {
      const path = colorSource(tile);
      if (path) paths.push(path);
    }
    return paths;
  }

  /** Whether a colour is chosen in the filter or the smart grid's rules, which new palettes can re-rank. */
  private colorChosen(): boolean {
    return (this.filter.color?.length ?? 0) > 0 || (this.activeGrid().rules?.color?.length ?? 0) > 0;
  }

  /** How many tiles on this wall a colour finds, for a hex code no tally holds. */
  private countColor(value: string, defs: FacetDef[]): number {
    return this.facets.filter((tile) => matchesFilter(tile, { color: [value] }, defs)).length;
  }

  /**
   * Defs for evaluating a smart grid's rules, typed against every tile rather
   * than against the grid's own.
   *
   * defs() samples this.facets, and for a smart grid this.facets is what the
   * rules produced, so using it here would ask the rules to be evaluated
   * against a typing that only exists once they have been. Circular, and it
   * fails quietly rather than loudly: a date property types as text, its
   * buckets stop matching, and the grid is subtly wrong instead of broken.
   */
  private allDefs(tiles: TileModel[]): FacetDef[] {
    return typedFacets(
      facetDefs(this.plugin.settings.filterProperties, this.paletteOf),
      tiles,
      Date.now()
    );
  }

  /** The session state the wall painted with, for the diagnostics command. */
  diagnosticState(): { grid: string; unloadable: Array<[string, string]>; filtered: boolean } {
    return {
      grid: this.activeGrid().name,
      unloadable: [...this.unloadable.entries()],
      filtered: !isFilterEmpty(this.activeFilter()),
    };
  }

  /** Pruned on the way out, so a property switched off in settings stops
      counting towards the badge instead of claiming a narrowing that
      matchesFilter is no longer applying. */
  private activeFilter(): FilterState {
    const pruned = pruneFilter(this.filter, this.defs());
    if (pruned !== this.filter) this.filter = pruned;
    return pruned;
  }

  private setFilter(next: FilterState): void {
    this.filter = next;
    // Straight to the narrowing pass; the tiles behind it have not changed.
    this.applyFilter({ replace: true });
    // Placed at the top, as a grid switch is. Left to relayout, the camera
    // kept the tile nearest the centre of the wall you were looking at and
    // followed it to wherever the new set put it, which after clearing a
    // filter meant somewhere far down the full wall. A narrowed or widened
    // wall is a different set of things, and it starts from the top.
    this.grid?.resetView(false);
  }

  private openFilter(x: number, y: number): void {
    const build = (): MenuItem[] => {
      const defs = this.defs();
      const available = facetsOf(this.facets, defs);
      const filter = this.activeFilter();

      const items: MenuItem[] = defs.map((def) => {
        const values = available[def.id] ?? [];
        const chosen = filter[def.id] ?? [];

        const color = def.source === "color";
        const row = (value: string, count: number): MenuItem => ({
          // No left icon at all, so the panel drops the gutter. A chosen value
          // marks itself where its count was: the count of a value you have
          // already picked is not what you are looking at the row for.
          icon: "",
          // A colour is easier recognised than read.
          swatch: color ? colorDot(value) : undefined,
          // A date facet's values are groups and comparisons rather than words
          // a clipping carries, so they are read back as words here. Any other
          // facet's value is already the word.
          label: valueLabel(def, value),
          // Absence is set apart from the values it is the absence of.
          divider: isEmptyValue(def, value),
          detail: String(count),
          detailIcon: chosen.includes(value) ? "check" : undefined,
          keepOpen: true,
          onSelect: () => this.setFilter(toggleFacet(this.activeFilter(), def.id, value)),
        });

        const submenu = values.map((entry) => row(entry.value, entry.count));

        if (color) {
          // Families first, then the shades inside them, under a caption so
          // the long list reads as two short ones.
          const firstShade = submenu.findIndex((item) => !isBroadColor(item.label));
          if (firstShade > 0) submenu[firstShade] = { ...submenu[firstShade], heading: "Shades" };

          // A hex code is not a value any tally reports, so a chosen one would
          // have no row to switch it off with.
          for (const value of chosen) {
            if (!isHexColor(value) || values.some((entry) => entry.value === value)) continue;
            submenu.push(row(value, this.countColor(value, defs)));
          }

          // First rather than last, where the date facet keeps Custom: a wall
          // can carry thirty-odd colours, and the end of that list is below
          // the fold.
          if (submenu.length > 0) submenu[0] = { ...submenu[0], divider: true };
          submenu.unshift({
            icon: "search",
            label: "Search colors…",
            alwaysShow: true,
            onSelect: () => this.palette?.openStage(`filter:${def.id}`),
          });
        }

        if (def.shape === "date") {
          // A comparison is not a value any clipping reports, so it never
          // shows up in the tally and would have no row to switch it off with.
          for (const value of chosen) {
            if (!isDateToken(value) || values.some((entry) => entry.value === value)) continue;
            const hit = this.facets.filter((tile) =>
              matchesFilter(tile, { [def.id]: [value] }, defs)
            ).length;
            submenu.push(row(value, hit));
          }

          submenu.push({
            icon: "",
            label: "Custom…",
            alwaysShow: true,
            divider: true,
            onSelect: () => this.promptDateFilter(def),
          });
        }

        return {
          icon: def.icon,
          label: def.label,
          // Nothing to offer is still worth showing: an absent row reads as a
          // missing feature, a disabled one reads as an empty shelf.
          disabled: submenu.length === 0,
          detail: values.length === 0 ? "none" : chosen.length > 0 ? `${chosen.length}` : undefined,
          submenu,
        };
      });

      const active = activeCount(filter);
      items.push({
        icon: "circle-slash",
        label: "Clear filters",
        divider: true,
        disabled: active === 0,
        detail: active > 0 ? `${active} active` : undefined,
        keepOpen: true,
        onSelect: () => this.setFilter(emptyFilter()),
      });

      return items;
    };

    this.menu?.open(build(), x, y, build);
  }

  /**
   * A thumbnail for any clipping in the vault, tile or no tile.
   *
   * The palette searches every grid, so most results have no tile on this
   * wall to borrow from. Building one for the record is cheap: picking a
   * cover is a handful of map lookups, and it means the list shows the same
   * picture the wall would.
   */
  private previewUrl(path: string): string {
    const record = this.plugin.index.get(path);
    if (!record) return "";
    const [tile] = buildTiles([record], this.plugin.archiver.cache, undefined, this.looks());
    const preview = tile ? previewOf(tile) : null;
    return preview ? resourceUrl(this.app.vault, preview.path, preview.remote) : "";
  }

  /** A clip's playable media for the panel beside the palette, found the way its tile finds it. */
  private clipMedia(path: string): ClipMedia | null {
    const record = this.plugin.index.get(path);
    if (!record) return null;
    const [tile] = buildTiles([record], this.plugin.archiver.cache, undefined, this.looks());
    if (!tile) return null;
    const src = resourceUrl(this.app.vault, tile.filePath, tile.remote);
    if (!src) return null;
    const poster = tile.posterPath
      ? resourceUrl(this.app.vault, tile.posterPath, /^https?:\/\//i.test(tile.posterPath))
      : "";
    return { kind: tile.kind, src, poster };
  }

  // ---- Palette -----------------------------------------------------------

  /**
   * The wall as the palette sees it, rebuilt on every keystroke so its rows
   * describe the selection, filter and grids as they stand rather than as
   * they were when it opened.
   */
  private paletteContext(): PaletteContext {
    const selection = this.grid?.selectedIds() ?? [];
    // Once, not twice: typing the facets walks a sample of the wall.
    const defs = this.defs();

    return {
      selection,
      grids: this.allGrids(),
      activeGrid: this.activeGrid().name,
      homeGrid: this.plugin.settings.homeGridName,
      folders: this.foldersHere(),
      canFile: this.canFile(),
      undoLabel: this.history.undoLabel,
      redoLabel: this.history.redoLabel,
      facetDefs: defs,
      facets: facetsOf(this.facets, defs),
      filter: this.activeFilter(),
      countColor: (value) => this.countColor(value, defs),
      hasSystem: this.onDisk(),
      canExport: this.onDisk() || canShareFiles(navigator),
      describe: this.describeContext(),
      describeBlocked: this.plugin.describeBlocked(),
      revisit: this.revisitContext(defs),
      // Every row runs the method its context-menu equivalent runs. The two
      // surfaces list different things; neither reimplements the work.
      actions: {
        openNote: (id) => this.openNote(id),
        exportSelection: (ids) => void this.exportToDownloads(ids),
        reveal: (id) => this.revealFirstFile(id),
        move: (ids, grid) => void this.moveTo(ids, grid),
        remove: (ids) => this.confirmDelete(ids),
        switchGrid: (name) => this.activate(name),
        newGrid: () => this.promptNewGrid(),
        moveToFolder: (ids, folder) => void this.moveToFolder(ids, folder),
        newFolder: (seed) => this.promptNewFolder(seed),
        openFolder: (name) => this.enterFolder(name),
        undo: () => void this.undo(),
        redo: () => void this.redo(),
        editGrid: () => this.editActiveGrid(),
        deleteGrid: () => this.deleteActiveGrid(),
        manageGrids: () => this.manageGrids(),
        toggleFacet: (id, value) =>
          this.setFilter(toggleFacet(this.activeFilter(), id, value)),
        clearFilters: () => this.setFilter(emptyFilter()),
        clip: () => void this.plugin.clipFromClipboard(),
        archiveAll: () => this.plugin.archiveAllMedia(),
        selectAll: () => this.grid?.selectAll(),
        resetZoom: () => this.grid?.resetView(),
        describeUncategorized: (depth) =>
          void this.plugin.describer.describe(
            needsDescribing(this.plugin.index.records()).map((record) => record.path),
            this.describeWriter(),
            { depth }
          ),
        describeSelected: (ids, depth) =>
          void this.plugin.describer.describe(ids, this.describeWriter(), { depth, selected: true }),
        sortClips: (ids) => void this.plugin.describer.sort(ids, this.describeWriter()),
        toggleGridSuggestion: (path) => this.plugin.describer.toggleGrid(path),
        pickGrid: (path, name) => this.plugin.describer.pickGrid(path, name),
        stopDescribing: () => this.plugin.describer.stop(),
        retryDescribeFailed: () => void this.plugin.describer.retryFailed(this.describeWriter()),
        toggleSuggestion: (path, term) => this.plugin.describer.toggle(path, term),
        stepReview: (delta) => this.plugin.describer.step(delta),
        reviewShown: () => this.plugin.describer.shown(),
        discardClip: () => void this.plugin.describer.discardClip(this.describeWriter()),
        discardAll: () => void this.plugin.describer.discardAll(this.describeWriter()),
        showHint: (text) => new Notice(`Oriko: ${text}`),
        applySuggestions: () => void this.plugin.describer.apply(this.describeWriter()),
        startRevisit: () => this.plugin.revisit.start(this.revisitPaths(defs)),
        decideRevisit: (mark) => this.plugin.revisit.decide(mark),
        stepRevisit: (delta) => this.plugin.revisit.step(delta),
        revisitShown: () => this.plugin.revisit.shown(),
        finishRevisit: () => void this.finishRevisit(),
      },
    };
  }

  /** What Revisit can offer on this wall, or null off desktop, where the clip has no room beside the palette. */
  private revisitContext(defs: FacetDef[]): RevisitContext | null {
    if (!Platform.isDesktopApp) return null;
    const session = this.plugin.revisit.view();
    return {
      // Only counted when it is shown: a pass under way says where it is instead.
      available: session ? 0 : this.revisitPaths(defs).length,
      session,
      forget: this.plugin.settings.revisitForget,
    };
  }

  /**
   * The clips a Revisit draws from: what this wall shows, folder members
   * included, narrowed by the filter, less anything already archived. So a
   * wall filtered to one label revisits that label.
   */
  private revisitPaths(defs: FacetDef[]): string[] {
    const filter = this.activeFilter();
    const tiles = [...this.facets, ...this.folderTiles.flatMap((folder) => folder.members)];
    const shown = isFilterEmpty(filter) ? tiles : tiles.filter((tile) => matchesFilter(tile, filter, defs));
    return shown.map((tile) => tile.id).filter((path) => this.plugin.index.get(path)?.status !== "archived");
  }

  /**
   * Ends a Revisit and does what Forget said: the forgotten clips go to the
   * trash behind the usual confirmation, or are marked archived. Cancelling
   * the confirmation leaves the pass where it was, marks and all.
   */
  private async finishRevisit(): Promise<void> {
    const revisit = this.plugin.revisit;
    const exists = (path: string): boolean => this.plugin.index.get(path) !== undefined;
    const forgotten = revisit.forgotten().filter(exists);
    if (forgotten.length === 0) {
      const seen = await revisit.end(exists);
      new Notice(`Oriko: revisited ${seen === 1 ? "1 clip" : `${seen} clips`} and kept them all`);
      return;
    }
    if (this.plugin.settings.revisitForget === "archive") {
      let archived = 0;
      for (const path of forgotten) if (await this.setProperties(path, { status: "archived" })) archived++;
      await revisit.end(exists);
      new Notice(`Oriko: ${archived === 1 ? "1 clip" : `${archived} clips`} archived`);
      return;
    }
    this.confirmDelete(forgotten, () => void revisit.end(exists));
  }

  /**
   * Lands on a clipping the palette found, wherever it lives: switch grid
   * first if it is on another wall, then centre and select the tile.
   *
   * A filter can hide the very thing that was just searched for. Dropping it
   * is the right answer there, because asking for a clipping by name is a
   * more specific instruction than the narrowing that was left on earlier.
   * With no tile at all (nothing renderable in the note) the note itself is
   * the only place left to go.
   */
  private revealClipping(path: string): void {
    const record = this.plugin.index.get(path);
    if (!record) return;

    const grid = effectiveGrid(record, this.plugin.settings.homeGridName, this.registered());
    this.activate(grid);
    if (this.grid?.reveal(path)) return;

    if (!isFilterEmpty(this.activeFilter())) {
      this.setFilter(emptyFilter());
      if (this.grid?.reveal(path)) {
        new Notice("Oriko: filter cleared to show that clipping");
        return;
      }
    }

    new Notice("Oriko: nothing to show on the wall, opening the note");
    this.openNote(path);
  }

  // ---- Grids -------------------------------------------------------------

  private homeGrid(): GridSpace {
    return {
      name: this.plugin.settings.homeGridName,
      icon: this.plugin.settings.homeGridIcon,
    };
  }

  private registered(): Set<string> {
    return new Set(this.plugin.settings.grids.map((grid) => grid.name));
  }

  private allGrids(): GridSpace[] {
    return orderedGrids(this.homeGrid(), this.plugin.settings.grids);
  }

  /** Falls back to home, so a stale saved name cannot leave the wall empty. */
  private activeGrid(): GridSpace {
    const name = this.plugin.settings.activeGrid;
    return this.allGrids().find((grid) => grid.name === name) ?? this.homeGrid();
  }

  private activate(name: string): void {
    if (this.plugin.settings.activeGrid === name) return;
    this.plugin.settings.activeGrid = name;

    // Selection, filter and camera all describe tiles that are about to be
    // replaced, so none of them carries over.
    this.grid?.clearSelection();
    this.filter = emptyFilter();
    this.openFolder = null;
    this.spaceBar?.setFolder(null);
    // Before the repaint, so the arriving wall is laid out to the grid's own
    // density rather than to the last one's and reflowed a frame later.
    this.applyLook();
    // replace, not add: departing tiles go straight back to the pool so the
    // arrivals can recycle them, and the camera is placed rather than tweened.
    // The arrivals still pop.
    this.refresh({ replace: true });
    this.grid?.resetView(false);
    this.spaceBar?.setActive(this.activeGrid());

    // Persisting which grid you are in is a disk write. Awaiting it before
    // repainting put a file system round trip in front of every switch, which
    // is most of what the first switch felt like.
    void this.plugin.saveSettings();
  }

  /**
   * The only place the plugin writes to a note it did not create, and it
   * writes exactly one key. processFrontMatter rewrites the frontmatter block
   * alone, so the clipped body is never touched.
   */
  /**
   * Writes one property of one clipping.
   *
   * Guarded by isEditable rather than trusted: the caller is UI, and the keys
   * the Web Clipper owns are a contract this plugin does not get to break.
   * Refusing here means a future caller cannot widen the licence by accident.
   *
   * `updated` is bumped alongside, because the vault's clipping rules list it among
   * the properties parsing maintains and every other tool there keeps it
   * current.
   */
  /**
   * One property across a selection, from what they held to what they hold
   * now, recorded so ⌘Z puts the old values back. Recorded before the writes
   * and the writes are not waited on, as the menus that call this expect.
   */
  private writeProperty(
    paths: string[],
    key: string,
    before: string[][],
    next: string[][],
    record = true
  ): void {
    paths.forEach((path, index) => {
      this.edited.set(this.editKey(path, key), next[index]);
      void this.setProperty(path, key, next[index]);
    });
    if (!record) return;
    const was = before.map((values) => [...values]);
    const now = next.map((values) => [...values]);
    this.history.push({
      label: `Edit ${key}`,
      undo: async () => this.writeProperty(paths, key, now, was, false),
      redo: async () => this.writeProperty(paths, key, was, now, false),
    });
  }

  private async setProperty(path: string, key: string, values: string[]): Promise<void> {
    await this.setProperties(path, { [key]: values }, true);
  }

  /**
   * The one writer: several properties of one clipping in one
   * processFrontMatter call. Every key passes isEditable, here and not in the
   * callers, so a future caller cannot widen the licence by accident.
   *
   * A string writes a scalar, a list writes a list, and "" or [] removes the
   * key, so the note reads the way one that never had it reads.
   * `collapseSingles` keeps the property menu's behaviour: a one-value list on
   * a key that is not already a list is written as a scalar.
   *
   * The wall is not rebuilt from here. The vault's own modify event reaches
   * the index and the wall by the path every other edit uses, and forcing it
   * rebuilt the whole grid on every tick. Redrawing the one tile's pills is
   * not that: no filter re-runs and nothing moves.
   *
   * Resolves true when the note was written.
   */
  async setProperties(path: string, entries: FrontmatterWrite, collapseSingles = false): Promise<boolean> {
    const keys = Object.keys(entries);
    const refused = keys.find((key) => !isEditable(key));
    if (refused) {
      new Notice(`Oriko: ${refused} belongs to the clipper and is not editable`);
      return false;
    }

    const file = this.app.vault.getAbstractFileByPath(normalizePath(path));
    if (!(file instanceof TFile)) return false;

    try {
      await this.app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
        for (const key of keys) {
          const value = entries[key];
          if (typeof value === "string") {
            if (value === "") delete fm[key];
            else fm[key] = value;
          } else if (value.length === 0) delete fm[key];
          else if (collapseSingles && value.length === 1 && !Array.isArray(fm[key])) fm[key] = value[0];
          else fm[key] = value;
        }
        fm.updated = todayISO();
      });
      // The tile's pills say what the note says, so they are redrawn the
      // moment the note says something else. Here, after the write, so a
      // refused key or a write that threw never paints a value the note does
      // not have. The tile id is the note's path.
      for (const key of keys) {
        const value = entries[key];
        this.grid?.setRecordProperty(path, key, typeof value === "string" ? (value ? [value] : []) : value);
      }
      return true;
    } catch (error) {
      new Notice(`Oriko: could not update ${keys.join(", ")} (${String(error)})`);
      // The menu is showing a value the note does not have. Drop it so the
      // next rebuild tells the truth.
      for (const key of keys) this.edited.delete(this.editKey(path, key));
      return false;
    }
  }

  /**
   * Describe's way in to the one writer and this view's undo history. Sort
   * moves clips through assign, the writer every other move uses, and makes
   * grids through the manager's own create and remove.
   */
  private describeWriter(): DescribeWriter {
    const settings = this.plugin.settings;
    return {
      write: (path, values) => this.setProperties(path, values),
      move: async (path, place) =>
        (await this.assign([path], place.grid.trim() || settings.homeGridName, place.folder.trim())) === 1,
      createGrid: async (name, icon) => {
        const existing = settings.grids.find((grid) => grid.name.toLowerCase() === name.trim().toLowerCase());
        if (existing) return { name: existing.name, created: false };
        if (validateGridName(name, settings.grids.map((grid) => grid.name), settings.homeGridName)) return null;
        // No entry of its own: the review's apply is one undo step, grid and moves together.
        await this.createGridDef({ name: name.trim(), icon }, false);
        return { name: name.trim(), created: true };
      },
      // Unconditional, as deleting a grid always is: a clip still carrying its
      // name falls back to home, and recreating the grid brings it back.
      removeGrid: async (name) => {
        const index = settings.grids.findIndex((grid) => grid.name === name);
        if (index >= 0) await this.removeGridDef(index, false);
      },
      record: (entry) => this.history.push(entry),
    };
  }

  /**
   * The rows for editing one property of one clipping.
   *
   * Values come from the wall rather than from a fixed vocabulary, so the
   * menu offers what the vault already uses and spelling stays consistent
   * without anything having to enforce it.
   */
  private editKey(path: string, key: string): string {
    return `${path}\u0000${key}`;
  }

  /** What the menu should show as set: this session's edit if there is one,
      otherwise what the note actually says. */
  private heldValues(path: string, key: string): string[] {
    return (
      this.edited.get(this.editKey(path, key)) ??
      this.plugin.index.get(path)?.properties[key] ??
      []
    );
  }

  private vocabularyFor(key: string, holdings: string[][]): PropertyVocabulary {
    const cached = this.vocabularies.get(key);
    if (cached) return cached;
    const wall = propertyVocabulary(this.facets, key);
    // Held-first, decided here and then frozen with the rest of the order.
    // Re-deciding it per rebuild would send a row to the top of the list the
    // instant you ticked it, which is the reordering under the pointer this
    // cache exists to prevent.
    const fresh = { ...wall, values: heldFirst(wall.values, holdings) };
    this.vocabularies.set(key, fresh);
    return fresh;
  }

  private propertyMenu(paths: string[], key: string): MenuItem[] {
    const holdings = paths.map((path) => this.heldValues(path, key));
    // Folded in on every build rather than into the cache, so a value created
    // one row up has a row of its own on the rebuild that follows. The cache
    // holds the wall's vocabulary, which cannot know about it yet: the note is
    // still being written, and the refresh that would rescan it is held down
    // while this menu is up.
    const { values, single } = withHeldValues(this.vocabularyFor(key, holdings), holdings);

    // Recorded before the writes, and the writes are not waited on. The menu
    // rebuilds from the record on the same tick as the click; the notes
    // catch up on their own, one processFrontMatter each.
    const write = (next: string[][]): void => this.writeProperty(paths, key, holdings, next);

    const rows: MenuItem[] = values.map((entry) => {
      const holding = holdingAcross(holdings, entry.value);
      return {
        icon: "",
        label: entry.value,
        detail: String(entry.count),
        // A dash for "some of these": not a tick, since it is not set
        // everywhere, and not blank, since it is not absent either.
        detailIcon: holding === "all" ? "check" : holding === "some" ? "minus" : undefined,
        keepOpen: true,
        onSelect: () => write(toggleAcross(holdings, entry.value, single)),
      };
    });

    // Never offered against a value that is already on the list: that row is
    // sitting one line up, and creating it again would create nothing. Matches
    // how the sheet's own Create row decides.
    const known = (typed: string): boolean =>
      values.some((entry) => entry.value === typed);

    rows.push({
      // No icon, or this one row would reserve the gutter for the whole
      // panel: the panel drops it only when nothing in it has one. The rule
      // above already separates this row from the values.
      icon: "",
      label: "New value…",
      // Names what was typed, so a search that found nothing reads as an offer
      // to make it rather than as a dead end beside the word "No matches".
      labelFor: (typed) => {
        const wanted = typed.trim();
        return wanted && !known(wanted) ? `Create “${wanted}”` : "New value…";
      },
      // Survives typing, so a search that finds nothing still offers to add
      // what was typed rather than leaving a dead end.
      alwaysShow: true,
      // Stays up like the value rows, so the tick it just set can be seen. The
      // branch that hands off to the sheet closes the menu itself.
      keepOpen: true,
      clearsQuery: true,
      divider: rows.length > 0,
      onSelect: (typed) => {
        const wanted = typed.trim();
        // Nothing typed, or typed something that already exists: there is no
        // value to create here, so the fuller prompt takes over.
        if (!wanted || known(wanted)) {
          this.menu?.close();
          this.promptPropertyValue(paths, key, single, holdings);
          return;
        }

        // A new value is held by nothing yet, so this is always an add.
        write(toggleAcross(holdings, wanted, single));
      },
    });

    return rows;
  }

  /** Picks an operator, then a date, and adds the comparison as a value. */
  private promptDateFilter(def: FacetDef): void {
    const sheet = this.sheet;
    if (!sheet) return;

    const askDate = (op: "before" | "since", label: string): void => {
      sheet.push({
        title: label,
        placeholder: "yyyy-mm-dd",
        value: todayISO(),
        filters: false,
        hints: [
          ["\u21b5", "apply"],
          ["esc", "back"],
        ],
        rows: () => [],
        onSubmit: (typed) => {
          if (!/^\d{4}-\d{2}-\d{2}$/.test(typed)) {
            new Notice("Oriko: a date reads yyyy-mm-dd");
            return;
          }
          sheet.close();
          this.setFilter(toggleFacet(this.activeFilter(), def.id, `${op}:${typed}`));
        },
      });
    };

    sheet.open({
      title: def.label,
      placeholder: "Search…",
      filters: true,
      hints: [
        ["\u2191\u2193", "navigate"],
        ["\u21b5", "select"],
        ["esc", "close"],
      ],
      rows: () => [
        {
          label: "Before",
          icon: "chevron-left",
          onChoose: () => askDate("before", "Before"),
        },
        {
          label: "On or after",
          icon: "chevron-right",
          onChoose: () => askDate("since", "On or after"),
        },
      ],
    });
  }

  private promptPropertyValue(
    paths: string[],
    key: string,
    single: boolean,
    holdings: string[][]
  ): void {
    const options = heldFirst(propertyVocabulary(this.facets, key).values, holdings);

    const apply = (value: string): void => {
      this.sheet?.close();
      // Chosen from a list of what to add, so it is an add for every clipping
      // in the selection, including any that already hold it.
      const next = holdings.map((held) => (single ? [value] : withValue(held, value)));
      this.writeProperty(paths, key, holdings, next);
    };

    const mark = (value: string): string | undefined => {
      const holding = holdingAcross(holdings, value);
      return holding === "all" ? "check" : holding === "some" ? "minus" : undefined;
    };

    this.sheet?.open({
      title: facetLabel(key),
      placeholder: `Add to ${facetLabel(key).toLowerCase()}…`,
      filters: true,
      hints: [
        ["↑↓", "navigate"],
        ["↵", "select"],
        ["esc", "close"],
      ],
      rows: (query) => {
        const rows: SheetRow[] = options.map((entry) => ({
          label: entry.value,
          detail: String(entry.count),
          detailIcon: mark(entry.value),
          onChoose: () => apply(entry.value),
        }));

        // Offered only when it is not already there, so the list never shows
        // Create beside the very value it would duplicate.
        const typed = query.trim();
        if (typed && !options.some((entry) => entry.value === typed)) {
          rows.push({
            label: `Create “${typed}”`,
            icon: "plus",
            alwaysShow: true,
            onChoose: () => apply(typed),
          });
        }
        return rows;
      },
    });
  }

  /**
   * Files clippings onto a grid, and into a folder on it when one is named.
   *
   * The two keys are written in one call so they can never disagree after a
   * move: a folder belongs to one grid, and moving to a grid without naming
   * a folder takes the clipping out of whichever folder it was in.
   */
  private async assign(paths: string[], target: string, folder = ""): Promise<number> {
    const home = this.plugin.settings.homeGridName;
    let written = 0;

    for (const path of paths) {
      const file = this.app.vault.getAbstractFileByPath(normalizePath(path));
      if (!(file instanceof TFile)) continue;
      try {
        await this.app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
          // Home is the absence of the key, so moving something back removes
          // it rather than writing the home name in. Loose is the absence of
          // the folder key, on the same terms.
          if (target === home) delete fm.grid;
          else fm.grid = target;
          if (folder) fm.folder = folder;
          else delete fm.folder;
        });
        written++;
      } catch (error) {
        new Notice(`Oriko: could not move ${path} (${String(error)})`);
      }
    }
    return written;
  }

  private openSwitcher(x: number, y: number): void {
    const active = this.activeGrid().name;
    const { manual, smart } = groupedGrids(this.allGrids());

    // The hint reads the stored position, never the place in this list: the
    // two kinds are grouped here and the hotkeys are not, so a grid shown
    // second may genuinely be \u23184.
    const row = (placed: PlacedGrid, heading?: string): MenuItem => ({
      icon: placed.grid.icon,
      label: placed.grid.name,
      detail: placed.position < 9 ? `\u2318${placed.position + 1}` : undefined,
      heading,
      // Shown but inert: the set reads whole, and selecting it would do nothing.
      disabled: placed.grid.name === active,
      onSelect: () => this.activate(placed.grid.name),
    });

    // Named groups rather than a rule between them. The two kinds behave
    // differently enough that a drop lands somewhere else, and a heading says
    // which is which where a rule only says that something changed. Headings
    // only once there is a second group to tell the first apart from: a vault
    // with no smart grids has one list, and captioning it says nothing.
    const captioned = smart.length > 0;
    const items: MenuItem[] = [
      ...manual.map((placed, index) =>
        row(placed, captioned && index === 0 ? "Grids" : undefined)
      ),
      ...smart.map((placed, index) => row(placed, index === 0 ? "Smart views" : undefined)),
    ];
    this.menu?.open(items, x, y);
  }

  /**
   * Asks which grid a shared clip goes to, then files it there.
   *
   * Home and the manual grids only: a smart grid cannot be filed into
   * (fileableGrid), so offering it would be a row that lands somewhere else.
   * Dismissing the menu files to home rather than dropping the share: the
   * link was sent here to be kept, and a tap away is not a change of mind
   * about that.
   */
  pickGridAndClip(url: string): void {
    const home = this.plugin.settings.homeGridName;
    const { manual } = groupedGrids(this.allGrids());
    const items: MenuItem[] = manual.map((placed, index) => ({
      icon: placed.grid.icon,
      label: placed.grid.name,
      heading: index === 0 ? "Clip to" : undefined,
      onSelect: () => {
        const target = placed.grid.name === home ? "" : placed.grid.name;
        void this.plugin.capture.capture(url, target);
      },
    }));
    const anchor = this.spaceBar?.switcherAnchor() ?? { x: 0, y: 0 };
    this.menu?.open(items, anchor.x, anchor.y, undefined, false, () => {
      new Notice(`Oriko: saved to ${home}`);
      void this.plugin.capture.capture(url, "");
    });
  }

  /** Where the active grid sits in settings.grids, or -1 for home. */
  private activeGridIndex(): number {
    const active = this.activeGrid().name;
    return this.plugin.settings.grids.findIndex((grid) => grid.name === active);
  }

  private editActiveGrid(): void {
    if (!this.sheet) return;
    const index = this.activeGridIndex();
    // Not closed first: openGridEditor opens the sheet itself when none is up,
    // and Sheet.open closes whatever was. Closing here left the editor pushing
    // onto a sheet that no longer existed, which push declines to do.
    openGridEditor(
      this.sheet,
      this.gridsController(),
      this.activeGrid(),
      index === -1 ? undefined : index,
      () => this.refresh()
    );
  }

  private deleteActiveGrid(): void {
    if (!this.sheet) return;
    const index = this.activeGridIndex();
    // Home is where an unknown grid falls back to, so it always has to exist.
    if (index === -1) return;
    // Straight to the question about this grid. It used to open the manager
    // and stop there, leaving you on a list of every grid with nothing chosen,
    // which is not what a row saying Delete grid promises.
    openDeleteGrid(this.sheet, this.gridsController(), this.activeGrid(), index, () =>
      this.refresh()
    );
  }

  private manageGrids(): void {
    if (!this.sheet) return;
    openGridsManager(this.sheet, this.gridsController(), () => this.refresh());
  }

  /**
   * Settings for the pane and the grid on screen, with the whole set one step
   * further in. Rebuilt on each tick because the tile size rows are keepOpen,
   * and the check has to move as you step through them.
   */
  private openSettings(x: number, y: number): void {
    this.menu?.open(this.settingsItems(), x, y, () => this.settingsItems());
  }

  private settingsItems(): MenuItem[] {
    const active = this.activeGrid();
    const isHome = this.activeGridIndex() === -1;
    const look = this.look();
    const perGrid = this.plugin.settings.gridLookScope === "grid";
    const own = perGrid ? this.lookOf(active) : undefined;
    const sizedHere = perGrid && this.plugin.settings.gridTileSizes[this.gridKey()] !== undefined;

    return [
      {
        icon: "layout-dashboard",
        label: "Tile size",
        // The grid's name captions the group, once, rather than every row
        // repeating whose settings these are.
        heading: perGrid ? active.name : undefined,
        detail: this.mark(stageLabel(look.tileSize), sizedHere),
        submenu: this.tileSizeItems(),
      },
      ...(perGrid ? this.gridLookItems(look, own) : []),
      {
        icon: "pencil",
        label: "Edit grid",
        divider: true,
        detail: active.name,
        onSelect: () => this.editActiveGrid(),
      },
      {
        icon: "trash-2",
        label: "Delete grid",
        // Shown rather than hidden, so the row does not appear and vanish
        // depending on where you are.
        detail: isHome ? "Home grid" : undefined,
        disabled: isHome,
        destructive: !isHome,
        onSelect: () => this.deleteActiveGrid(),
      },
      {
        icon: "layers",
        label: "Manage grids",
        divider: true,
        detail: `${this.allGrids().length} grids`,
        onSelect: () => this.manageGrids(),
      },
    ];
  }

  /**
   * Two steppers, then the stages by name with the current one ticked. The
   * steppers are for a pane you are squeezing down a stage at a time while
   * watching it; the names are for going straight to the one you want. Every
   * row keeps the menu open, since one press is rarely the last.
   */
  /**
   * The rest of the look, shown only while each grid keeps its own.
   *
   * On All grids these stay in the settings tab: there is one answer there
   * and putting it on every wall's menu as well would be two doors onto one
   * value. Per grid the wall is where the answer belongs, because the answer
   * is about the wall you are looking at.
   */
  private gridLookItems(look: ResolvedLook, own: GridLook | undefined): MenuItem[] {
    const slot = (
      key: "tileDate" | "tileProperty",
      label: string,
      icon: string,
      dates: boolean
    ): MenuItem => ({
      icon,
      label,
      detail: this.slotLabel(look[key], own?.[key] !== undefined),
      submenu: this.slotItems(key, look[key], own?.[key] !== undefined, dates),
    });

    return [
      slot("tileDate", "Top corner", "calendar", true),
      slot("tileProperty", "Bottom corner", "tag", false),
      {
        icon: "sliders-horizontal",
        label: "Filter properties",
        detail: this.mark(String(look.filterProperties.length), own?.filterProperties !== undefined),
        submenu: this.filterPropertyItems(look, own),
      },
      {
        icon: "play",
        label: "Autoplay videos",
        // A submenu rather than a row that flips, so this one has the same
        // way back to All grids the other three have.
        detail: this.mark(look.autoplayVideo ? "On" : "Off", own?.autoplayVideo !== undefined),
        submenu: [
          {
            icon: "",
            label: "On",
            detailIcon: look.autoplayVideo ? "check" : undefined,
            onSelect: () => void this.setLookKey("autoplayVideo", true),
          },
          {
            icon: "",
            label: "Off",
            detailIcon: look.autoplayVideo ? undefined : "check",
            onSelect: () => void this.setLookKey("autoplayVideo", false),
          },
          ...this.inheritRow("autoplayVideo", own?.autoplayVideo !== undefined),
        ],
      },
    ];
  }

  private slotLabel(value: string, overridden: boolean): string {
    return this.mark(value ? facetLabel(value) : "None", overridden);
  }

  /**
   * Marks a value this grid set for itself, so the menu answers whose answer
   * it is showing without being opened. Nothing is marked while the switch
   * is on All grids: there is only one answer to show.
   */
  private mark(value: string, overridden: boolean): string {
    return overridden ? `${value} \u00b7 this grid` : value;
  }

  /** The properties a tile corner can show, the one in force ticked, and the
      way back to the shared setting when this grid has set its own. */
  private slotItems(
    key: "tileDate" | "tileProperty",
    current: string,
    overridden: boolean,
    dates: boolean
  ): MenuItem[] {
    const keys = slotCandidates(this.plugin.index.records(), dates, current);
    const rows: MenuItem[] = [
      {
        icon: "",
        label: "None",
        detailIcon: current === "" ? "check" : undefined,
        onSelect: () => void this.setLookKey(key, ""),
      },
      ...keys.map((candidate, i) => ({
        icon: "",
        label: facetLabel(candidate),
        detailIcon: candidate === current ? "check" : undefined,
        divider: i === 0,
        onSelect: () => void this.setLookKey(key, candidate),
      })),
    ];
    return [...rows, ...this.inheritRow(key, overridden)];
  }

  /** The filter facets this grid offers, each a toggle. */
  private filterPropertyItems(look: ResolvedLook, own: GridLook | undefined): MenuItem[] {
    const enabled = look.filterProperties;
    const candidates = [
      ...enabled,
      ...surveyProperties(this.plugin.index.records())
        .filter((stat) => stat.suggested && !enabled.includes(stat.key))
        .map((stat) => stat.key),
    ];

    return [
      ...candidates.map((key) => ({
        icon: "",
        label: facetLabel(key),
        detailIcon: enabled.includes(key) ? "check" : undefined,
        keepOpen: true,
        onSelect: () =>
          void this.setLookKey(
            "filterProperties",
            enabled.includes(key) ? enabled.filter((k) => k !== key) : [...enabled, key]
          ),
      })),
      ...this.inheritRow("filterProperties", own?.filterProperties !== undefined),
    ];
  }

  /**
   * The way back, on a submenu whose grid has set a value of its own. Named
   * for the switch's other setting, so the two read as the pair they are.
   * Shown and inert otherwise, so the row does not come and go as you touch
   * the thing above it.
   */
  private inheritRow(key: keyof GridLook, overridden: boolean): MenuItem[] {
    return [
      {
        icon: "undo-2",
        label: "Follow all grids",
        divider: true,
        disabled: !overridden,
        onSelect: () => void this.clearLookKey(key),
      },
    ];
  }

  /**
   * Writes one look value where the scope says it belongs: onto this grid
   * while each keeps its own, and onto the shared setting otherwise. One
   * function, because the menu rows are the same rows either way and only
   * the destination moves.
   */
  private async setLookKey<K extends keyof GridLook>(
    key: K,
    value: NonNullable<GridLook[K]>
  ): Promise<void> {
    const settings = this.plugin.settings;
    if (settings.gridLookScope !== "grid") {
      (settings as unknown as Record<string, unknown>)[key] = value;
    } else {
      this.writeLook(key, value);
    }
    await this.plugin.saveSettings();
    this.applyLook();
  }

  /** Drops this grid's own value for one setting, back onto the shared one. */
  private async clearLookKey(key: keyof GridLook): Promise<void> {
    this.writeLook(key, undefined);
    await this.plugin.saveSettings();
    this.applyLook();
  }

  /** Home keeps its look on settings; every other grid keeps it on itself. */
  private writeLook<K extends keyof GridLook>(key: K, value: GridLook[K]): void {
    const settings = this.plugin.settings;
    const active = this.activeGrid();
    let slot: GridLook | undefined;
    if (active.name === settings.homeGridName) {
      slot = settings.homeGridLook ??= {};
    } else {
      const grid = settings.grids.find((g) => g.name === active.name);
      if (grid) slot = grid.look ??= {};
    }
    if (!slot) return;
    if (value === undefined) delete slot[key];
    else slot[key] = value;
  }

  private tileSizeItems(): MenuItem[] {
    const current = this.look().tileSize;
    const first = STAGES[0];
    const last = STAGES[STAGES.length - 1];
    const stages: MenuItem[] = STAGES.map((stage, i) => ({
      icon: "",
      label: stageLabel(stage),
      detailIcon: stage === current ? "check" : undefined,
      divider: i === 0,
      keepOpen: true,
      onSelect: () => this.setTileSize(stage),
    }));
    return [
      {
        icon: "minimize-2",
        label: "Shrink",
        disabled: current === first,
        keepOpen: true,
        onSelect: () => this.setTileSize(shrinkStage(current)),
      },
      {
        icon: "maximize-2",
        label: "Expand",
        disabled: current === last,
        keepOpen: true,
        onSelect: () => this.setTileSize(expandStage(current)),
      },
      ...stages,
      // The way back, on the same terms as the rest of the look: shown and
      // inert unless this grid has set a size of its own.
      ...(this.plugin.settings.gridLookScope === "grid"
        ? [
            {
              icon: "undo-2",
              label: "Follow all grids",
              divider: true,
              disabled: this.plugin.settings.gridTileSizes[this.gridKey()] === undefined,
              onSelect: () => void this.clearTileSize(),
            },
          ]
        : []),
    ];
  }

  /**
   * Where a tile size lands: on this grid while each keeps its own, and on
   * the shared setting otherwise. Its own map rather than the grid's look,
   * because a stage is a pixel width and does not travel to a phone.
   */
  private setTileSize(stage: DensityStage): void {
    if (stage === this.look().tileSize) return;
    const settings = this.plugin.settings;
    if (settings.gridLookScope === "grid") settings.gridTileSizes[this.gridKey()] = stage;
    else settings.tileSize = stage;
    void this.plugin.saveSettings();
    this.grid?.setDensity(stage);
  }

  /** Drops this grid's own tile size, back onto the shared one. */
  private async clearTileSize(): Promise<void> {
    delete this.plugin.settings.gridTileSizes[this.gridKey()];
    await this.plugin.saveSettings();
    this.applyLook();
  }

  private openCreate(x: number, y: number): void {
    this.menu?.open(
      [
        {
          icon: "clipboard-paste",
          label: "Clip",
          // Whatever is on the clipboard: a picture, a video, or a link.
          detail: "\u2318N",
          onSelect: () => void this.plugin.clipFromClipboard(),
        },
        {
          icon: "layers",
          label: "New grid",
          divider: true,
          onSelect: () => this.promptNewGrid(),
        },
        {
          icon: "wand-2",
          label: "New smart view",
          onSelect: () => this.promptNewSmartGrid(),
        },
        {
          icon: "folder-plus",
          label: "New folder",
          divider: true,
          // Inert on a smart grid, so the row does not come and go by where
          // you are; a folder needs a grid that can be filed into.
          disabled: !this.canFile(),
          detail: this.canFile() ? undefined : "Smart view",
          onSelect: () => this.promptNewFolder([]),
        },
      ],
      x,
      y
    );
  }

  /**
   * Opens the editor for a new grid, and hands the finished grid to `then`.
   *
   * That is how the move rows file onto a grid that did not exist when the
   * menu was opened: clippings and folders each pass their own move, and
   * neither has to know the other exists.
   */
  private promptNewGrid(then?: (saved: GridSpace) => void): void {
    if (!this.sheet) return;
    openNewGrid(this.sheet, this.gridsController(), (saved) => {
      then?.(saved);
      this.refresh();
    });
  }

  /** Empty rules rather than none: it is what tells the editor which kind of
      grid it is making, before any of them have been chosen. */
  private promptNewSmartGrid(): void {
    if (!this.sheet) return;
    openNewSmartGrid(this.sheet, this.gridsController(), {}, () => this.refresh());
  }

  private async moveTo(ids: string[], target: string): Promise<void> {
    const before = this.placementOf(ids);
    const moved = await this.assign(ids, target);
    this.grid?.clearSelection();
    new Notice(
      moved === 1
        ? `Oriko: 1 clipping moved to ${target}`
        : `Oriko: ${moved} clippings moved to ${target}`
    );
    this.history.push({
      label: `Move to ${target}`,
      undo: () => this.restorePlacement(before),
      redo: async () => void (await this.assign(ids, target)),
    });
  }

  /** Where each clipping sits now, raw, so a move can be taken back. */
  private placementOf(ids: string[]): Array<{ path: string; grid: string; folder: string }> {
    return ids.map((path) => {
      const record = this.plugin.index.get(path);
      return { path, grid: record?.grid ?? "", folder: record?.folder ?? "" };
    });
  }

  /** Puts clippings back where placementOf found them, one write each. */
  private async restorePlacement(
    placement: Array<{ path: string; grid: string; folder: string }>
  ): Promise<void> {
    const home = this.plugin.settings.homeGridName;
    for (const { path, grid, folder } of placement) {
      await this.assign([path], grid.trim() || home, folder.trim());
    }
  }

  // ---- Folders -----------------------------------------------------------

  /** The key the grid on screen is written as: "" for home, its name
      otherwise, which is how `grid:` and FolderSpace.grid both spell it. */
  private gridKey(): string {
    const active = this.activeGrid().name;
    return active === this.plugin.settings.homeGridName ? "" : active;
  }

  /** Kept for the folder code, which asks the same question of the same grid. */
  private folderGridKey(): string {
    return this.gridKey();
  }

  /** A grid's own look, wherever that grid keeps it. Home is not in `grids`,
      so its slot is on settings beside the name and icon it also keeps there. */
  private lookOf(grid: GridSpace): GridLook | undefined {
    return grid.name === this.plugin.settings.homeGridName
      ? this.plugin.settings.homeGridLook
      : this.plugin.settings.grids.find((g) => g.name === grid.name)?.look;
  }

  /**
   * The five look settings in force on the wall.
   *
   * The one place the scope is read. On "all" no override is passed and every
   * grid resolves to the shared settings; on "grid" the active grid's own are
   * handed over and anything it has not set still falls back. Every read of
   * the five goes through here so the two cannot drift.
   */
  private look(): ResolvedLook {
    const settings = this.plugin.settings;
    if (settings.gridLookScope !== "grid") return resolveLook(settings, undefined, undefined);
    return resolveLook(
      settings,
      this.lookOf(this.activeGrid()),
      settings.gridTileSizes[this.gridKey()]
    );
  }

  /** Whether the grid on screen can be filed into, and so can hold folders. */
  private canFile(): boolean {
    return !isSmartGrid(this.activeGrid());
  }

  private foldersHere(): FolderSpace[] {
    if (!this.canFile()) return [];
    const key = this.folderGridKey();
    return this.plugin.settings.folders.filter((folder) => folder.grid === key);
  }

  /** Paths of the clippings carrying this folder's name on the grid on screen. */
  private folderMembers(name: string): string[] {
    return filterByGrid(
      this.plugin.index.records(),
      this.activeGrid().name,
      this.plugin.settings.homeGridName,
      this.registered()
    )
      .filter((record) => record.folder.trim() === name)
      .map((record) => record.path);
  }

  private enterFolder(name: string): void {
    if (!this.foldersHere().some((folder) => folder.name === name)) return;
    if (this.openFolder === name) return;
    this.openFolder = name;
    this.grid?.clearSelection();
    this.refresh({ replace: true });
    this.grid?.resetView(false);
    this.spaceBar?.setFolder(name);
  }

  private leaveFolder(): void {
    if (this.openFolder === null) return;
    this.openFolder = null;
    this.grid?.clearSelection();
    this.refresh({ replace: true });
    this.grid?.resetView(false);
    this.spaceBar?.setFolder(null);
  }

  private async moveToFolder(ids: string[], name: string): Promise<void> {
    const folder = this.foldersHere().find((f) => f.name === name);
    if (!folder) return;
    // Already there is not a move, and not a write.
    const paths = ids.filter((id) => this.plugin.index.get(id)?.folder.trim() !== name);
    const before = this.placementOf(paths);
    const grid = this.activeGrid().name;
    const moved = paths.length > 0 ? await this.assign(paths, grid, name) : 0;
    this.grid?.clearSelection();
    new Notice(
      moved === 1
        ? `Oriko: 1 clipping moved to ${name}`
        : `Oriko: ${moved} clippings moved to ${name}`
    );
    if (paths.length === 0) return;
    this.history.push({
      label: `Move to ${name}`,
      undo: () => this.restorePlacement(before),
      redo: async () => void (await this.assign(paths, grid, name)),
    });
  }

  /**
   * The folders the selection holds, in wall order, or none when it holds
   * clippings. Read from the wall's own list rather than from the ids, so a
   * folder that has since gone cannot come back through a stale selection.
   */
  private selectedFolders(): FolderSpace[] {
    if (this.grid?.selectionKind() !== "folders") return [];
    const picked = new Set(this.grid.selectedIds());
    return this.foldersHere().filter((folder) => picked.has(folderTileId(folder)));
  }

  /**
   * The grids a folder can move to, ending in New grid.
   *
   * Manual grids only. A smart view computes its membership and nothing is
   * filed into one, so a folder on it would hold clippings that no wall
   * reads: the same reason fileableGrid refuses. The grid it is already on
   * is shown and inert, so the set reads whole.
   */
  private folderGridMoveRows(folders: FolderSpace[]): MenuItem[] {
    const home = this.plugin.settings.homeGridName;
    const { manual } = groupedGrids(this.allGrids());
    const here = this.folderGridKey();

    return [
      ...manual.map(({ grid }) => ({
        icon: grid.icon,
        label: grid.name,
        disabled: (grid.name === home ? "" : grid.name) === here,
        onSelect: () => void this.moveFoldersTo(folders, grid.name),
      })),
      {
        icon: "plus",
        label: "New grid\u2026",
        divider: true,
        onSelect: () =>
          this.promptNewGrid((saved) => void this.moveFoldersTo(folders, saved.name)),
      },
    ];
  }

  /**
   * Moves folders to another grid, definitions and members together.
   *
   * Both halves have to move or the folder is left holding clippings that
   * are somewhere else: the definition's `grid` and each member's `grid:`
   * say the same thing, and assign writes `grid` and `folder` in one call so
   * they cannot come apart mid-move. A name the target already uses stays
   * where it is and the rest go, rather than the whole move failing over one
   * of them.
   */
  private async moveFoldersTo(folders: FolderSpace[], target: string): Promise<void> {
    const settings = this.plugin.settings;
    const key = target === settings.homeGridName ? "" : target;
    const { moved, blocked } = planFolderMove(folders, key, settings.folders);

    if (blocked.length > 0) {
      new Notice(
        blocked.length === 1
          ? `Oriko: ${target} already has a folder called ${blocked[0]}`
          : `Oriko: ${target} already has folders called ${blocked.join(", ")}`
      );
    }
    if (moved.length === 0) return;

    /*
     * Read before anything is written, afterwards the members answer to the
     * grid they have just been moved to. `origin` is copied out for the same
     * reason: a FolderSpace here is the registry's own object, so writing
     * the new key into it also rewrites what `folder.grid` says, and a redo
     * would then go looking on the grid it had already left.
     */
    const carried = moved.map((folder) => ({
      name: folder.name,
      origin: folder.grid,
      members: this.folderMembers(folder.name),
    }));
    const placement = this.placementOf(carried.flatMap((entry) => entry.members));

    const apply = async (): Promise<void> => {
      for (const { name, origin, members } of carried) {
        const entry = settings.folders.find((f) => f.grid === origin && f.name === name);
        if (entry) entry.grid = key;
        if (members.length > 0) await this.assign(members, target, name);
      }
      await this.plugin.saveSettings();
      this.refresh();
    };

    await apply();
    this.grid?.clearSelection();
    new Notice(
      moved.length === 1
        ? `Oriko: ${moved[0].name} moved to ${target}`
        : `Oriko: ${moved.length} folders moved to ${target}`
    );

    this.history.push({
      label: moved.length === 1 ? `Move ${moved[0].name}` : `Move ${moved.length} folders`,
      undo: async () => {
        for (const { name, origin } of carried) {
          const entry = settings.folders.find((f) => f.grid === key && f.name === name);
          if (entry) entry.grid = origin;
        }
        await this.plugin.saveSettings();
        await this.restorePlacement(placement);
        this.refresh();
      },
      redo: apply,
    });
  }

  /** The bar's trash, which means two different things by what is picked. */
  private removeSelection(): void {
    const folders = this.selectedFolders();
    if (folders.length > 0) this.confirmRemoveFolders(folders);
    else this.confirmDelete(this.grid?.selectedIds() ?? []);
  }

  /**
   * Asks what removing folders should take with it.
   *
   * Removing a folder deletes a definition and nothing else, which is not
   * what everyone means by it, so the clippings inside are the question
   * rather than an assumption. Deleting goes through the same path a
   * clipping's own delete does, reference-counted media included.
   */
  private confirmRemoveFolders(folders: FolderSpace[]): void {
    if (!this.sheet) return;
    const members = folders.flatMap((folder) => this.folderMembers(folder.name));
    openRemoveFolders(this.sheet, folders, members.length, {
      onRemove: () => void this.removeFolderDefs(folders),
      onDelete: () => {
        const media = this.doomedMedia(members);
        void this.deleteClippings(members, media.paths).then(() =>
          this.removeFolderDefs(folders)
        );
      },
    });
  }

  /**
   * Takes several folder definitions out at once, as one step of history.
   *
   * Spliced back to front so the indices ahead of each one still hold, and
   * put back front to back on the way in. Members are never rewritten, the
   * same as removing one: they keep a key that reads as loose while the
   * folder is gone and as the folder again the moment it is back.
   */
  private async removeFolderDefs(folders: FolderSpace[], record = true): Promise<void> {
    const settings = this.plugin.settings;
    const removed = folders
      .map((folder) => ({
        folder,
        index: settings.folders.findIndex(
          (f) => f.grid === folder.grid && f.name === folder.name
        ),
      }))
      .filter((entry) => entry.index >= 0)
      .sort((a, b) => b.index - a.index);
    if (removed.length === 0) return;

    for (const { index } of removed) settings.folders.splice(index, 1);
    if (folders.some((folder) => folder.name === this.openFolder)) {
      this.openFolder = null;
      this.spaceBar?.setFolder(null);
    }
    await this.plugin.saveSettings();
    this.grid?.clearSelection();
    this.refresh();
    if (!record) return;

    this.history.push({
      label:
        removed.length === 1 ? `Remove ${removed[0].folder.name}` : `Remove ${removed.length} folders`,
      undo: async () => {
        for (const { folder, index } of [...removed].reverse()) {
          settings.folders.splice(Math.min(index, settings.folders.length), 0, folder);
        }
        await this.plugin.saveSettings();
        this.refresh();
      },
      redo: () => this.removeFolderDefs(folders, false),
    });
  }

  /** Opens the editor for a new folder; `seed` is moved in once it is made. */
  private promptNewFolder(seed: string[]): void {
    if (!this.sheet || !this.canFile()) return;
    openFolderEditor(
      this.sheet,
      this.foldersController(),
      { name: "", icon: "folder", grid: this.folderGridKey(), width: 1 },
      true,
      (saved) => {
        if (seed.length > 0) void this.moveToFolder(seed, saved.name);
        this.refresh();
        // Folders lead the wall, so a new one is at the top; go there, or
        // it was made somewhere you cannot see, and light it as it lands.
        // After the repaint, which is the frame after this one.
        this.grid?.spotlight(folderTileId(saved));
        window.requestAnimationFrame(() => this.grid?.resetView());
      }
    );
  }

  private editFolder(folder: FolderSpace): void {
    if (!this.sheet) return;
    openFolderEditor(this.sheet, this.foldersController(), folder, false, () => this.refresh());
  }

  private removeFolder(folder: FolderSpace): void {
    if (!this.sheet) return;
    openRemoveFolder(this.sheet, this.foldersController(), folder, () => this.refresh());
  }

  private async resizeFolder(name: string, width: FolderWidth, record = true): Promise<void> {
    const key = this.folderGridKey();
    const entry = this.plugin.settings.folders.find((f) => f.grid === key && f.name === name);
    if (!entry || entry.width === width) return;
    const was = entry.width;
    entry.width = width;
    await this.plugin.saveSettings();
    // The drag already laid the wall out at this width, so the repaint moves
    // nothing and the camera stays where the hand left it.
    this.refresh();
    if (!record) return;
    this.history.push({
      label: `Resize ${name}`,
      undo: () => this.resizeFolder(name, was, false),
      redo: () => this.resizeFolder(name, width, false),
    });
  }

  private async undo(): Promise<void> {
    try {
      const label = await this.history.undo();
      if (label) new Notice(`Oriko: undid ${label}`);
    } catch (error) {
      new Notice(`Oriko: could not undo (${String(error)})`);
    }
  }

  private async redo(): Promise<void> {
    try {
      const label = await this.history.redo();
      if (label) new Notice(`Oriko: redid ${label}`);
    } catch (error) {
      new Notice(`Oriko: could not redo (${String(error)})`);
    }
  }

  private openFolderMenu(name: string, x: number, y: number): void {
    const folder = this.foldersHere().find((f) => f.name === name);
    if (!folder) return;

    /*
     * What the menu acts on: the whole selection when this folder is part of
     * it, and this folder alone when it is not. The rows below that name one
     * folder stay on this one either way, because opening, editing and
     * resizing are things you do to a folder rather than to a pile of them.
     */
    const picked = this.selectedFolders();
    const batch = picked.some((f) => f.name === name) ? picked : [folder];
    const many = batch.length > 1;

    const labels: Record<string, string> = { 1: "Small", 2: "Wide", 3: "Extra wide" };
    const items: MenuItem[] = [
      { icon: "folder-open", label: "Open", onSelect: () => this.enterFolder(name) },
      {
        icon: "pencil",
        label: "Edit folder",
        divider: true,
        onSelect: () => this.editFolder(folder),
      },
      {
        icon: "corner-up-right",
        label: many ? `Move ${batch.length} folders to grid` : "Move to grid",
        submenu: this.folderGridMoveRows(batch),
      },
      {
        icon: "move-horizontal",
        label: "Size",
        detail: labels[String(folder.width)],
        submenu: FOLDER_WIDTHS.map((width) => ({
          icon: "",
          label: labels[String(width)],
          detailIcon: width === folder.width ? "check" : undefined,
          onSelect: () => void this.resizeFolder(name, width),
        })),
      },
      {
        icon: "trash-2",
        label: many ? `Remove ${batch.length} folders` : "Remove folder",
        divider: true,
        destructive: true,
        // One folder keeps the plain confirmation it has always had; a batch
        // goes through the one that asks about the clippings inside.
        onSelect: () => (many ? this.confirmRemoveFolders(batch) : this.removeFolder(folder)),
      },
    ];
    this.menu?.open(items, x, y);
  }

  private foldersController(): FoldersController {
    return {
      folders: () => this.foldersHere(),
      memberCount: (name) => this.folderMembers(name).length,
      create: (folder) => this.createFolderDef(folder),
      rename: (from, next) => this.renameFolderDef(from, next),
      remove: (name) => this.removeFolderDef(name),
    };
  }

  /**
   * The three definition changes, each recording its own reverse. Members
   * are never rewritten by create or remove: a folder's members keep their
   * key, which reads as loose while the folder is gone and as the folder
   * again the moment it is back. Only a rename touches notes.
   */
  private async createFolderDef(folder: FolderSpace, record = true): Promise<void> {
    this.plugin.settings.folders.push(folder);
    await this.plugin.saveSettings();
    if (!record) return;
    this.history.push({
      label: `New folder ${folder.name}`,
      undo: () => this.removeFolderDef(folder.name, false, folder.grid),
      redo: () => this.createFolderDef(folder, false),
    });
  }

  private async renameFolderDef(from: string, next: FolderSpace, record = true): Promise<void> {
    const key = next.grid;
    const entry = this.plugin.settings.folders.find((f) => f.grid === key && f.name === from);
    if (!entry) return;
    const was: FolderSpace = { ...entry };
    const members = next.name !== from ? this.folderMembers(from) : [];
    entry.name = next.name;
    entry.icon = next.icon;
    if (this.openFolder === from) {
      this.openFolder = next.name;
      this.spaceBar?.setFolder(next.name);
    }
    await this.plugin.saveSettings();
    if (members.length > 0) await this.assign(members, this.activeGrid().name, next.name);
    this.refresh();
    if (!record) return;
    this.history.push({
      label: next.name !== from ? `Rename ${from}` : `Edit ${from}`,
      undo: () => this.renameFolderDef(next.name, was, false),
      redo: () => this.renameFolderDef(from, next, false),
    });
  }

  private async removeFolderDef(name: string, record = true, grid?: string): Promise<void> {
    const key = grid ?? this.folderGridKey();
    const settings = this.plugin.settings;
    const index = settings.folders.findIndex((f) => f.grid === key && f.name === name);
    if (index === -1) return;
    const [removed] = settings.folders.splice(index, 1);
    // Members keep a key that no longer resolves, which folders.ts reads
    // as loose. Nothing is rewritten, so recreating the folder undoes this.
    if (this.openFolder === name) {
      this.openFolder = null;
      this.spaceBar?.setFolder(null);
    }
    await this.plugin.saveSettings();
    // A plain refresh, so the members glide back out onto the wall and
    // the camera holds on whatever it was anchored to.
    this.refresh();
    if (!record || !removed) return;
    this.history.push({
      label: `Remove ${name}`,
      undo: async () => {
        settings.folders.splice(Math.min(index, settings.folders.length), 0, removed);
        await this.plugin.saveSettings();
        this.refresh();
      },
      redo: () => this.removeFolderDef(name, false, key),
    });
  }

  private gridsController(): GridsController {
    const settings = this.plugin.settings;

    return {
      home: () => this.homeGrid(),
      grids: () => settings.grids,
      memberCount: (name) => membersOf(this.plugin.index.records(), name).length,

      // Every tile, typed and tallied together. A rule is written against the
      // whole vault, so the active grid's vocabulary would be the wrong one,
      // and its counts would not survive switching to the grid being made.
      ruleWorld: () => {
        const tiles = buildTiles(
          this.plugin.index.records(),
          this.plugin.archiver.cache,
          this.unloadable
        );
        const defs = this.allDefs(tiles);
        return {
          defs,
          facets: facetsOf(tiles, defs),
          matches: (rules) => smartMembers(tiles, rules, defs).length,
        };
      },

      create: (space) => this.createGridDef(space),
      rename: (from, next) => this.renameGridDef(from, next),
      reorder: (index, delta) => this.reorderGridDef(index, delta),
      remove: (index) => this.removeGridDef(index),
    };
  }

  /** The grid definition changes, each recording its own reverse. */
  private async createGridDef(space: GridSpace, record = true): Promise<void> {
    const settings = this.plugin.settings;
    settings.grids.push(space);
    await this.plugin.saveSettings();
    // Stay where you are. Switching to the new grid put you on an empty wall
    // (or, for a view, a wall you did not ask to see) with the wall you were
    // working on gone from under you; the switcher has it when you want it.
    this.refresh();
    new Notice(
      isSmartGrid(space) ? `Oriko: created the ${space.name} view` : `Oriko: created ${space.name}`
    );
    if (!record) return;
    this.history.push({
      label: `New grid ${space.name}`,
      undo: () => this.removeGridDef(settings.grids.indexOf(space), false),
      redo: () => this.createGridDef(space, false),
    });
  }

  private async renameGridDef(from: string, next: GridSpace, record = true): Promise<void> {
    const settings = this.plugin.settings;
    const members = membersOf(this.plugin.index.records(), from).map((r) => r.path);
    let was: GridSpace;
    // Read before the branch below moves it. Home's key is "" whatever it is
    // called, so a home rename has no tile size to carry.
    const renamingHome = from === settings.homeGridName;

    if (from === settings.homeGridName) {
      was = { name: settings.homeGridName, icon: settings.homeGridIcon };
      settings.homeGridName = next.name;
      settings.homeGridIcon = next.icon;
    } else {
      const entry = settings.grids.find((grid) => grid.name === from);
      if (!entry) return;
      was = { ...entry };
      entry.name = next.name;
      entry.icon = next.icon;
      if (next.rules !== undefined) entry.rules = next.rules;
    }
    if (settings.activeGrid === from) settings.activeGrid = next.name;
    /*
     * The look itself rides on the grid object and needs nothing here. Tile
     * size is the exception: it is kept in a map by name, because it is the
     * one part of a look that does not travel to another device, and a map
     * keyed by name is what a rename can orphan.
     */
    if (!renamingHome && next.name !== from) {
      const stage = settings.gridTileSizes[from];
      if (stage !== undefined) {
        settings.gridTileSizes[next.name] = stage;
        delete settings.gridTileSizes[from];
      }
    }
    await this.plugin.saveSettings();

    // Renaming home rewrites only the notes that spell it out; the rest
    // belong to it by absence and need no touching. assign() then drops
    // their key entirely, since the target is home.
    if (next.name !== from && members.length > 0) {
      await this.assign(members, next.name);
    }

    this.spaceBar?.setActive(this.activeGrid());
    this.refresh();
    if (!record) return;
    this.history.push({
      label: next.name !== from ? `Rename ${from}` : `Edit ${from}`,
      undo: () => this.renameGridDef(next.name, was, false),
      redo: () => this.renameGridDef(from, next, false),
    });
  }

  private async reorderGridDef(index: number, delta: number, record = true): Promise<void> {
    const settings = this.plugin.settings;
    const target = index + delta;
    if (target < 0 || target >= settings.grids.length) return;
    const [moved] = settings.grids.splice(index, 1);
    settings.grids.splice(target, 0, moved);
    await this.plugin.saveSettings();
    if (!record) return;
    this.history.push({
      label: `Move ${moved.name}`,
      undo: () => this.reorderGridDef(target, -delta, false),
      redo: () => this.reorderGridDef(index, delta, false),
    });
  }

  private async removeGridDef(index: number, record = true): Promise<void> {
    const settings = this.plugin.settings;
    const [removed] = settings.grids.splice(index, 1);
    if (!removed) return;
    // Members keep a key that no longer resolves, which spaces.ts reads as
    // home. Nothing is rewritten, so recreating the grid undoes this.
    if (settings.activeGrid === removed.name) {
      settings.activeGrid = settings.homeGridName;
      // Home arrives whole, as it would through activate().
      this.filter = emptyFilter();
    }
    await this.plugin.saveSettings();
    this.spaceBar?.setActive(this.activeGrid());
    this.refresh();
    if (!record) return;
    this.history.push({
      label: `Delete ${removed.name}`,
      undo: async () => {
        settings.grids.splice(Math.min(index, settings.grids.length), 0, removed);
        await this.plugin.saveSettings();
        this.refresh();
      },
      redo: () => this.removeGridDef(settings.grids.indexOf(removed), false),
    });
  }
}
