import { describe, expect, it } from "vitest";
import { ReviewSession, reviewClips } from "../src/core/review";
import type { PendingStore } from "../src/core/describe";

const store: PendingStore = {
  terms: [
    { term: "projector", definition: "Projectors.", paths: ["reel.md"] },
    { term: "home-theater", definition: "Home cinema.", paths: ["reel.md", "tv.md"] },
    { term: "golf", definition: "Golf.", paths: ["swing.md"] },
  ],
  fallbacks: { "swing.md": "reference" }, grids: [], unsorted: []
};

const now: Record<string, string[]> = { "reel.md": ["gear", "shopping"], "tv.md": ["gear"], "swing.md": [] };
const current = (path: string): string[] | null => now[path] ?? null;

describe("reviewClips", () => {
  it("lists each clip once with its suggestions, in first-suggested order", () => {
    expect(reviewClips(store)).toEqual([
      { path: "reel.md", terms: [{ term: "projector", definition: "Projectors." }, { term: "home-theater", definition: "Home cinema." }], grid: null },
      { path: "tv.md", terms: [{ term: "home-theater", definition: "Home cinema." }], grid: null },
      { path: "swing.md", terms: [{ term: "golf", definition: "Golf." }], grid: null },
    ]);
  });
});

describe("ReviewSession", () => {
  it("walks the clips and stops at the ends", () => {
    const session = new ReviewSession(store);
    expect(session.position).toBe(1);
    expect(session.total).toBe(3);
    session.step(-1);
    expect(session.current()?.path).toBe("reel.md");
    session.step(1);
    session.step(1);
    session.step(1);
    expect(session.current()?.path).toBe("swing.md");
    expect(session.position).toBe(3);
  });

  it("ticks labels per clip", () => {
    const session = new ReviewSession(store);
    session.toggle("reel.md", "home-theater");
    expect(session.isTicked("reel.md", "home-theater")).toBe(true);
    expect(session.isTicked("tv.md", "home-theater")).toBe(false);
    session.toggle("reel.md", "home-theater");
    expect(session.ticked("reel.md")).toEqual([]);
  });

  it("applies only reviewed clips, with fallbacks for empty ones", () => {
    const session = new ReviewSession(store);
    session.markShown();
    session.toggle("reel.md", "projector");
    session.step(1);
    session.markShown();
    session.step(1);
    session.markShown();
    // tv.md was shown with nothing ticked and has labels: nothing to write.
    expect(session.writes(store, current)).toEqual({
      writes: [
        { path: "reel.md", categories: ["gear", "shopping", "projector"] },
        { path: "swing.md", categories: ["reference"] },
      ],
      skipped: 0,
    });
    expect(session.counts()).toEqual({ labels: 1, grids: 0, clips: 3 });
  });

  it("leaves clips never shown out of the writes and keeps them waiting", () => {
    const session = new ReviewSession(store);
    session.markShown();
    session.toggle("reel.md", "projector");
    expect(session.writes(store, current).writes.map((w) => w.path)).toEqual(["reel.md"]);
    expect(session.remaining(store, []).terms.map((t) => [t.term, t.paths])).toEqual([
      ["home-theater", ["tv.md"]],
      ["golf", ["swing.md"]],
    ]);
  });

  it("keeps failed writes waiting", () => {
    const session = new ReviewSession(store);
    session.markShown();
    expect(session.remaining(store, ["reel.md"]).terms.map((t) => t.term)).toEqual([
      "projector",
      "home-theater",
      "golf",
    ]);
  });

  it("skips a reviewed clip that is gone", () => {
    const session = new ReviewSession(store);
    session.markShown();
    session.toggle("reel.md", "projector");
    expect(session.writes(store, () => null)).toEqual({ writes: [], skipped: 1 });
  });

  it("keeps ticks, reviewed marks and place across a rebuild", () => {
    const first = new ReviewSession(store);
    first.markShown();
    first.toggle("reel.md", "projector");
    first.step(1);
    const grown: PendingStore = {
      terms: [...store.terms, { term: "food", definition: "Food.", paths: ["bowl.md"] }],
      fallbacks: store.fallbacks,
      grids: [], unsorted: []
    };
    const next = new ReviewSession(grown, first);
    expect(next.total).toBe(4);
    expect(next.current()?.path).toBe("tv.md");
    expect(next.isTicked("reel.md", "projector")).toBe(true);
    expect(next.writes(grown, current).writes.map((w) => w.path)).toEqual(["reel.md"]);
  });

  it("stays in place when the clip on show is dropped", () => {
    const first = new ReviewSession(store);
    first.step(1);
    const without: PendingStore = {
      terms: store.terms
        .map((t) => ({ ...t, paths: t.paths.filter((p) => p !== "tv.md") }))
        .filter((t) => t.paths.length > 0),
      fallbacks: store.fallbacks,
      grids: [], unsorted: []
    };
    const next = new ReviewSession(without, first);
    expect(next.current()?.path).toBe("swing.md");
    expect(next.position).toBe(2);
  });

  it("is empty for an empty store", () => {
    const session = new ReviewSession({ terms: [], fallbacks: {}, grids: [], unsorted: [] });
    expect(session.current()).toBeNull();
    expect(session.position).toBe(0);
  });
});

describe("suggested grids in the review", () => {
  const withGrids: PendingStore = {
    terms: [{ term: "food", definition: "Food.", paths: ["bowl.md"] }],
    fallbacks: {},
    grids: [
      { name: "Recipes", icon: "utensils", paths: ["bowl.md", "cake.md"] },
    ], unsorted: []
  };

  it("walks clips with labels first, then clips waiting only on a grid", () => {
    expect(reviewClips(withGrids)).toEqual([
      { path: "bowl.md", terms: [{ term: "food", definition: "Food." }], grid: { name: "Recipes", icon: "utensils" } },
      { path: "cake.md", terms: [], grid: { name: "Recipes", icon: "utensils" } },
    ]);
  });

  it("moves only seen clips whose grid is ticked, skipping ones that can no longer move", () => {
    const session = new ReviewSession(withGrids);
    session.markShown();
    session.toggleGrid("bowl.md");
    session.step(1);
    session.markShown();
    session.toggleGrid("cake.md");
    expect(session.counts()).toEqual({ labels: 0, grids: 2, clips: 2 });
    expect(session.moves((path) => path !== "cake.md")).toEqual({
      moves: [{ path: "bowl.md", name: "Recipes", icon: "utensils" }],
      skipped: 1,
    });
  });

  it("leaves a grid unticked by default and keeps its tick apart from a label of the same name", () => {
    const session = new ReviewSession({
      terms: [{ term: "Recipes", definition: "", paths: ["bowl.md"] }],
      fallbacks: {},
      grids: [{ name: "Recipes", icon: "", paths: ["bowl.md"] }], unsorted: [],
    });
    expect(session.isGridTicked("bowl.md")).toBe(false);
    session.toggle("bowl.md", "Recipes");
    expect(session.isGridTicked("bowl.md")).toBe(false);
  });

  it("carries a grid's tick onto a rebuilt review", () => {
    const first = new ReviewSession(withGrids);
    first.toggleGrid("cake.md");
    const next = new ReviewSession(withGrids, first);
    expect(next.isGridTicked("cake.md")).toBe(true);
  });
});

describe("picking a grid in the review", () => {
  const one: PendingStore = { terms: [], fallbacks: {}, grids: [{ name: "Recipes", icon: "utensils", paths: ["bowl.md"] }], unsorted: [] };

  it("replaces the suggestion, ticked, and keeps the pick across a rebuild", () => {
    const session = new ReviewSession(one);
    session.pick("bowl.md", { name: "Travel", icon: "plane" });
    expect(session.target("bowl.md")).toEqual({ name: "Travel", icon: "plane", picked: true });
    expect(session.isGridTicked("bowl.md")).toBe(true);
    const next = new ReviewSession(one, session);
    expect(next.target("bowl.md")?.name).toBe("Travel");
    expect(next.isGridTicked("bowl.md")).toBe(true);
  });

  it("moves a seen clip onto the picked grid", () => {
    const session = new ReviewSession(one);
    session.markShown();
    session.pick("bowl.md", { name: "Travel", icon: "plane" });
    expect(session.moves(() => true).moves).toEqual([{ path: "bowl.md", name: "Travel", icon: "plane" }]);
  });

  it("ignores a pick for a clip the review doesn't hold", () => {
    const session = new ReviewSession(one);
    session.pick("other.md", { name: "Travel", icon: "plane" });
    expect(session.target("other.md")).toBeNull();
  });
});
