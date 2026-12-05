import { describe, expect, it } from "vitest";
import { findPaintedEye } from "./paintedLid";

type RGB = [number, number, number];
const SKIN: RGB = [0.98, 0.9, 0.85];
const BROW: RGB = [0.75, 0.6, 0.45];
const LASH: RGB = [0.15, 0.1, 0.1];
const WHITE: RGB = [1, 1, 1];
const IRIS: RGB = [0.45, 0.25, 0.1];

/** A patch with an eyebrow arc coming down to touch the eye's corner, and an eye under it. */
function patch(): RGB[][] {
  const g: RGB[][] = Array.from({ length: 30 }, () => Array.from({ length: 30 }, () => [...SKIN] as RGB));
  for (let k = 4; k < 26; k++) g[4 + Math.round(Math.abs(k - 15) / 3)][k] = BROW; // brow, ends at row 7..8
  for (let r = 8; r <= 14; r++) g[r][1] = BROW; // ...running down beside the eye, in its rows
  for (let r = 12; r <= 22; r++) for (let k = 5; k <= 25; k++) {
    const edge = r === 12 || r === 22 || k === 5 || k === 25;
    g[r][k] = edge ? LASH : Math.abs(k - 15) < 4 ? IRIS : WHITE;
  }
  return g;
}

describe("painted eyes", () => {
  it("finds the eye and leaves the eyebrow out", () => {
    const e = findPaintedEye(patch())!;
    expect(e.top).toBe(12);
    expect(e.cols[15]).toEqual({ top: 12, bottom: 22 });
    expect(e.cols[1]).toBeUndefined(); // the brow's end beside the eye
    expect(e.cols[2]).toBeUndefined();
    expect(e.skin).toEqual(SKIN);
  });
  it("finds nothing on bare skin", () => {
    expect(findPaintedEye(Array.from({ length: 10 }, () => Array.from({ length: 10 }, () => [...SKIN] as RGB)))).toBeUndefined();
  });
});
