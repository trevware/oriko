import { describe, expect, it } from "vitest";
import { GRID_ICONS } from "../src/core/grid-icons";
import { WORDED_ICONS, iconForName } from "../src/core/icon-for-name";

describe("iconForName", () => {
  it("gives Trevor's plain grids the icons their names ask for", () => {
    expect(["Books", "Music", "Animation", "Fonts", "Art"].map((name) => iconForName(name, GRID_ICONS))).toEqual([
      "book-open",
      "music",
      "film",
      "pen-tool",
      "palette",
    ]);
  });

  it("takes plurals and case as they come", () => {
    expect(iconForName("RECIPES", GRID_ICONS)).toBe("utensils");
    expect(iconForName("Desserts", GRID_ICONS)).toBe("cake");
    expect(iconForName("Libraries", GRID_ICONS)).toBe("library");
  });

  it("reads a name of several words by its last word first", () => {
    expect(iconForName("Interface Design", GRID_ICONS)).toBe("pen-tool");
    expect(iconForName("Mobile Apps", GRID_ICONS)).toBe("phone");
    expect(iconForName("Japan Travel", GRID_ICONS)).toBe("plane");
  });

  it("finds a word further in when the last one is unknown", () => {
    expect(iconForName("Cooking Ideas Zzz", GRID_ICONS)).toBe("lightbulb");
  });

  it("knows no word and says so, so the caller keeps its own icon", () => {
    expect(iconForName("Zxqv", GRID_ICONS)).toBeNull();
    expect(iconForName("  ", GRID_ICONS)).toBeNull();
  });

  it("only ever answers with an icon on offer", () => {
    expect(iconForName("Books", ["layout-grid", "star"])).toBeNull();
  });

  it("names only icons the grid palette has", () => {
    // A word leading to an icon outside GRID_ICONS would give a grid one that draws nothing.
    expect(WORDED_ICONS.filter((icon) => !GRID_ICONS.includes(icon))).toEqual([]);
  });
});
