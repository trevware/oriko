import { AbstractInputSuggest, App, Platform, PluginSettingTab, Setting } from "obsidian";
import type { SettingDefinitionItem } from "obsidian";
import { slotCandidates, surveyProperties } from "./core/facet-catalog";
import { facetLabel } from "./core/filter";
import type { PlusStatus } from "./plus-engine";
import { PLUS_CHECKOUT, PLUS_LAUNCHED, PLUS_PAGE, LICENSE_SECRET, looksLikeKey, usageLine } from "./core/plus-engine";
import { API_KEY_SECRET } from "./core/engines";
import type { EngineKind } from "./core/engines";
import { isCardMode } from "./core/settings";
import { hostEnv } from "./convert";
import { OrikoView, VIEW_TYPE_GRID } from "./view";
import type OrikoPlugin from "./main";

/**
 * Type-ahead over the property names already in the vault.
 *
 * Obsidian's own suggester rather than a <datalist>: that is drawn by Chromium
 * and takes no styling at all, so it lands on the settings pane as a black box
 * in a bold serif stack, matching neither the theme nor anything else on the
 * page. This renders in the same popover the file and folder suggesters use.
 */
class PropertySuggest extends AbstractInputSuggest<string> {
  constructor(
    app: App,
    input: HTMLInputElement,
    private options: string[],
    private pick: (key: string) => void
  ) {
    super(app, input);
  }

  protected getSuggestions(query: string): string[] {
    const wanted = query.trim().toLowerCase();
    if (!wanted) return this.options;
    return this.options.filter((key) => key.toLowerCase().includes(wanted));
  }

  renderSuggestion(value: string, el: HTMLElement): void {
    el.setText(value);
  }

  selectSuggestion(value: string): void {
    this.setValue(value);
    this.close();
    this.pick(value);
  }
}

export class OrikoSettingTab extends PluginSettingTab {
  constructor(app: App, private plugin: OrikoPlugin) {
    super(app, plugin);
  }

  /**
   * Saves, repaints any open wall so a new facet appears without a reload,
   * and redraws this tab so a property moves between the enabled list and the
   * one below it.
   */
  private async commitFilterProperties(properties: string[]): Promise<void> {
    this.plugin.settings.filterProperties = properties;
    await this.plugin.saveSettings();
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_GRID)) {
      if (leaf.view instanceof OrikoView) leaf.view.refreshFacets();
    }
    this.update();
  }

  /** Same shape as above: every open wall redraws its badges in place. */
  private async commitTileSlot(key: "tileDate" | "tileProperty", value: string): Promise<void> {
    this.plugin.settings[key] = value;
    await this.plugin.saveSettings();
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_GRID)) {
      if (leaf.view instanceof OrikoView) leaf.view.refreshTileProperties();
    }
  }


  /**
   * Which properties a dropdown offers. Dates and everything else are
   * separated by what the vault actually holds under each key, the same
   * test the filter menu uses to decide a facet is a date. The current
   * choice is always listed, so a key that has since left the vault still
   * shows as chosen rather than silently reading as None.
   */
  private slotOptions(dates: boolean, current: string): Record<string, string> {
    const keys = slotCandidates(this.plugin.index.records(), dates, current);
    const options: Record<string, string> = { "": "None" };
    for (const key of keys) options[key] = facetLabel(key);
    return options;
  }

  private paintFilterProperties(containerEl: HTMLElement): void {
    this.paintPropertyList(containerEl, {
      enabled: this.plugin.settings.filterProperties,
      intro: "What the filter menu offers, alongside media type and source.",
      empty: "None. The menu still offers Media type and Source.",
      commit: (keys) => this.commitFilterProperties(keys),
    });
  }

  /**
   * A list of property names as chips, with a type-ahead to add one. Shared
   * by the filter list and the tile list, which are the same control over
   * two settings.
   */
  private paintPropertyList(
    containerEl: HTMLElement,
    spec: {
      enabled: string[];
      intro: string;
      empty: string;
      commit: (keys: string[]) => Promise<void>;
    }
  ): void {
    const enabled = spec.enabled;

    containerEl.createEl("p", {
      cls: "setting-item-description",
      text: spec.intro,
    });

    // Chips rather than a settings row each. One row per property put a
    // full-height card on screen for every key in the vault, which is a wall
    // of thirteen cards to express a list of two words.
    const chips = containerEl.createDiv({ cls: "pg-props" });
    for (const key of enabled) {
      const chip = chips.createSpan({ cls: "pg-prop" });
      chip.createSpan({ text: facetLabel(key) });
      const remove = chip.createEl("button", { cls: "pg-prop-remove", text: "\u00d7" });
      remove.setAttribute("aria-label", `Remove ${facetLabel(key)}`);
      remove.onclick = () => void spec.commit(enabled.filter((k) => k !== key));
    }
    if (enabled.length === 0) {
      chips.createSpan({ cls: "pg-props-empty", text: spec.empty });
    }

    // Suggested first, so type-ahead puts the properties worth filtering by at
    // the top of the list. The counts behind that ranking are not shown: they
    // are how the order is decided, not something to read.
    const available = surveyProperties(this.plugin.index.records())
      .filter((stat) => !enabled.includes(stat.key))
      .map((stat) => stat.key);

    // Set while the text control is built, so the Add button beside it can
    // commit the same value the Enter key does.
    let addTyped: (() => void) | null = null;

    new Setting(containerEl)
      .setName("Add a property")
      .setDesc("Suggestions come from your clippings. Any name works.")
      .addText((text) => {
        text.setPlaceholder("Property name");

        // One shot: commit re-renders the tab and rebuilds these closures, so
        // a suggester pick and the Enter key both landing would otherwise add
        // against a list that is already stale.
        let done = false;
        const add = (key: string): void => {
          const name = key.trim();
          if (done || !name || enabled.includes(name)) return;
          done = true;
          void spec.commit([...enabled, name]);
        };

        new PropertySuggest(this.app, text.inputEl, available, add);

        text.inputEl.onkeydown = (event: KeyboardEvent) => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          add(text.getValue());
        };
        addTyped = () => add(text.getValue());
      })
      .addButton((button) => button.setButtonText("Add").onClick(() => addTyped?.()));
  }

  /**
   * The whole tab, declaratively, so every setting is reachable from
   * Obsidian's settings search. Values flow through getControlValue and
   * setControlValue below, which is where the byte-to-megabyte translation
   * and the folder-change side effects live.
   */
  getSettingDefinitions(): SettingDefinitionItem[] {
    // Desktop only, like Describe itself: on a phone the heading would stand over nothing.
    const describe: SettingDefinitionItem[] = Platform.isDesktopApp
      ? [
          {
            type: "group",
            heading: "Describe",
            // Tagged NEW for the releases that brought it to the selection bar
            // and to new clippings; drop the class once that is old news.
            cls: "pg-settings-new",
            items: [
              {
                name: "Describe clippings",
                desc: "Labels clippings with Claude, from ⌘K, the selection bar or the right-click menu.",
                aliases: ["claude", "ai", "caption", "labels"],
                control: { type: "toggle", key: "describeEnabled" },
              },
              {
                name: "Describe new clippings",
                desc: "Describes each clipping you make as the last step of clipping it, while the wall is open. Clips from your phone are described once they sync in with their pictures. Clippings already on your wall wait for Describe uncategorized.",
                aliases: ["automatic", "auto", "on clip"],
                visible: () => this.describing(),
                control: { type: "toggle", key: "describeNew" },
              },
              {
                name: "Sort into grids after describing",
                desc: `Moves each clipping Describe labels from ${this.plugin.settings.homeGridName} onto the grid it fits. New grids it suggests wait for you in the review. Sort ${this.plugin.settings.homeGridName} into grids in ⌘K sorts what's already there.`,
                aliases: ["sort", "auto sort", "organize", "file", "grids"],
                visible: () => this.describing(),
                control: { type: "toggle", key: "describeSort" },
              },
              {
                name: "Describe engine",
                desc: this.offersPlus() ? "Your own Claude, or Power-Up." : "Runs on your own Claude.",
                visible: () => this.describing(),
                control: {
                  type: "dropdown",
                  key: "describeEngine",
                  options: this.engineOptions(),
                },
              },
              {
                name: "Claude Code path",
                desc: "Leave it empty to use the usual install location.",
                visible: () => this.describing("claude-code"),
                control: { type: "text", key: "claudePath" },
              },
              {
                name: "Use my Claude login",
                desc: "Bill your Claude plan, not the ANTHROPIC_API_KEY Obsidian started with.",
                visible: () => this.describing("claude-code") && Boolean(hostEnv().env.ANTHROPIC_API_KEY),
                control: { type: "toggle", key: "describePreferLogin" },
              },
              {
                name: "Anthropic API key",
                desc: "A key from the Claude Console, kept in Obsidian's keychain.",
                visible: () => this.describing("api-key"),
                render: (setting) => {
                  // Pasted straight into the keychain, under Oriko's own name, so
                  // there is nothing to name first and nothing lands in data.json.
                  setting.addText((text) => {
                    text.inputEl.type = "password";
                    text
                      .setPlaceholder("Paste your key")
                      .setValue(this.app.secretStorage.getSecret(API_KEY_SECRET) ?? "")
                      .onChange((value) => this.app.secretStorage.setSecret(API_KEY_SECRET, value.trim()));
                  });
                },
              },
              {
                name: "License key",
                desc: "From your Power-Up receipt, kept in Obsidian's keychain.",
                visible: () => this.describing("oriko-plus"),
                render: (setting) => {
                  setting.addText((text) => {
                    text.inputEl.type = "password";
                    text
                      .setPlaceholder("Paste your key")
                      .setValue(this.app.secretStorage.getSecret(LICENSE_SECRET) ?? "")
                      .onChange((value) => {
                        this.app.secretStorage.setSecret(LICENSE_SECRET, value.trim());
                        this.schedulePlusCheck();
                      });
                  });
                },
              },
              {
                name: "Subscription",
                visible: () => this.describing("oriko-plus"),
                render: (setting) => {
                  this.plusSetting = setting;
                  void this.paintPlusStatus(setting);
                },
              },
            ],
          },
        ]
      : [];
    // Desktop only, like Revisit itself: the clip needs the room beside the palette.
    const revisit: SettingDefinitionItem[] = Platform.isDesktopApp
      ? [
          {
            type: "group",
            heading: "Revisit",
            items: [
              {
                name: "Forgotten clips",
                desc: "What happens to the clips you forget once you finish a Revisit. Archived clips stay on the wall with their status set to archived, and Revisit stops showing them.",
                aliases: ["serendipity", "forget", "trash", "archive", "declutter"],
                control: {
                  type: "dropdown",
                  key: "revisitForget",
                  options: { trash: "Move to trash", archive: "Mark as archived" },
                },
              },
            ],
          },
        ]
      : [];
    return [
      ...describe,
      ...revisit,
      {
        type: "group",
        heading: "Clippings",
        items: [
          {
            name: "Clippings folder",
            desc: "Every note in this folder shows up on the wall.",
            control: { type: "folder", key: "clippingsFolder", defaultValue: "Clippings" },
          },
          {
            name: "Attachment folder",
            desc: "Where the downloaded copies of pictures and video go.",
            control: {
              type: "folder",
              key: "attachmentFolder",
              defaultValue: "Attachments/Clippings",
            },
          },
          {
            name: "Add new clippings automatically",
            desc: "New clippings turn up on the wall as they are saved. With this off, they wait for a relaunch or the Rescan clippings folder command.",
            control: { type: "toggle", key: "watchClippings" },
          },
          {
            name: "Shared clips go to",
            desc: "Where a link shared from another app lands. Anything you clip on the wall goes to the grid you are on.",
            control: {
              type: "dropdown",
              key: "sharedClipTarget",
              options: {
                "last-opened": "Last opened grid",
                home: `${this.plugin.settings.homeGridName} (home)`,
                ask: "Ask each time",
              },
            },
          },
        ],
      },
      {
        type: "group",
        heading: "Wall",
        items: [
          {
            name: "Autoplay videos",
            desc: "Video tiles play while they are on screen. A wall of them uses a lot of memory, and Reduce Motion always wins.",
            control: { type: "toggle", key: "autoplayVideo" },
          },
          {
            name: "Open videos muted",
            desc: "Videos you open start without sound. Unmute one and the next clips you step to keep the sound until you close the viewer.",
            aliases: ["mute", "sound", "audio", "volume"],
            control: { type: "toggle", key: "openMuted" },
          },
        ],
      },
      {
        type: "group",
        heading: "Downloads",
        items: [
          {
            name: "Download media automatically",
            desc: "Keeps a copy of every picture and video, so a clipping still works once the page it came from goes dark. Happens quietly as clippings arrive.",
            control: { type: "toggle", key: "archiveOnCreate" },
          },
          {
            name: "Use community media resolvers",
            desc: "X and Instagram never hand out their video links, so getting the video means asking a community mirror (fxtwitter, kkinstagram) and sending it your link. With this off, those posts fall back to the site's own poster image.",
            control: { type: "toggle", key: "useResolvers" },
          },
          {
            name: "Maximum file size (MB)",
            desc: "Skip downloads larger than this.",
            control: { type: "number", key: "maxSizeMb" },
          },
          {
            name: "Preview width (px)",
            desc: "How wide the stills made from videos and GIFs come out.",
            control: { type: "number", key: "thumbnailWidth" },
          },
          {
            name: "yt-dlp path",
            desc: "Where yt-dlp lives, which is what fetches a post's own video. Leave it empty to use the usual install locations (PATH, Homebrew, winget, scoop, chocolatey, ~/.local/bin).",
            control: { type: "text", key: "ytdlpPath" },
          },
          {
            name: "ffmpeg path",
            desc: "Where ffmpeg lives, which makes previews for anything Obsidian cannot play. Leave it empty to use the usual install locations.",
            control: { type: "text", key: "ffmpegPath" },
          },
        ],
      },
      {
        type: "group",
        heading: "Grids",
        items: [
          {
            name: "Grid settings apply to",
            desc: "Whether every wall looks the same, or each grid keeps its own tile size, corners, filter properties and autoplay. Per grid, you set those from Grid settings on the wall, and anything a grid has not set follows what is here.",
            aliases: ["per grid", "scope", "shared", "look"],
            control: {
              type: "dropdown",
              key: "gridLookScope",
              options: {
                all: "All grids",
                grid: "Per grid",
              },
            },
          },
        ],
      },
      {
        type: "group",
        heading: "Show on tiles",
        items: [
          {
            name: "Top corner",
            desc: "A date, shown as how long ago when you hover a tile.",
            aliases: ["badges", "hover", "date"],
            render: (setting) => {
              setting.addDropdown((dropdown) =>
                dropdown
                  .addOptions(this.slotOptions(true, this.plugin.settings.tileDate))
                  .setValue(this.plugin.settings.tileDate)
                  .onChange((value) => void this.commitTileSlot("tileDate", value))
              );
            },
          },
          {
            name: "Bottom corner",
            desc: "Any other property, its values in one pill. Anything too long ticks across while you hover.",
            aliases: ["badges", "hover", "tags"],
            render: (setting) => {
              setting.addDropdown((dropdown) =>
                dropdown
                  .addOptions(this.slotOptions(false, this.plugin.settings.tileProperty))
                  .setValue(this.plugin.settings.tileProperty)
                  .onChange((value) => void this.commitTileSlot("tileProperty", value))
              );
            },
          },
        ],
      },
      {
        type: "group",
        heading: "Site cards",
        items: [
          {
            name: "Steam store pages",
            desc: "A game's name, genres and price in a band under its picture, the band only while you hover, or a plain tile. Never show also opens the clipping without its store page. Phones have no hover, so there Show on hover keeps the band out of sight.",
            aliases: ["steam", "games", "price", "card", "band"],
            control: {
              type: "dropdown",
              key: "steamCards",
              options: { always: "Always show", hover: "Show on hover", never: "Never show" },
            },
          },
          {
            name: "X posts",
            desc: "Who posted it and the start of what they said, in a band under the picture, only while you hover, or a plain tile. The avatar and likes come from fxtwitter, so they need Use community media resolvers on.",
            aliases: ["x", "twitter", "posts", "author", "card", "band"],
            control: {
              type: "dropdown",
              key: "xCards",
              options: { always: "Always show", hover: "Show on hover", never: "Never show" },
            },
          },
          {
            name: "Instagram posts",
            desc: "Who posted it, the likes and the start of the caption, in a band under the picture, only while you hover, or a plain tile. The avatar and today's likes come from Instagram, so they need Use community media resolvers on.",
            aliases: ["instagram", "reels", "posts", "author", "card", "band"],
            control: {
              type: "dropdown",
              key: "instagramCards",
              options: { always: "Always show", hover: "Show on hover", never: "Never show" },
            },
          },
          {
            name: "Threads posts",
            desc: "Who posted it, the likes and the start of what they said, in a band under the picture, only while you hover, or a plain tile. The avatar and likes come from Threads, so they need Use community media resolvers on.",
            aliases: ["threads", "posts", "author", "card", "band"],
            control: {
              type: "dropdown",
              key: "threadsCards",
              options: { always: "Always show", hover: "Show on hover", never: "Never show" },
            },
          },
          {
            name: "YouTube videos",
            desc: "The channel, the views and the length over the video's title, in a band under the picture, only while you hover, or a plain tile. The channel's avatar, the views and the length come from YouTube, so they need Use community media resolvers on.",
            aliases: ["youtube", "videos", "channel", "views", "card", "band"],
            control: {
              type: "dropdown",
              key: "youtubeCards",
              options: { always: "Always show", hover: "Show on hover", never: "Never show" },
            },
          },
        ],
      },
      {
        type: "group",
        heading: "Filter properties",
        items: [
          {
            name: "Filter properties",
            aliases: ["facets"],
            render: (setting) => {
              const el = setting.settingEl;
              el.empty();
              el.addClass("pg-props-setting");
              this.paintFilterProperties(el);
            },
          },
        ],
      },
    ];
  }

  /** The Subscription row, repainted when a key is pasted. */
  private plusSetting: Setting | null = null;
  private plusTimer = 0;
  /** The last answer about the subscription, by key, so a redraw of this page doesn't ask the server again. */
  private plusKnown: { key: string; status: PlusStatus } | null = null;

  /**
   * The engines settings offer. Power-Up joins once it launches, or when
   * it is already the engine in force, so a tester's choice still shows; the
   * engine row's description follows the same rule.
   */
  private engineOptions(): Record<string, string> {
    const options: Record<string, string> = {
      "claude-code": "Claude Code on this computer",
      "api-key": "Anthropic API key",
    };
    if (this.offersPlus()) options["oriko-plus"] = "Power-Up";
    return options;
  }

  private offersPlus(): boolean {
    return PLUS_LAUNCHED || this.plugin.settings.describeEngine === "oriko-plus";
  }

  /**
   * Checks a pasted key once typing stops and the key is whole, so neither a
   * keystroke nor a half-typed key costs a call to the server.
   */
  private schedulePlusCheck(): void {
    window.clearTimeout(this.plusTimer);
    const key = this.plugin.plusLicense() ?? "";
    if (key && !looksLikeKey(key)) {
      this.plusSetting?.setDesc("That doesn't look like a whole license key yet.");
      return;
    }
    this.plusTimer = window.setTimeout(() => {
      this.plusKnown = null;
      if (this.plusSetting) void this.paintPlusStatus(this.plusSetting);
    }, 800);
  }

  hide(): void {
    window.clearTimeout(this.plusTimer);
    // Asked afresh next time the page opens.
    this.plusKnown = null;
    super.hide();
  }

  /**
   * The subscription as the server sees it. Asking activates this device too,
   * which is what pasting a key on it means.
   */
  private async paintPlusStatus(setting: Setting): Promise<void> {
    setting.controlEl.empty();
    if (!this.plugin.plusLicense()) {
      setting.setDesc(
        createFragment((desc) => {
          desc.appendText("$3 a month or $24 a year. Describe runs on Oriko's server, with nothing else to set up. ");
          desc.createEl("a", { text: "Learn more", href: PLUS_PAGE });
        })
      );
      if (PLUS_CHECKOUT) {
        setting.addButton((button) =>
          button.setButtonText("Subscribe").setCta().onClick(() => window.open(PLUS_CHECKOUT))
        );
      }
      return;
    }
    const key = this.plugin.plusLicense() ?? "";
    let status = this.plusKnown?.key === key ? this.plusKnown.status : null;
    if (!status) {
      setting.setDesc("Checking…");
      status = await this.plugin.plus.status();
      this.plusKnown = { key, status };
    }
    if (setting !== this.plusSetting) return;
    setting.setDesc(status.ok ? `Active. ${usageLine(status.usage)}.` : status.message);
    setting.addButton((button) =>
      button.setButtonText("Remove this device").onClick(async () => {
        button.setDisabled(true);
        const removed = await this.plugin.plus.deactivate();
        if (!removed) {
          setting.setDesc("Couldn't reach the server. Try again.");
          button.setDisabled(false);
          return;
        }
        // The key leaves this device too, or the next look at this page would
        // activate it again.
        this.app.secretStorage.setSecret(LICENSE_SECRET, "");
        this.plusKnown = null;
        this.update();
      })
    );
  }

  /** Whether Describe's own rows show: switched on, on desktop, and on the given engine if one is named. */
  private describing(engine?: EngineKind): boolean {
    if (!Platform.isDesktopApp || !this.plugin.settings.describeEnabled) return false;
    return engine === undefined || this.plugin.describeEngine() === engine;
  }

  getControlValue(key: string): unknown {
    if (key === "maxSizeMb") return Math.round(this.plugin.settings.maxBytes / 1048576);
    if (key === "describeEngine") return this.plugin.describeEngine();
    return (this.plugin.settings as unknown as Record<string, unknown>)[key];
  }

  setControlValue(key: string, value: unknown): void | Promise<void> {
    const settings = this.plugin.settings;
    switch (key) {
      case "clippingsFolder": {
        settings.clippingsFolder = String(value).trim() || "Clippings";
        return this.plugin.saveSettings().then(() => this.plugin.index.rebuild());
      }
      case "attachmentFolder": {
        settings.attachmentFolder = String(value).trim() || "Attachments/Clippings";
        break;
      }
      case "maxSizeMb": {
        const mb = Number(value);
        if (!Number.isFinite(mb) || mb <= 0) return;
        settings.maxBytes = Math.round(mb * 1048576);
        break;
      }
      case "thumbnailWidth": {
        const width = Number(value);
        if (!Number.isFinite(width) || width < 100) return;
        settings.thumbnailWidth = Math.round(width);
        break;
      }
      case "steamCards":
      case "xCards":
      case "instagramCards":
      case "threadsCards":
      case "youtubeCards": {
        settings[key] = isCardMode(value) ? value : "always";
        // Turning a card on asks the sites about anything not yet looked up.
        return this.plugin.saveSettings().then(() => this.plugin.scheduleLookups(0));
      }
      case "describeEnabled": {
        settings.describeEnabled = value === true;
        // The first time on, the engine in force is written down, so a later
        // install or removal of Claude Code never switches it behind the user.
        if (settings.describeEnabled && !settings.describeEngine) settings.describeEngine = this.plugin.describeEngine();
        return this.plugin.saveSettings().then(() => this.update());
      }
      case "describeEngine": {
        settings.describeEngine = value === "api-key" || value === "oriko-plus" ? value : "claude-code";
        return this.plugin.saveSettings().then(() => this.update());
      }
      case "revisitForget": {
        settings.revisitForget = value === "archive" ? "archive" : "trash";
        break;
      }
      case "gridLookScope": {
        settings.gridLookScope = value === "grid" ? "grid" : "all";
        // Nothing is cleared on the way out. A grid keeps what it was given,
        // unread, and has it back if the switch comes back: the switch is not
        // a door you can only walk through once. Saving is what redraws the
        // open walls, density, corners and autoplay together.
        break;
      }
      default:
        (settings as unknown as Record<string, unknown>)[key] = value;
    }
    return this.plugin.saveSettings();
  }
}
