import { setIcon } from "obsidian";
import type { EmptyAction, EmptyWall } from "./core/empty-wall";

/**
 * The empty state over the wall: the grid's icon, a title, one line and one
 * button, centred over the viewport and still while the canvas pans. What it
 * says is decided in core/empty-wall.ts; this only draws it.
 */
export class EmptyWallPanel {
  private root: HTMLElement;
  private icon: HTMLElement;
  private title: HTMLElement;
  private body: HTMLElement;
  private button: HTMLButtonElement;
  private buttonIcon: HTMLElement;
  private buttonLabel: HTMLElement;
  private action: EmptyAction | null = null;
  /** What is drawn now, so a repaint with nothing new touches no DOM. */
  private drawn = "";

  constructor(container: HTMLElement, onAction: (action: EmptyAction) => void) {
    this.root = container.createDiv({ cls: "pg-empty-wall is-hidden" });
    const card = this.root.createDiv({ cls: "pg-empty-card" });
    this.icon = card.createDiv({ cls: "pg-empty-icon" });
    this.title = card.createDiv({ cls: "pg-empty-title" });
    this.body = card.createDiv({ cls: "pg-empty-body" });
    this.button = card.createEl("button", { cls: "pg-empty-action" });
    this.buttonIcon = this.button.createSpan({ cls: "pg-empty-action-icon" });
    this.buttonLabel = this.button.createSpan();
    this.button.addEventListener("click", () => {
      if (this.action) onAction(this.action);
    });
  }

  show(state: EmptyWall | null): void {
    const key = state ? JSON.stringify(state) : "";
    if (key === this.drawn) return;
    this.drawn = key;
    if (!state) {
      this.action = null;
      this.root.addClass("is-hidden");
      return;
    }
    this.action = state.action.id;
    this.icon.empty();
    setIcon(this.icon, state.icon);
    this.title.setText(state.title);
    this.body.setText(state.body);
    this.buttonIcon.empty();
    setIcon(this.buttonIcon, state.action.icon);
    this.buttonLabel.setText(state.action.label);
    this.root.removeClass("is-hidden");
  }

  destroy(): void {
    this.root.remove();
  }
}
