import { appendBin, readAcc, type RigGltf } from "./autorig.js";

/**
 * Hair exported with the skin's material (Android 21): some strands of a model end up in a mesh with the body's
 * material, so they are drawn in the skin's colour, while the rest of her hair has its own. In a model without
 * textures the texture coordinates are still there, and those strands lie in the same part of the texture as her
 * hair: each piece (a connected group of triangles) of the body's material (the one most of the model is made of)
 * whose coordinates fall almost all on those of another, smaller untextured material (its triangles, at the same
 * height of the body) is given that material; the pieces moved count as that material's in turn, so whole locks
 * follow. Never into the eyes, mouth or outline. Models with textures are not touched (there the coordinates are
 * what is drawn). Only for models the app rigs itself (see fixVrm).
 *
 * Returns the new BIN chunk, or undefined if nothing was moved.
 */

const GRID = 256;
const FACE = /eye|iris|pupil|mouth|tooth|teeth|tongue|brow|lash|face|skin|body|outline/i;

type Prim = { attributes: Record<string, number>; indices?: number; material?: number; mode?: number; targets?: unknown[] };
type Mat = { name?: string; pbrMetallicRoughness?: { baseColorTexture?: unknown }; extensions?: Record<string, unknown> };

function uvsOf(json: RigGltf, bin: Buffer, acc: number): number[][] {
  const a = json.accessors![acc] as { normalized?: boolean; componentType: number };
  const raw = readAcc(json, bin, acc);
  const k = a.normalized ? (a.componentType === 5123 ? 65535 : a.componentType === 5121 ? 255 : 1) : 1;
  return raw.map(([u, v]) => [u / k, v / k]);
}

const cell = (x: number) => Math.min(GRID - 1, Math.max(0, Math.floor((x - Math.floor(x)) * GRID)));

/** Marks the cells under these triangles (first index of each) of a mesh in texture space. */
function paint(g: Uint8Array, uv: number[][], idx: number[], tris: number[]) {
  for (const t of tris) {
    const [a, b, c] = [uv[idx[t]], uv[idx[t + 1]], uv[idx[t + 2]]];
    // (samples across the triangle, enough for a cell of the grid)
    const span = Math.max(Math.abs(a[0] - b[0]), Math.abs(a[0] - c[0]), Math.abs(a[1] - b[1]), Math.abs(a[1] - c[1]));
    const n = Math.min(64, Math.max(1, Math.ceil(span * GRID * 2)));
    for (let i = 0; i <= n; i++)
      for (let j = 0; i + j <= n; j++) {
        const s = i / n, r = j / n;
        const u = a[0] + (b[0] - a[0]) * s + (c[0] - a[0]) * r, v = a[1] + (b[1] - a[1]) * s + (c[1] - a[1]) * r;
        g[cell(v) * GRID + cell(u)] = 1;
      }
  }
}

/** On the raster, or within two cells of it (the triangles of one material leave thin gaps between them). */
function near(g: Uint8Array, [u, v]: number[]): boolean {
  const cu = cell(u), cv = cell(v);
  for (let a = -2; a <= 2; a++)
    for (let b = -2; b <= 2; b++) {
      const x = cu + a, y = cv + b;
      if (x >= 0 && y >= 0 && x < GRID && y < GRID && g[y * GRID + x]) return true;
    }
  return false;
}

export function strayHair(json: RigGltf, bin: Buffer): Buffer | undefined {
  const mats = (json as unknown as { materials?: Mat[] }).materials ?? [];
  const textured = (m: number | undefined) => {
    const mat = m === undefined ? undefined : mats[m];
    return !mat || !!mat.pbrMetallicRoughness?.baseColorTexture || !!mat.extensions?.VRMC_materials_mtoon || !!mat.extensions?.KHR_materials_unlit;
  };
  const all = json.meshes!.flatMap((m) => m.primitives as Prim[]).filter((p) => p.material !== undefined && !mats[p.material]?.extensions?.KHR_materials_unlit);
  if (all.filter((p) => textured(p.material)).length * 4 > all.length) return undefined; // (a model with textures)
  type P = { mesh: number; k: number; prim: Prim; uv: number[][]; idx: number[]; y: number[] };
  const prims: P[] = [];
  json.meshes!.forEach((mesh, mi) =>
    (mesh.primitives as Prim[]).forEach((prim, k) => {
      if ((prim.mode ?? 4) !== 4 || prim.indices === undefined || prim.attributes.TEXCOORD_0 === undefined || textured(prim.material)) return;
      prims.push({ mesh: mi, k, prim, uv: uvsOf(json, bin, prim.attributes.TEXCOORD_0), idx: readAcc(json, bin, prim.indices).map((v) => v[0]), y: readAcc(json, bin, prim.attributes.POSITION).map((v) => v[1]) });
    }),
  );
  if (prims.length < 2) return undefined;
  // where each material's triangles lie in texture space, and how high on the body
  const raster = new Map<number, Uint8Array>();
  const height = new Map<number, [number, number]>();
  for (const p of prims) {
    const m = p.prim.material!;
    const g = raster.get(m) ?? raster.set(m, new Uint8Array(GRID * GRID)).get(m)!;
    paint(g, p.uv, p.idx, Array.from({ length: p.idx.length / 3 }, (_, k) => k * 3));
    const h = height.get(m) ?? [Infinity, -Infinity];
    for (const i of p.idx) (h[0] = Math.min(h[0], p.y[i])), (h[1] = Math.max(h[1], p.y[i]));
    height.set(m, h);
  }
  const tris0 = new Map<number, number>();
  for (const p of prims) tris0.set(p.prim.material!, (tris0.get(p.prim.material!) ?? 0) + p.idx.length / 3);
  const names = mats.map((m) => m.name);
  const body = [...tris0].reduce((a, b) => (b[1] > a[1] ? b : a))[0];
  // pieces of each mesh: triangles joined by shared vertices
  type Piece = { p: P; tris: number[]; verts: number[]; lo: number; hi: number; to?: number };
  const found: Piece[] = [];
  for (const p of prims) {
    const par = p.uv.map((_, i) => i);
    const find = (x: number): number => (par[x] === x ? x : (par[x] = find(par[x])));
    for (let t = 0; t < p.idx.length; t += 3) {
      const r = find(p.idx[t]);
      par[find(p.idx[t + 1])] = r;
      par[find(p.idx[t + 2])] = r;
    }
    const pieces = new Map<number, number[]>(); // root -> first index of each triangle
    for (let t = 0; t < p.idx.length; t += 3) {
      const r = find(p.idx[t]);
      (pieces.get(r) ?? pieces.set(r, []).get(r)!).push(t);
    }
    if (pieces.size < 2) continue; // (a whole mesh is never re-coloured: only stray pieces of one)
    for (const tris of pieces.values()) {
      if (tris.length < 12) continue;
      const verts = [...new Set(tris.flatMap((t) => [p.idx[t], p.idx[t + 1], p.idx[t + 2]]))];
      const ys = verts.map((i) => p.y[i]);
      found.push({ p, tris, verts, lo: Math.min(...ys), hi: Math.max(...ys) });
    }
  }
  // A piece lying (almost) wholly on another material's part of the texture takes that material; the pieces
  // moved add to it, so strands next to them follow (rounds, until nothing more moves).
  for (let round = 0; round < 8; round++) {
    let changed = false;
    for (const pc of found) {
      if (pc.to !== undefined) continue;
      const own = pc.p.prim.material!;
      if (own !== body) continue; // (strays of the body's material only: the one most of the model is made of)
      for (const [m, g] of raster) {
        // (only into a smaller material, never the body's; and never into the eyes or the mouth, small parts that
        // can share the texture's space with the face around them)
        if (m === own || (tris0.get(m) ?? 0) >= (tris0.get(own) ?? 0) || FACE.test(names[m] ?? "")) continue;
        const h = height.get(m)!;
        if (pc.hi < h[0] || pc.lo > h[1]) continue; // (not at the same height: an unrelated part sharing the texture's space)
        const on = pc.verts.filter((i) => near(g, pc.p.uv[i])).length;
        if (on >= 0.9 * pc.verts.length) {
          pc.to = m;
          paint(g, pc.p.uv, pc.p.idx, pc.tris);
          height.set(m, [Math.min(h[0], pc.lo), Math.max(h[1], pc.hi)]);
          changed = true;
          break;
        }
      }
    }
    if (!changed) break;
  }
  let moved = 0;
  const add: { mesh: number; prim: Prim; tris: number[] }[] = [];
  for (const p of prims) {
    const to = new Map<number, number>(); // triangle -> new material
    for (const pc of found) if (pc.p === p && pc.to !== undefined) for (const t of pc.tris) to.set(t, pc.to);
    if (!to.size || to.size * 3 > p.idx.length * 0.6) continue; // (most of the mesh: not stray pieces)
    const keep: number[] = [];
    const byMat = new Map<number, number[]>();
    for (let t = 0; t < p.idx.length; t += 3) {
      const m = to.get(t);
      const tri = [p.idx[t], p.idx[t + 1], p.idx[t + 2]];
      if (m === undefined) keep.push(...tri);
      else (byMat.get(m) ?? byMat.set(m, []).get(m)!).push(...tri);
    }
    moved += to.size;
    add.push({ mesh: p.mesh, prim: p.prim, tris: keep });
    for (const [m, tris] of byMat) add.push({ mesh: p.mesh, prim: { ...p.prim, material: m }, tris });
  }
  if (!moved) return undefined;
  for (const { mesh, prim, tris } of add) {
    const max = Math.max(...tris);
    const wide = max > 65535;
    const data = Buffer.alloc(tris.length * (wide ? 4 : 2));
    tris.forEach((v, i) => (wide ? data.writeUInt32LE(v, i * 4) : data.writeUInt16LE(v, i * 2)));
    const r = appendBin(json, bin, data);
    bin = r.bin;
    json.bufferViews!.push({ buffer: 0, byteOffset: r.offset, byteLength: data.length });
    json.accessors!.push({ bufferView: json.bufferViews!.length - 1, componentType: wide ? 5125 : 5123, count: tris.length, type: "SCALAR" });
    const acc = json.accessors!.length - 1;
    const list = json.meshes![mesh].primitives as Prim[];
    if (list.includes(prim)) prim.indices = acc;
    else list.push({ ...prim, attributes: { ...prim.attributes }, indices: acc });
  }
  console.log(`[avatar] ${moved} triangles of hair given her hair's material`);
  return bin;
}
