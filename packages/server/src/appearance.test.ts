import { describe, expect, it } from "vitest";
import { validAppearance } from "./appearance.js";

describe("validAppearance", () => {
  const edit = { mesh: "3:Body", tris: [0, 9, 20, 20], color: "#AABBCC", finish: "metal" };
  it("keeps well-formed touch-ups", () => {
    expect(validAppearance({ sig: "x", edits: [edit] })).toEqual({ sig: "x", edits: [{ ...edit, color: "#aabbcc" }] });
    expect(validAppearance({ edits: [] })).toEqual({ sig: null, edits: [] });
  });
  it("refuses anything else", () => {
    for (const bad of [null, [], { edits: "x" }, { edits: [{ ...edit, color: "red" }] }, { edits: [{ ...edit, finish: "lava" }] }, { edits: [{ ...edit, tris: [5, 2] }] }, { edits: [{ ...edit, tris: [1] }] }, { edits: [{ ...edit, tris: [0.5, 2] }] }, { edits: [{ ...edit, mesh: "" }] }])
      expect(() => validAppearance(bad)).toThrow();
  });
});
