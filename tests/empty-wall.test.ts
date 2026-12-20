import { describe, expect, it } from "vitest";
import { emptyWall, rulesText } from "../src/core/empty-wall";
import type { EmptyInput } from "../src/core/empty-wall";
import type { FacetDef } from "../src/core/filter";

const defs = [
  { id: "categories", label: "Categories", source: "property", key: "categories", shape: "list" },
  { id: "status", label: "Status", source: "property", key: "status", shape: "text" },
] as unknown as FacetDef[];

const input = (over: Partial<EmptyInput> = {}): EmptyInput => ({
  shown: 0,
  held: 0,
  total: 120,
  scanned: true,
  filtered: false,
  grid: { name: "Travel", icon: "plane", smart: false },
  home: "Inbox",
  folder: null,
  defs,
  mobile: false,
  ...over,
});

describe("emptyWall", () => {
  it("says nothing while there is something on the wall, or before the first scan", () => {
    expect(emptyWall(input({ shown: 3 }))).toBeNull();
    expect(emptyWall(input({ scanned: false, total: 0 }))).toBeNull();
  });

  it("names an empty grid and how to fill it, with the grid's own icon", () => {
    expect(emptyWall(input())).toEqual({
      icon: "plane",
      title: "Nothing in Travel",
      body: "Select clips on another grid and choose Move to grid, or paste a link while Travel is open and it lands here.",
      action: { id: "clip", label: "Clip from Clipboard", icon: "clipboard-paste" },
    });
  });

  it("says an empty home means everything is filed", () => {
    const wall = emptyWall(input({ grid: { name: "Inbox", icon: "inbox", smart: false } }));
    expect(wall).toMatchObject({ icon: "inbox", title: "Nothing in Inbox", action: { id: "clip" } });
    expect(wall?.body).toBe("Every clip has a grid. New clips land here until you sort them.");
  });

  it("starts a vault with no clippings off with every way to add one", () => {
    const wall = emptyWall(input({ total: 0, grid: { name: "Inbox", icon: "inbox", smart: false } }));
    expect(wall?.title).toBe("No Clippings Yet");
    expect(wall?.body).toContain("press ⌘N");
    expect(wall?.body).toContain("Web Clipper");
  });

  it("puts a filter that hides everything first, with the way to clear it", () => {
    const wall = emptyWall(input({ filtered: true, held: 12 }));
    expect(wall).toMatchObject({ icon: "filter", title: "No Matches", action: { id: "clear-filters" } });
    expect(wall?.body).toBe("No clips on Travel match this filter.");
  });

  it("says what a smart view matches, and offers its rules", () => {
    const wall = emptyWall(
      input({ grid: { name: "iOS Design", icon: "star", smart: true, rules: { categories: ["ios", "design"] } } })
    );
    expect(wall).toMatchObject({ title: "Nothing Matches iOS Design", action: { id: "edit-rules", label: "Edit Rules" } });
    expect(wall?.body).toBe("This view shows clips with Categories: ios or design. A clip appears here as soon as it matches.");
  });

  it("names an empty folder and the way back to its grid", () => {
    const wall = emptyWall(input({ folder: { name: "Japan", icon: "folder" } }));
    expect(wall).toMatchObject({
      icon: "folder",
      title: "Nothing in Japan",
      body: "Select clips on Travel and choose Move to folder.",
      action: { id: "leave-folder", label: "Back to Travel" },
    });
    expect(emptyWall(input({ folder: { name: "Japan", icon: "folder" }, filtered: true, held: 2 }))?.body).toBe(
      "No clips in Japan match this filter."
    );
  });

  it("names the + button on a phone, where there is no ⌘N and no pasting onto the wall", () => {
    const body = emptyWall(input({ mobile: true }))?.body ?? "";
    expect(body).toContain("Tap + to clip a link from your clipboard while Travel is open.");
    expect(body).not.toContain("⌘");
  });
});

describe("rulesText", () => {
  it("joins values with or and facets with and", () => {
    expect(rulesText({ categories: ["ios", "design"], status: ["unread"] }, defs)).toBe(
      "Categories: ios or design and Status: unread"
    );
  });
});
