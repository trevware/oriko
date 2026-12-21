import { scrollRowIntoList } from "./scroll";
import { setIcon } from "obsidian";
import type { PaletteCommand, PaletteStage } from "./core/commands";
import { subjectSummary } from "./core/describe";
import { ClipPanel } from "./clip-panel";
import type { ClipMedia } from "./clip-panel";
import { keepCursor, panelLayout, resumeIndex, searchPalette, stageChip } from "./core/palette-results";
import type { PaletteRow, SearchOptions } from "./core/palette-results";
import type { MatchRange } from "./core/palette-search";
import type { ClippingRecord } from "./core/scan";
import { paintColorDot } from "./core/swatch-strip";

const ROOT_PLACEHOLDER = "Search clippings and actions…";

export interface PaletteHandlers {
  /**
   * The two command pools, rebuilt per render so rows read the wall as it is
   * now. They arrive together because they are built from one reading of the
   * wall, and that reading walks a sample of it: asking for them separately
   * would take it twice on every keystroke.
   *
   * `commands` is the root list. `values` is every value the wall's facets
   * carry, which searchPalette holds back until there is a query.
   */
  pools: (query: string) => { commands: PaletteCommand[]; values: PaletteCommand[] };
  clippings: () => readonly ClippingRecord[];
  options: () => SearchOptions;
  /** Land on a clipping: switch grid if need be, centre it, select it. */
  onClipping: (path: string) => void;
  /**
   * A thumbnail url for a clipping, or "" when it has none. A picture is
   * what a clipping is, so a row that shows a generic file icon is a row
   * you have to read rather than recognise.
   */
  preview: (path: string) => string;
  /** A clip's media for the panel beside the palette, or null when it has none. */
  clipMedia: (path: string) => ClipMedia | null;
}

/**
 * The centred search: one input over the dimmed wall that finds both the
 * clippings on it and the things you can do to them.
 *
 * Built on the same surface as the context menus rather than an Obsidian
 * Modal, so it sits inside the pane with the wall visible behind it and
 * matches the menus row for row. What it adds over a menu is a query, a
 * moving selection, and a second stage for the commands that need an
 * argument, which is what keeps "move these four to Reference" one gesture
 * instead of a menu, a submenu and a hunt.
 */
export class Palette {
  private backdrop: HTMLElement | null = null;
  private panel: HTMLElement | null = null;
  private input: HTMLInputElement | null = null;
  private listEl: HTMLElement | null = null;
  private chipEl: HTMLElement | null = null;
  private clipPanel: ClipPanel | null = null;
  /** Which of a stage's subject clips the panel shows, stepped with Tab. */
  private subjectIndex = 0;
  /** The pane's width, kept by a resize observer so a resize re-lays the panel at once. */
  private width = 0;
  private resizer: ResizeObserver | null = null;
  private onKey: ((event: KeyboardEvent) => void) | null = null;

  /**
   * The command whose argument list is open, held by id rather than by the
   * stage object: a stage closes over the state its command was built from,
   * so reusing one across renders would show ticks and counts from before
   * the click that changed them.
   */
  private stageId: string | null = null;
  /** The stage that id resolved to on the last render, for the chip. */
  private stage: PaletteStage | null = null;
  private rows: PaletteRow[] = [];
  private rowEls: HTMLElement[] = [];
  private active = 0;
  /**
   * Whether the pointer has moved since the rows were last painted. The
   * palette opens under wherever the mouse happens to be, and the row there
   * gets a mouseenter at once, which used to steal the cursor from the top
   * result before a key was pressed. Hover only counts once the pointer has
   * actually moved.
   */
  private hoverArmed = false;
  /**
   * The root list as it stood when a stage was entered, so backing out of one
   * returns to the row it was opened from.
   *
   * The query is kept alongside the row, and has to be: the root is narrowed
   * by whatever was typed, so restoring a position without restoring the text
   * that produced it would point into a different list. The key is preferred
   * to the index for the same reason the keepOpen path prefers it, a stage
   * having very possibly changed a count or a tick while it was open.
   */
  private resume: { query: string; key: string; index: number } | null = null;
  /** The stage was opened straight from outside, so backing out of it closes. */
  private direct = false;

  constructor(private container: HTMLElement, private handlers: PaletteHandlers) {}

  get isOpen(): boolean {
    return this.panel !== null;
  }

  toggle(): void {
    if (this.isOpen) this.close();
    else this.open();
  }

  /**
   * Opens straight into one command's stage, for a surface elsewhere (the
   * filter menu's Search colors row) that wants this search without the
   * root list in front of it. Backing out closes the palette, since there is
   * no root list here to go back to.
   */
  openStage(id: string): void {
    if (!this.isOpen) this.open();
    const command = this.handlers.pools("").commands.find((candidate) => candidate.id === id);
    if (!command?.stage) return;
    this.pushStage(command);
    this.resume = null;
    this.direct = true;
  }

  open(): void {
    if (this.isOpen) return;
    this.stageId = null;
    this.stage = null;
    this.active = 0;

    this.backdrop = this.container.createDiv({ cls: "pg-palette-backdrop" });
    this.backdrop.onclick = () => this.close();

    this.panel = this.container.createDiv({ cls: "pg-palette" });
    this.clipPanel = new ClipPanel(this.container, {
      media: (path) => this.handlers.clipMedia(path),
      onStep: (delta) => this.stepStage(delta),
    });
    this.width = this.container.clientWidth;
    this.resizer = new ResizeObserver((entries) => {
      this.width = entries[0]?.contentRect.width ?? this.container.clientWidth;
      this.paintStageChrome();
    });
    this.resizer.observe(this.container);

    const head = this.panel.createDiv({ cls: "pg-palette-head" });
    const glass = head.createDiv({ cls: "pg-palette-search" });
    setIcon(glass, "search");
    this.chipEl = head.createDiv({ cls: "pg-palette-chip" });

    this.input = head.createEl("input", { cls: "pg-palette-input", type: "text" });
    this.input.placeholder = ROOT_PLACEHOLDER;
    this.input.oninput = () => {
      this.active = 0;
      this.render();
    };

    this.listEl = this.panel.createDiv({ cls: "pg-palette-list" });
    this.listEl.onmousemove = (event: MouseEvent) => {
      if (this.hoverArmed) return;
      this.hoverArmed = true;
      // The row under the pointer missed its mouseenter while hover was
      // disarmed, so the first movement lights it the way entering would.
      const target = event.target as HTMLElement | null;
      const row = this.rowEls.find((candidate) => target && candidate.contains(target));
      if (row) this.hover(row);
    };

    const foot = this.panel.createDiv({ cls: "pg-palette-foot" });
    hint(foot, "↑↓", "navigate");
    hint(foot, "↵", "select");
    hint(foot, "esc", "close");

    this.onKey = (event: KeyboardEvent) => this.handleKey(event);
    document.addEventListener("keydown", this.onKey, true);

    this.render();
    this.input.focus({ preventScroll: true });

    // Next frame, so the entry transition has a state to move from.
    window.requestAnimationFrame(() => {
      this.backdrop?.addClass("is-open");
      this.panel?.addClass("is-open");
    });
  }

  close(): void {
    if (this.onKey) document.removeEventListener("keydown", this.onKey, true);
    this.onKey = null;
    this.backdrop?.remove();
    this.panel?.remove();
    this.backdrop = null;
    this.panel = null;
    this.input = null;
    this.listEl = null;
    this.chipEl = null;
    this.resizer?.disconnect();
    this.resizer = null;
    this.clipPanel?.destroy();
    this.clipPanel = null;
    this.subjectIndex = 0;
    this.stageId = null;
    this.stage = null;
    this.direct = false;
    this.rows = [];
    this.rowEls = [];
  }

  private handleKey(event: KeyboardEvent): void {
    if (!this.isOpen) return;
    const mod = event.metaKey || event.ctrlKey;

    if (mod && event.key.toLowerCase() === "k") {
      event.preventDefault();
      event.stopPropagation();
      this.close();
      return;
    }

    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      // One level at a time, the same bargain the context menu makes with
      // its submenus: backing out of an argument should not throw away the
      // query that found the command.
      if (this.stageId) this.popStage();
      else this.close();
      return;
    }

    // ctrl, never ⌘: ⌘N is the wall's own clip-link shortcut.
    if (event.key === "ArrowDown" || (event.ctrlKey && event.key.toLowerCase() === "n")) {
      event.preventDefault();
      this.move(1);
      return;
    }

    if (event.key === "ArrowUp" || (event.ctrlKey && event.key.toLowerCase() === "p")) {
      event.preventDefault();
      this.move(-1);
      return;
    }

    if (event.key === "Tab" && this.stage) {
      event.preventDefault();
      this.stepStage(event.shiftKey ? -1 : 1);
      return;
    }

    if (event.key === "Enter") {
      event.preventDefault();
      const row = this.rows[this.active];
      if (row) this.choose(row);
      return;
    }

    // A stage that answers with the arrows (Revisit's keep and forget) has
    // them while nothing is typed; Escape and Backspace still back out.
    const arrows = this.stage?.arrows;
    if (arrows && (event.key === "ArrowLeft" || event.key === "ArrowRight") && (this.input?.value ?? "") === "") {
      event.preventDefault();
      if (event.key === "ArrowRight") arrows.right();
      else arrows.left();
      this.active = 0;
      this.render();
      return;
    }

    // Into an argument list, out of it: the two horizontal keys, plus the
    // backspace that reads as deleting the chip you are typing behind.
    if (event.key === "ArrowRight" && this.atEnd()) {
      const row = this.rows[this.active];
      if (row?.command?.stage) {
        event.preventDefault();
        this.pushStage(row.command);
      }
      return;
    }

    if (event.key === "Backspace" && event.shiftKey && this.stage?.discard) {
      event.preventDefault();
      this.stage.discard();
      this.active = 0;
      this.render();
      return;
    }

    if ((event.key === "ArrowLeft" || event.key === "Backspace") && this.stageId) {
      if ((this.input?.value ?? "") !== "") return;
      event.preventDefault();
      this.popStage();
      return;
    }

    // Everything else is typing, and belongs to the input. The wall's own
    // shortcuts already stand aside for a focused field, and ⌘1..9 is held
    // off by the view while the palette is up.
  }

  private atEnd(): boolean {
    const input = this.input;
    if (!input) return false;
    return input.selectionStart === input.value.length;
  }

  private move(delta: number): void {
    if (this.rows.length === 0) return;
    // Wraps, so holding one arrow cycles rather than parking at an end.
    this.active = (this.active + delta + this.rows.length) % this.rows.length;
    this.paintActive();
  }

  private pushStage(command: PaletteCommand): void {
    if (!command.stage) return;
    this.resume = {
      query: this.input?.value ?? "",
      key: this.rows[this.active]?.key ?? "",
      index: this.active,
    };
    this.stageId = command.id;
    this.stage = command.stage;
    this.subjectIndex = 0;
    command.stage.onShow?.();
    this.active = 0;
    if (this.input) {
      this.input.value = "";
      this.input.placeholder = command.stage.placeholder;
      this.input.focus({ preventScroll: true });
    }
    this.render();
  }

  private popStage(): void {
    if (this.direct) {
      this.close();
      return;
    }
    const resume = this.resume;
    this.resume = null;

    this.stageId = null;
    this.stage = null;
    this.subjectIndex = 0;
    this.active = 0;
    if (this.input) {
      this.input.value = resume?.query ?? "";
      this.input.placeholder = ROOT_PLACEHOLDER;
      this.input.focus({ preventScroll: true });
    }
    this.render();

    // After the render, because the rows it restores a place in do not exist
    // until then.
    if (resume) {
      this.active = resumeIndex(
        this.rows.map((row) => row.key),
        resume.key,
        resume.index
      );
      this.paintActive();
    }
  }

  private choose(row: PaletteRow): void {
    const command = row.command;

    if (command?.stage) {
      this.pushStage(command);
      return;
    }

    if (command?.keepOpen) {
      command.run?.();
      if (command.clearsQuery && this.input) this.input.value = "";
      // Rebuilt rather than patched: a toggled facet changes a tick and a
      // count, and the row it changed should stay under the cursor.
      const key = row.key;
      this.render();
      this.active = keepCursor(
        this.rows.map((candidate) => candidate.key),
        key
      );
      this.paintActive();
      // A click lands focus on the row, and the next keystroke would go to
      // the wall rather than the query.
      this.input?.focus({ preventScroll: true });
      return;
    }

    // Closed first: several of these open a modal, which wants the focus the
    // input is currently holding.
    this.close();
    if (command) command.run?.();
    else if (row.clipping) this.handlers.onClipping(row.clipping);
  }

  private hover(el: HTMLElement): void {
    const index = this.rowEls.indexOf(el);
    if (index === -1 || index === this.active) return;
    this.active = index;
    this.paintActive(false);
  }

  private render(): void {
    this.hoverArmed = false;
    const list = this.listEl;
    if (!list) return;
    list.empty();
    this.rows = [];
    this.rowEls = [];

    const query = this.input?.value ?? "";
    const options = this.handlers.options();
    const { commands, values } = this.handlers.pools(query);
    this.stage = this.stageId
      ? (commands.find((command) => command.id === this.stageId)?.stage ?? null)
      : null;
    // The command that opened the stage is gone: its selection was consumed,
    // or its facet emptied. Falling back to the root beats a dead list.
    if (this.stageId && !this.stage) this.stageId = null;

    const groups = this.stage
      ? // An argument list is a closed set: the wall's clippings are not
        // answers to "which grid", and offering them would be noise.
        searchPalette(query, this.stage.items(query), [], [], { ...options, limit: 0 })
      : searchPalette(query, commands, values, this.handlers.clippings(), options);

    this.paintStageChrome();

    if (groups.length === 0) {
      list.createDiv({ cls: "pg-palette-empty", text: "No matches" });
      return;
    }

    // A stage of values carries no left icon on any row, so the gutter would
    // sit there empty down the whole list. Decided for the list rather than
    // per row: it is a property of what is being shown.
    const iconic = groups.some((group) =>
      group.rows.some((row) => row.icon || row.swatch || row.clipping)
    );
    list.toggleClass("is-iconless", !iconic);

    for (const group of groups) {
      // Inside a stage every row is the same kind of thing, so a heading
      // over them says nothing.
      if (!this.stage) list.createDiv({ cls: "pg-palette-section", text: group.section });

      for (const row of group.rows) {
        this.rows.push(row);
        this.rowEls.push(this.paintRow(list, row));
      }
    }

    if (this.active >= this.rows.length) this.active = Math.max(0, this.rows.length - 1);
    this.paintActive();
  }

  /** The chip and the clip panel, which decide together who names the clip. */
  private paintStageChrome(): void {
    const unseen = this.paintPanel();
    this.paintChip(unseen);
  }

  private paintChip(clip?: string): void {
    const chip = this.chipEl;
    if (!chip) return;
    chip.empty();
    chip.toggleClass("is-visible", this.stage !== null);
    if (this.stage) chip.createSpan({ text: stageChip(this.stage.title, clip) });
  }


  /** Tab: the stage steps itself (the review), or the panel steps through the stage's subject. */
  private stepStage(delta: 1 | -1): void {
    const stage = this.stage;
    if (!stage) return;
    if (stage.step) {
      stage.step(delta);
    } else {
      const count = stage.subject?.length ?? 0;
      if (count < 2) return;
      this.subjectIndex = (this.subjectIndex + delta + count) % count;
    }
    // A new clip is a new list: the cursor starts on its first row.
    this.active = 0;
    this.render();
    this.input?.focus({ preventScroll: true });
  }

  /**
   * The clip panel for a stage with a subject, when the pane has room for it.
   * Returns the clip's title when there is a clip the panel cannot show, so
   * the chip can name it instead.
   */
  private paintPanel(): string | undefined {
    const clipPanel = this.clipPanel;
    const panel = this.panel;
    if (!clipPanel || !panel) return undefined;
    const stage = this.stage;
    const subject = stage?.subject ?? [];
    if (!stage || subject.length === 0) {
      panel.toggleClass("has-clip-panel", false);
      clipPanel.hide();
      return undefined;
    }
    if (this.subjectIndex >= subject.length) this.subjectIndex = 0;
    const path = subject[this.subjectIndex];
    const byPath = new Map(this.handlers.clippings().map((record) => [record.path, record]));
    const record = byPath.get(path);
    const layout = panelLayout(this.width);
    panel.toggleClass("has-clip-panel", layout !== null);
    if (!layout) {
      clipPanel.hide();
      return record?.title ?? path;
    }
    this.container.setCssProps({
      "--pg-pair-panel": `${layout.panel}px`,
      "--pg-pair-palette": `${layout.palette}px`,
    });
    let badge = stage.position ?? "";
    if (!stage.position && subject.length > 1) {
      const summary = subjectSummary(subject, (p) => byPath.get(p));
      badge = `${this.subjectIndex + 1} of ${subject.length} · ${summary.labelled} already labelled`;
    }
    clipPanel.show({
      path,
      title: record?.title ?? path,
      labels: record?.categories ?? [],
      adding: stage.adding ?? [],
      badge,
      canStep: stage.step !== undefined || subject.length > 1,
    });
    return undefined;
  }

  private paintRow(list: HTMLElement, row: PaletteRow): HTMLElement {
    if (row.divider && list.childElementCount > 0) list.createDiv({ cls: "pg-menu-divider" });
    const el = list.createDiv({ cls: "pg-palette-item" });
    if (row.destructive) el.addClass("is-destructive");

    const icon = el.createDiv({ cls: "pg-palette-icon" });
    const thumb = row.clipping ? this.handlers.preview(row.clipping) : "";
    if (thumb) {
      icon.addClass("is-thumb");
      const image = icon.createEl("img");
      image.loading = "lazy";
      image.decoding = "async";
      image.src = thumb;
    } else if (row.swatch) {
      paintColorDot(icon, row.swatch);
    } else if (row.icon) {
      // Blank is meaningful in a list that has icons: an unticked row still
      // needs its gutter, or the labels jump sideways as values are toggled.
      // A list where no row has one drops it instead, see render().
      setIcon(icon, row.icon);
    }

    paintLabel(el.createDiv({ cls: "pg-palette-label" }), row.label, row.ranges);

    // The trailing slot holds a count, a shortcut, or a mark. Never both.
    const detail = el.createDiv({ cls: "pg-palette-detail" });
    if (row.detailIcon) {
      detail.addClass("is-marked");
      setIcon(detail, row.detailIcon);
    } else {
      detail.setText(row.detail ?? "");
    }

    if (row.command?.stage) {
      const arrow = el.createDiv({ cls: "pg-palette-arrow" });
      setIcon(arrow, "arrow-right");
    }

    el.onmouseenter = () => {
      if (!this.hoverArmed) return;
      this.hover(el);
    };
    el.onclick = (event: MouseEvent) => {
      event.stopPropagation();
      this.choose(row);
    };

    return el;
  }

  private paintActive(scroll = true): void {
    this.rowEls.forEach((el, index) => el.toggleClass("is-active", index === this.active));
    if (scroll) this.scrollRowIntoView(this.rowEls[this.active]);
  }

  /**
   * Scrolls the list, and only the list.
   *
   * scrollIntoView walks up and scrolls every scrollable ancestor on the
   * way, and the view container is one of them even at overflow: hidden,
   * which is programmatically scrollable all the same. Arrowing to the last
   * row therefore dragged the whole pane down, taking the wall and the
   * panel handle with it, and it stayed there after the palette closed.
   */
  private scrollRowIntoView(row: HTMLElement | undefined): void {
    scrollRowIntoList(this.listEl, row);
  }
}

/** Writes a label with its matched runs marked, for the search highlight. */
export function paintLabel(el: HTMLElement, label: string, ranges: MatchRange[]): void {
  if (ranges.length === 0) {
    el.setText(label);
    return;
  }

  let cursor = 0;
  for (const range of ranges) {
    if (range.start > cursor) el.createSpan({ text: label.slice(cursor, range.start) });
    el.createSpan({ cls: "pg-palette-mark", text: label.slice(range.start, range.end) });
    cursor = range.end;
  }
  if (cursor < label.length) el.createSpan({ text: label.slice(cursor) });
}

export function hint(foot: HTMLElement, key: string, text: string): void {
  const item = foot.createDiv({ cls: "pg-palette-hint" });
  item.createSpan({ cls: "pg-palette-key", text: key });
  item.createSpan({ text });
}
