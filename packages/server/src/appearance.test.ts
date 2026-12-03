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
  it("keeps a mouth placed by hand, or turned off", () => {
    const mouth = { at: [0, 0.05, 0.09], width: 0.03 };
    expect(validAppearance({ edits: [], mouth }).mouth).toEqual(mouth);
    expect(validAppearance({ edits: [], mouth: "off" }).mouth).toBe("off");
    expect(validAppearance({ edits: [] })).not.toHaveProperty("mouth");
    for (const bad of [{ at: [0, 0], width: 0.03 }, { at: [0, 0, "1"], width: 0.03 }, { at: [0, 0, 0], width: -1 }, { at: [0, 0, 1e9], width: 0.03 }, "on"])
      expect(() => validAppearance({ edits: [], mouth: bad })).toThrow();
  });
});
