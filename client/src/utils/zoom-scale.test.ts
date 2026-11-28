import { describe, expect, test } from "bun:test";
import { computeZoomScale } from "./zoom-scale";

describe("computeZoomScale", () => {
  test("a viewport at or above the minimum is not scaled", () => {
    expect(computeZoomScale({ viewportW: 1024, viewportH: 860, minW: 1024, minH: 860 })).toBe(1);
    expect(computeZoomScale({ viewportW: 1600, viewportH: 900, minW: 1024, minH: 860 })).toBe(1);
  });

  test("height limits the scale", () => {
    expect(computeZoomScale({ viewportW: 1440, viewportH: 430, minW: 1024, minH: 860 })).toBe(0.5);
    expect(computeZoomScale({ viewportW: 1440, viewportH: 645, minW: 1024, minH: 860 })).toBe(0.75);
  });

  test("width limits the scale", () => {
    expect(computeZoomScale({ viewportW: 270, viewportH: 2000, minW: 360, minH: 760 })).toBe(0.75);
  });

  test("the tighter of width and height wins", () => {
    expect(computeZoomScale({ viewportW: 270, viewportH: 380, minW: 360, minH: 760 })).toBe(0.5);
  });

  test("a result below the floor clamps to the floor", () => {
    expect(computeZoomScale({ viewportW: 1440, viewportH: 200, minW: 1024, minH: 860 })).toBe(0.5);
    expect(
      computeZoomScale({ viewportW: 1440, viewportH: 200, minW: 1024, minH: 860, floor: 0.6 }),
    ).toBe(0.6);
  });

  test("a bigger viewport never exceeds 1", () => {
    expect(computeZoomScale({ viewportW: 4000, viewportH: 3000, minW: 360, minH: 760 })).toBe(1);
  });
});
