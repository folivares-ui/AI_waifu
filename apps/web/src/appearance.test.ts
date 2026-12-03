import { describe, expect, it } from "vitest";
import { fromRanges, toRanges } from "./appearance";

describe("triangle ranges", () => {
  it("packs and unpacks triangle numbers", () => {
    expect(toRanges([5, 1, 2, 3, 9, 3])).toEqual([1, 3, 5, 5, 9, 9]);
    expect(fromRanges([1, 3, 5, 5, 9, 9])).toEqual([1, 2, 3, 5, 9]);
    expect(fromRanges([0, 100], 3)).toEqual([0, 1, 2]);
    expect(toRanges([])).toEqual([]);
  });
});
