import { describe, expect, it } from "vitest";
import { menuMaxHeight, placeMenu } from "../src/core/layout";

const viewport = { width: 1000, height: 800 };
const menu = { width: 260, height: 300 };

describe("placeMenu", () => {
  it("opens down and right from the cursor when there is room", () => {
    expect(placeMenu({ x: 100, y: 100 }, menu, viewport)).toEqual({ x: 100, y: 100 });
  });

  it("flips left rather than running off the right edge", () => {
    expect(placeMenu({ x: 900, y: 100 }, menu, viewport).x).toBe(640);
  });

  it("flips up rather than running off the bottom", () => {
    expect(placeMenu({ x: 100, y: 700 }, menu, viewport).y).toBe(400);
  });

  it("flips both ways in the far corner", () => {
    expect(placeMenu({ x: 980, y: 780 }, menu, viewport)).toEqual({ x: 720, y: 480 });
  });

  it("never leaves the margin, even when flipping would go negative", () => {
    const out = placeMenu({ x: 20, y: 20 }, { width: 900, height: 700 }, viewport);
    expect(out.x).toBeGreaterThanOrEqual(8);
    expect(out.y).toBeGreaterThanOrEqual(8);
  });

  it("stays on screen for a menu taller than the viewport", () => {
    const out = placeMenu({ x: 500, y: 400 }, { width: 200, height: 2000 }, viewport);
    expect(out.y).toBe(8);
  });
});

describe("menuMaxHeight", () => {
  it("is the height between the margins, so a long menu scrolls instead of running off the bottom", () => {
    expect(menuMaxHeight(800)).toBe(784);
    const capped = Math.min(2000, menuMaxHeight(viewport.height));
    const out = placeMenu({ x: 500, y: 400 }, { width: 200, height: capped }, viewport);
    expect(out.y).toBe(8);
    expect(out.y + capped).toBeLessThanOrEqual(viewport.height - 8);
  });

  it("never goes below one row's worth, on a pane too short for anything", () => {
    expect(menuMaxHeight(30)).toBe(44);
  });
});
