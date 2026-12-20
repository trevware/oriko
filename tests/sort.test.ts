import { describe, expect, it } from "vitest";
import {
  GRID_NAME_LIMIT,
  SORT_MEDIA_TEXT_LIMIT,
  addPendingGrid,
  checkSort,
  isSortable,
  matchSorts,
  movedSummary,
  sortJob,
  sortSetup,
  sortTargets,
  sortablePaths,
} from "../src/core/sort";
import type { GridRegistry } from "../src/core/sort";
import { SORT_SCHEMA, sortMessage, sortText, sortsFrom } from "../src/core/sort-engine";
import type { RawSort, SortJob, SortSetup } from "../src/core/sort-engine";
import type { FolderSpace } from "../src/core/folders";
import type { ClippingRecord } from "../src/core/scan";

const record = (path: string, over: Partial<ClippingRecord> = {}): ClippingRecord => ({
  path,
  title: path,
  source: "",
  description: "",
  categories: [],
  status: "unread",
  created: "",
  cover: "",
  grid: "",
  folder: "",
  media: [],
  haystack: "",
  properties: {},
  ...over,
});

const folder = (name: string, grid: string): FolderSpace => ({ name, icon: "folder", grid, width: 1 });

const REGISTRY: GridRegistry = {
  home: "Inbox",
  grids: [
    { name: "Travel", icon: "plane" },
    { name: "Manga", icon: "book-open" },
    { name: "iOS Design", icon: "star", rules: { categories: ["ios", "design"] } },
  ],
  folders: [folder("Japan", "Travel"), folder("Vietnam", "Travel"), folder("Later", "")],
};

const ICONS = ["layout-grid", "star", "plane", "utensils"];

const raw = (over: Partial<RawSort> = {}): RawSort => ({ id: 0, grid: "", folder: "", new_grid: "", icon: "", ...over });

describe("which clips Sort may move", () => {
  it("takes clips loose in home: no key, the home name, or a grid nobody answers to", () => {
    expect(isSortable(record("a"), REGISTRY)).toBe(true);
    expect(isSortable(record("b", { grid: "Inbox" }), REGISTRY)).toBe(true);
    expect(isSortable(record("c", { grid: "Deleted grid" }), REGISTRY)).toBe(true);
  });

  it("leaves clips on a grid, including one named after a smart view", () => {
    expect(isSortable(record("a", { grid: "Travel" }), REGISTRY)).toBe(false);
    expect(isSortable(record("b", { grid: "iOS Design" }), REGISTRY)).toBe(false);
  });

  it("leaves clips filed in one of home's folders, but not in a folder that doesn't exist", () => {
    expect(isSortable(record("a", { folder: "Later" }), REGISTRY)).toBe(false);
    expect(isSortable(record("b", { folder: "Gone" }), REGISTRY)).toBe(true);
    // Japan is Travel's folder, not home's, so on home it is no place at all.
    expect(isSortable(record("c", { folder: "Japan" }), REGISTRY)).toBe(true);
  });

  it("counts a smart view's clips as unsorted: a view shows them, it doesn't hold them", () => {
    const shown = record("a", { categories: ["ios", "design"] });
    expect(sortablePaths([shown, record("b", { grid: "Manga" })], REGISTRY)).toEqual(["a"]);
  });

  it("files only onto grids filled by hand", () => {
    expect(sortTargets(REGISTRY).map((grid) => grid.name)).toEqual(["Travel", "Manga"]);
  });
});

describe("how the grids are shown to Claude", () => {
  const caption = (text: string) => ({ caption: [text] });
  const records = [
    record("t1", { grid: "Travel", born: 1, categories: ["travel", "food"], properties: caption("Old street food.") }),
    record("t2", { grid: "Travel", born: 3, categories: ["travel"], properties: caption("A beach at dawn.") }),
    record("t3", { grid: "Travel", born: 2, title: "Untitled", source: "https://www.instagram.com/p/1", categories: ["travel", "japan"] }),
    record("t4", { grid: "Travel", folder: "Japan", born: 4, categories: ["japan"], properties: caption("A shrine gate.") }),
    record("m1", { grid: "Manga", born: 5, categories: ["manga"], properties: caption("A manga page.") }),
    record("loose", { properties: caption("Not on any grid.") }),
  ];
  const setup = sortSetup(records, REGISTRY, ICONS, ["Recipes"]);

  it("lists the hand-filled grids in their stored order, with their counts", () => {
    expect(setup.destinations.map((d) => [d.name, d.count])).toEqual([
      ["Travel", 4],
      ["Manga", 1],
    ]);
  });

  it("shows a grid's own loose clips first, described before undescribed, newest first", () => {
    expect(setup.destinations[0].examples).toEqual([
      "A beach at dawn.",
      "Old street food.",
      "Untitled (instagram.com)",
      "A shrine gate.",
    ]);
  });

  it("shows each folder by its own clips", () => {
    expect(setup.destinations[0].folders).toEqual([
      { name: "Japan", examples: ["A shrine gate."] },
      { name: "Vietnam", examples: [] },
    ]);
  });

  it("names the labels a grid's clips share, leaving out ones only one clip carries", () => {
    expect(setup.destinations[0].labels).toEqual(["travel", "japan"]);
    // A grid of one has nothing to compare against, so its labels stand.
    expect(setup.destinations[1].labels).toEqual(["manga"]);
  });

  it("holds back home's name and every smart view's from new grids, and passes on earlier suggestions", () => {
    expect(setup.taken).toEqual(["Inbox", "iOS Design"]);
    expect(setup.suggested).toEqual(["Recipes"]);
    expect(setup.icons).toBe(ICONS);
  });
});

describe("a clip as a sort batch carries it", () => {
  it("takes what Describe wrote, cutting the media text short", () => {
    const job = sortJob(
      record("a", {
        title: "Ramen",
        source: "https://www.youtube.com/watch?v=1",
        categories: ["food"],
        properties: { caption: ["A bowl of ramen."], media_text: ["x".repeat(SORT_MEDIA_TEXT_LIMIT + 50)] },
      }),
      3
    );
    expect(job).toMatchObject({ id: 3, path: "a", title: "Ramen", domain: "youtube.com", categories: ["food"], caption: "A bowl of ramen." });
    expect(job.mediaText.length).toBe(SORT_MEDIA_TEXT_LIMIT);
  });
});

describe("checking an answer", () => {
  const check = (over: Partial<RawSort>) => checkSort(raw(over), "a", REGISTRY, ICONS);

  it("files onto a grid named any case, spelled as the registry spells it", () => {
    expect(check({ grid: "travel" })).toEqual({ path: "a", grid: "Travel", folder: "", proposal: null });
    expect(check({ grid: '"Manga"' }).grid).toBe("Manga");
  });

  it("files into a folder only when it is on the chosen grid", () => {
    expect(check({ grid: "Travel", folder: "japan" }).folder).toBe("Japan");
    expect(check({ grid: "Manga", folder: "Japan" })).toMatchObject({ grid: "Manga", folder: "" });
  });

  it("leaves the clip in home for a grid that isn't there, or isn't one to file onto", () => {
    expect(check({ grid: "Recipes" })).toEqual({ path: "a", grid: null, folder: "", proposal: null });
    expect(check({ grid: "iOS Design" }).grid).toBeNull();
    expect(check({ grid: "Inbox" }).grid).toBeNull();
  });

  it("ignores a new grid when an existing one was chosen", () => {
    expect(check({ grid: "Travel", new_grid: "Recipes", icon: "utensils" }).proposal).toBeNull();
  });

  it("suggests a new grid, with its icon when it is one on offer", () => {
    expect(check({ new_grid: "Recipes", icon: "utensils" }).proposal).toEqual({ name: "Recipes", icon: "utensils" });
    expect(check({ new_grid: "Recipes", icon: "not-an-icon" }).proposal).toEqual({ name: "Recipes", icon: "layout-grid" });
  });

  it("turns a new grid that is an existing one, near enough, into a move", () => {
    expect(check({ new_grid: "Travels" })).toEqual({ path: "a", grid: "Travel", folder: "", proposal: null });
  });

  it("drops a new grid that would take home's name or a smart view's", () => {
    expect(check({ new_grid: "inbox" }).proposal).toBeNull();
    expect(check({ new_grid: "iOS-Design" }).proposal).toBeNull();
  });

  it("keeps a suggested name to a sensible length", () => {
    expect(check({ new_grid: "A".repeat(80) }).proposal?.name.length).toBe(GRID_NAME_LIMIT);
  });
});

describe("pairing answers with clips", () => {
  it("sends a clip with no answer back for a retry", () => {
    const jobs = [{ id: 0 }, { id: 1 }, { id: 2 }];
    const { matched, missing } = matchSorts(jobs, [raw({ id: 2, grid: "Travel" }), raw({ id: 0 })]);
    expect(matched.map(([job]) => job.id)).toEqual([0, 2]);
    expect(missing).toEqual([{ id: 1 }]);
  });
});

describe("suggested grids waiting for review", () => {
  it("gathers names that mean the same grid under the first spelling", () => {
    let grids = addPendingGrid([], "a", { name: "Recipe", icon: "utensils" });
    grids = addPendingGrid(grids, "b", { name: "recipes", icon: "star" });
    expect(grids).toEqual([{ name: "Recipe", icon: "utensils", paths: ["a", "b"] }]);
  });

  it("keeps one suggestion per clip, the newest", () => {
    let grids = addPendingGrid([], "a", { name: "Recipes", icon: "utensils" });
    grids = addPendingGrid(grids, "a", { name: "Desserts", icon: "cake" });
    expect(grids).toEqual([{ name: "Desserts", icon: "cake", paths: ["a"] }]);
  });
});

describe("a run's moves for its closing line", () => {
  it("puts the grid with the most moves first", () => {
    const moves = new Map([
      ["Manga", 2],
      ["Travel", 5],
      ["Gaming", 2],
    ]);
    expect(movedSummary(moves)).toEqual([
      ["Travel", 5],
      ["Gaming", 2],
      ["Manga", 2],
    ]);
  });
});

describe("the sort batch", () => {
  const setup: SortSetup = {
    destinations: [
      {
        name: "Travel",
        count: 2,
        labels: ["travel", "japan"],
        examples: ["A beach at dawn."],
        folders: [{ name: "Japan", examples: ["A shrine gate."] }],
      },
    ],
    taken: ["Inbox", "iOS Design"],
    icons: ICONS,
    suggested: ["Recipes"],
  };
  const job: SortJob = {
    id: 0,
    path: "Clippings/a.md",
    title: "Ramen",
    domain: "youtube.com",
    categories: ["food"],
    caption: "A bowl of ramen.",
    mediaText: "",
  };

  it("shows each grid by its labels and clips, then the clippings, then the rules", () => {
    const text = sortText([job], setup);
    expect(text).toContain('Grid "Travel" (2 clippings)');
    expect(text).toContain("Common labels: travel, japan");
    expect(text).toContain("- A beach at dawn.");
    expect(text).toContain('Folder "Japan"');
    expect(text).toContain("Clipping 0:\nTitle: Ramen\nSource: youtube.com\nLabels: food\nCaption: A bowl of ramen.");
    expect(text).toContain('"Inbox", "iOS Design"');
    expect(text).toContain('New grids already suggested for other clippings: "Recipes"');
    expect(text.indexOf("The grids:")).toBeLessThan(text.indexOf("Clipping 0:"));
  });

  it("never sends the note's path", () => {
    expect(sortText([job], setup)).not.toContain("Clippings/a.md");
  });

  it("says so when there are no grids and leaves out an empty suggestion line", () => {
    const text = sortText([job], { ...setup, destinations: [], suggested: [] });
    expect(text).toContain("There are no grids yet.");
    expect(text).not.toContain("already suggested");
  });

  it("goes to Claude Code as one stream-json user message", () => {
    const line = sortMessage([job], setup);
    expect(line.endsWith("\n")).toBe(true);
    const message = JSON.parse(line) as { type: string; message: { role: string; content: Array<{ type: string }> } };
    expect(message.type).toBe("user");
    expect(message.message.content).toHaveLength(1);
    expect(message.message.content[0].type).toBe("text");
  });

  it("asks for a closed answer", () => {
    expect(SORT_SCHEMA.additionalProperties).toBe(false);
    expect(SORT_SCHEMA.properties.items.items.additionalProperties).toBe(false);
  });

  it("reads an answer, trimming what it gives and numbering a lone item 0", () => {
    expect(sortsFrom({ items: [{ id: 4, grid: " Travel ", folder: "", new_grid: "", icon: "" }, "junk"] })).toEqual([
      { id: 4, grid: "Travel", folder: "", new_grid: "", icon: "" },
    ]);
    expect(sortsFrom({ grid: "Manga" })).toEqual([{ id: 0, grid: "Manga", folder: "", new_grid: "", icon: "" }]);
  });
});
