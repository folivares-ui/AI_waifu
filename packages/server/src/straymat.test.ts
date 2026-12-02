import { describe, expect, it } from "vitest";
import { readAcc, type RigGltf } from "./autorig.js";
import { strayHair } from "./straymat.js";

/** A model of untextured strips: each [material, mesh, x, y, u0, v0, u1, v1]. */
function model(quads: [number, number, number, number, number, number, number, number][], materials: string[]) {
  const meshes = new Map<number, { pos: number[]; uv: number[]; idx: number[]; mat: number }>();
  for (const [mat, mesh, x, y, u0, v0, u1, v1] of quads) {
    const m = meshes.get(mesh) ?? meshes.set(mesh, { pos: [], uv: [], idx: [], mat }).get(mesh)!;
    // a strip of 8 quads sharing their edges (one piece of 16 triangles)
    const b = m.pos.length / 3;
    for (let r = 0; r <= 8; r++) {
      m.pos.push(x, y + (0.1 * r) / 8, 0, x + 0.05, y + (0.1 * r) / 8, 0);
      m.uv.push(u0, v0 + ((v1 - v0) * r) / 8, u1, v0 + ((v1 - v0) * r) / 8);
    }
    for (let r = 0; r < 8; r++) m.idx.push(b + 2 * r, b + 2 * r + 1, b + 2 * r + 3, b + 2 * r, b + 2 * r + 3, b + 2 * r + 2);
  }
  const chunks: Buffer[] = [];
  let off = 0;
  const json: RigGltf = { nodes: [], meshes: [], accessors: [], bufferViews: [], buffers: [{ byteLength: 0 }] } as unknown as RigGltf;
  const acc = (data: Buffer, a: object) => {
    chunks.push(data);
    json.bufferViews!.push({ buffer: 0, byteOffset: off, byteLength: data.length });
    off += data.length;
    json.accessors!.push({ ...a, bufferView: json.bufferViews!.length - 1 } as never);
    return json.accessors!.length - 1;
  };
  for (const m of meshes.values()) {
    const f = (a: number[]) => Buffer.from(new Float32Array(a).buffer);
    const prim = {
      attributes: { POSITION: acc(f(m.pos), { componentType: 5126, count: m.pos.length / 3, type: "VEC3" }), TEXCOORD_0: acc(f(m.uv), { componentType: 5126, count: m.uv.length / 2, type: "VEC2" }) },
      indices: acc(Buffer.from(new Uint16Array(m.idx).buffer), { componentType: 5123, count: m.idx.length, type: "SCALAR" }),
      material: m.mat,
    };
    (json.meshes as unknown[]).push({ primitives: [prim] });
  }
  (json as unknown as { materials: object[] }).materials = materials.map((name) => ({ name, pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1] } }));
  const body = Buffer.concat(chunks);
  const header = Buffer.alloc(8);
  header.writeUInt32LE(body.length, 0);
  header.write("BIN\0", 4, "latin1");
  json.buffers![0].byteLength = body.length;
  return { json, bin: Buffer.concat([header, body]) };
}

/** Materials of the triangles of each mesh. */
const matsOf = (json: RigGltf, bin: Buffer) =>
  json.meshes!.map((m) => (m.primitives as unknown as { material: number; indices: number }[]).map((p) => [p.material, readAcc(json, bin, p.indices).length / 3]));

describe("hair exported with the body's material", () => {
  // body (material 0): a big mesh at u < 0.5; hair (material 1) at u 0.6..0.9, high up
  const base: [number, number, number, number, number, number, number, number][] = [];
  for (let k = 0; k < 12; k++) base.push([0, 0, k * 0.06, 1.0, 0.05 * (k % 8), 0.1, 0.05 * (k % 8) + 0.04, 0.4]);
  for (let k = 0; k < 4; k++) base.push([1, 1, k * 0.06, 1.6, 0.6 + 0.07 * k, 0.5, 0.66 + 0.07 * k, 0.7]);

  it("gives a stray strand on the hair's part of the texture the hair's material", () => {
    // a strand in the body's mesh, made of its own triangles, lying where the hair's texture is
    const { json, bin } = model([...base, [0, 0, 0.3, 1.55, 0.62, 0.52, 0.7, 0.68]], ["24_Body", "Material.015"]);
    const out = strayHair(json, bin);
    expect(out).toBeDefined();
    const m = matsOf(json, out!);
    expect(m[0].some(([mat]) => mat === 1)).toBe(true);
    expect(m[0].find(([mat]) => mat === 0)![1]).toBe(12 * 16); // the body's own strips stay
  });

  it("leaves models whose pieces of skin lie elsewhere in the texture alone", () => {
    const { json, bin } = model([...base, [0, 0, 0.3, 1.55, 0.1, 0.8, 0.2, 0.9]], ["24_Body", "Material.015"]);
    expect(strayHair(json, bin)).toBeUndefined();
  });

  it("never moves pieces into the eyes", () => {
    const { json, bin } = model([...base, [0, 0, 0.3, 1.55, 0.62, 0.52, 0.7, 0.68]], ["24_Body", "EyeballLeft"]);
    expect(strayHair(json, bin)).toBeUndefined();
  });
});
