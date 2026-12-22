/**
 * Gives a skeleton to a model that has none (a statue: e.g. converted from an .obj file), so it can move like the
 * others. The model must stand upright (+y up), face +z and be in a T- or A-pose, which is how VRM models and most
 * character exports come.
 *
 * 1. Joints are placed from the shape of the mesh: feet at the bottom, legs below the hem, the arms as the parts that
 *    stick out sideways (a straight line fitted through them), shoulders/neck/head from the arms' height, eyes
 *    from the eye openings of the face. Everything else uses usual body proportions.
 * 2. Each piece of the mesh (connected part) is assigned to bones: pieces that reach the top of the head (hair,
 *    face) follow the head (long hair blends into the chest lower down); the rest by where each vertex is: along an
 *    arm, a leg, or the spine, blending smoothly at the joints. A skirt follows the hips.
 *
 * The result is ordinary glTF skinning (JOINTS_0/WEIGHTS_0, one skin) plus the humanoid bone map.
 */

type M4 = number[];
type V3 = [number, number, number];

interface Node {
  name?: string;
  children?: number[];
  mesh?: number;
  skin?: number;
  matrix?: number[];
  translation?: number[];
  rotation?: number[];
  scale?: number[];
}
interface Prim {
  attributes: Record<string, number>;
  indices?: number;
}
interface Acc {
  bufferView?: number;
  byteOffset?: number;
  componentType: number;
  count: number;
  type: string;
  min?: number[];
  max?: number[];
  normalized?: boolean;
}
export interface RigGltf {
  nodes: Node[];
  scenes?: { nodes?: number[] }[];
  scene?: number;
  skins?: { joints: number[]; inverseBindMatrices?: number; skeleton?: number }[];
  meshes?: { primitives: Prim[] }[];
  accessors?: Acc[];
  bufferViews?: { buffer?: number; byteOffset?: number; byteLength: number; byteStride?: number; target?: number }[];
  buffers?: { byteLength: number }[];
}

// ---------- small math ----------

const mul = (a: M4, b: M4): M4 => {
  const o = new Array(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return o;
};
const apply = (m: M4, p: number[]): V3 => [0, 1, 2].map((r) => m[r] * p[0] + m[4 + r] * p[1] + m[8 + r] * p[2] + m[12 + r]) as V3;
// (Math.min(...a) overflows the call stack for the big arrays of a dense mesh)
function minOf(a: number[]): number {
  let m = Infinity;
  for (const v of a) if (v < m) m = v;
  return m;
}
function maxOf(a: number[]): number {
  let m = -Infinity;
  for (const v of a) if (v > m) m = v;
  return m;
}

function invert(m: M4): M4 {
  // general 4x4 inverse (affine matrices here)
  const inv = new Array(16);
  const [a00, a01, a02, a03, a10, a11, a12, a13, a20, a21, a22, a23, a30, a31, a32, a33] = m;
  const b00 = a00 * a11 - a01 * a10, b01 = a00 * a12 - a02 * a10, b02 = a00 * a13 - a03 * a10, b03 = a01 * a12 - a02 * a11;
  const b04 = a01 * a13 - a03 * a11, b05 = a02 * a13 - a03 * a12, b06 = a20 * a31 - a21 * a30, b07 = a20 * a32 - a22 * a30;
  const b08 = a20 * a33 - a23 * a30, b09 = a21 * a32 - a22 * a31, b10 = a21 * a33 - a23 * a31, b11 = a22 * a33 - a23 * a32;
  const det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  const d = 1 / det;
  inv[0] = (a11 * b11 - a12 * b10 + a13 * b09) * d;
  inv[1] = (a02 * b10 - a01 * b11 - a03 * b09) * d;
  inv[2] = (a31 * b05 - a32 * b04 + a33 * b03) * d;
  inv[3] = (a22 * b04 - a21 * b05 - a23 * b03) * d;
  inv[4] = (a12 * b08 - a10 * b11 - a13 * b07) * d;
  inv[5] = (a00 * b11 - a02 * b08 + a03 * b07) * d;
  inv[6] = (a32 * b02 - a30 * b05 - a33 * b01) * d;
  inv[7] = (a20 * b05 - a22 * b02 + a23 * b01) * d;
  inv[8] = (a10 * b10 - a11 * b08 + a13 * b06) * d;
  inv[9] = (a01 * b08 - a00 * b10 - a03 * b06) * d;
  inv[10] = (a30 * b04 - a31 * b02 + a33 * b00) * d;
  inv[11] = (a21 * b02 - a20 * b04 - a23 * b00) * d;
  inv[12] = (a11 * b07 - a10 * b09 - a12 * b06) * d;
  inv[13] = (a00 * b09 - a01 * b07 + a02 * b06) * d;
  inv[14] = (a31 * b01 - a30 * b03 - a32 * b00) * d;
  inv[15] = (a20 * b03 - a21 * b01 + a22 * b00) * d;
  return inv;
}
function localMatrix(n: Node): M4 {
  if (n.matrix) return n.matrix;
  const [x, y, z, w] = n.rotation ?? [0, 0, 0, 1];
  const [sx, sy, sz] = n.scale ?? [1, 1, 1];
  const [tx, ty, tz] = n.translation ?? [0, 0, 0];
  return [
    (1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0,
    2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
    2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
    tx, ty, tz, 1,
  ];
}
function worldMatrices(json: RigGltf): M4[] {
  const parent = new Map<number, number>();
  json.nodes.forEach((n, i) => n.children?.forEach((c) => parent.set(c, i)));
  const out: M4[] = [];
  const world = (i: number): M4 => {
    if (out[i]) return out[i];
    const p = parent.get(i);
    return (out[i] = p === undefined ? localMatrix(json.nodes[i]) : mul(world(p), localMatrix(json.nodes[i])));
  };
  json.nodes.forEach((_, i) => world(i));
  return out;
}
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a: V3) => Math.hypot(a[0], a[1], a[2]);
const lerp = (a: V3, b: V3, t: number): V3 => add(a, scale(sub(b, a), t));
const smooth = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

// ---------- reading / writing the binary chunk ----------

export function readAcc(json: RigGltf, bin: Buffer, index: number): number[][] {
  const a = json.accessors![index];
  const bv = json.bufferViews![a.bufferView!];
  const n = ({ SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 } as Record<string, number>)[a.type];
  const size = ({ 5126: 4, 5125: 4, 5123: 2, 5121: 1 } as Record<number, number>)[a.componentType];
  const stride = bv.byteStride ?? n * size;
  const base = 8 + (bv.byteOffset ?? 0) + (a.byteOffset ?? 0);
  const out: number[][] = [];
  for (let k = 0; k < a.count; k++) {
    const o = base + k * stride;
    out.push(
      Array.from({ length: n }, (_, c) => {
        const q = o + c * size;
        return a.componentType === 5126 ? bin.readFloatLE(q) : a.componentType === 5125 ? bin.readUInt32LE(q) : a.componentType === 5123 ? bin.readUInt16LE(q) : bin[q];
      }),
    );
  }
  return out;
}

/** Appends data to the BIN chunk (header included); returns the new chunk and the byte offset of the data. */
export function appendBin(json: RigGltf, bin: Buffer, data: Buffer): { bin: Buffer; offset: number } {
  const body = bin.subarray(8);
  const pad = (4 - (body.length % 4)) % 4;
  const offset = body.length + pad;
  const tailPad = (4 - (data.length % 4)) % 4;
  const nb = Buffer.concat([body, Buffer.alloc(pad), data, Buffer.alloc(tailPad)]);
  const header = Buffer.alloc(8);
  header.writeUInt32LE(nb.length, 0);
  header.write("BIN\0", 4, "latin1");
  if (json.buffers?.[0]) json.buffers[0].byteLength = nb.length;
  return { bin: Buffer.concat([header, nb]), offset };
}

// ---------- geometry helpers ----------

interface Piece {
  prim: { mesh: number; prim: number; node: number; pos: V3[]; index: number[] };
  verts: number[];
  top: number;
  bottom: number;
}

function pieces(pos: V3[], index: number[]): number[][] {
  const par = Int32Array.from({ length: pos.length }, (_, i) => i);
  const find = (a: number): number => {
    while (par[a] !== a) a = par[a] = par[par[a]];
    return a;
  };
  const first = new Map<string, number>();
  pos.forEach((p, i) => {
    const k = p.map((x) => Math.round(x * 1e5)).join();
    const f = first.get(k);
    if (f === undefined) first.set(k, i);
    else par[find(i)] = find(f);
  });
  for (let t = 0; t + 2 < index.length; t += 3) {
    par[find(index[t + 1])] = find(index[t]);
    par[find(index[t + 2])] = find(index[t]);
  }
  const g = new Map<number, number[]>();
  pos.forEach((_, i) => {
    const r = find(i);
    (g.get(r) ?? g.set(r, []).get(r)!).push(i);
  });
  return [...g.values()];
}

/** Boundary loops (holes) of a triangle mesh, as point lists. */
function holes(pos: V3[], index: number[]): V3[][] {
  const id = new Map<string, number>();
  const w = pos.map((p) => {
    const k = p.map((x) => Math.round(x * 1e5)).join();
    if (!id.has(k)) id.set(k, id.size);
    return id.get(k)!;
  });
  const at: V3[] = [];
  pos.forEach((p, i) => (at[w[i]] ??= p));
  const count = new Map<string, number>();
  for (let t = 0; t + 2 < index.length; t += 3) {
    for (let k = 0; k < 3; k++) {
      const a = w[index[t + k]];
      const b = w[index[t + ((k + 1) % 3)]];
      if (a === b) continue;
      const key = a < b ? `${a}_${b}` : `${b}_${a}`;
      count.set(key, (count.get(key) ?? 0) + 1);
    }
  }
  const adj = new Map<number, number[]>();
  for (const [key, c] of count) {
    if (c !== 1) continue;
    const [a, b] = key.split("_").map(Number);
    (adj.get(a) ?? adj.set(a, []).get(a)!).push(b);
    (adj.get(b) ?? adj.set(b, []).get(b)!).push(a);
  }
  const seen = new Set<number>();
  const out: V3[][] = [];
  for (const s of adj.keys()) {
    if (seen.has(s)) continue;
    const c: number[] = [];
    const st = [s];
    seen.add(s);
    while (st.length) {
      const a = st.pop()!;
      c.push(a);
      for (const b of adj.get(a) ?? []) if (!seen.has(b)) (seen.add(b), st.push(b));
    }
    if (c.length >= 6) out.push(c.map((i) => at[i]));
  }
  return out;
}

/** Open edges of the triangles among some vertices, as loops (by index: coincident vertices are not joined). */
function openLoops(pos: V3[], index: number[], verts: Set<number>): V3[][] {
  const count = new Map<string, number>();
  for (let t = 0; t + 2 < index.length; t += 3) {
    if (!verts.has(index[t]) || !verts.has(index[t + 1]) || !verts.has(index[t + 2])) continue;
    for (let k = 0; k < 3; k++) {
      const a = index[t + k], b = index[t + ((k + 1) % 3)];
      if (a === b) continue;
      const key = a < b ? `${a}_${b}` : `${b}_${a}`;
      count.set(key, (count.get(key) ?? 0) + 1);
    }
  }
  const adj = new Map<number, number[]>();
  for (const [key, c] of count) {
    if (c !== 1) continue;
    const [a, b] = key.split("_").map(Number);
    (adj.get(a) ?? adj.set(a, []).get(a)!).push(b);
    (adj.get(b) ?? adj.set(b, []).get(b)!).push(a);
  }
  const seen = new Set<number>();
  const out: V3[][] = [];
  for (const s0 of adj.keys()) {
    if (seen.has(s0)) continue;
    const c: number[] = [];
    const st = [s0];
    seen.add(s0);
    while (st.length) {
      const a = st.pop()!;
      c.push(a);
      for (const b of adj.get(a) ?? []) if (!seen.has(b)) (seen.add(b), st.push(b));
    }
    if (c.length >= 6) out.push(c.map((k) => pos[k]));
  }
  return out;
}

/** Straight line through points (centroid + main direction). */
function fitLine(pts: V3[]): { c: V3; d: V3 } {
  const c = scale(pts.reduce((s, p) => add(s, p), [0, 0, 0] as V3), 1 / pts.length);
  // power iteration on the covariance
  let d: V3 = [1, -0.3, 0];
  for (let it = 0; it < 30; it++) {
    let n: V3 = [0, 0, 0];
    for (const p of pts) {
      const q = sub(p, c);
      n = add(n, scale(q, dot(q, d)));
    }
    d = scale(n, 1 / (len(n) || 1));
  }
  return { c, d };
}

/** How a vertex past the wrist splits between the hand and the finger segments. */
function fingerWeights(f: NonNullable<ReturnType<typeof fingersOf>>, wrist: V3, p: V3): { hand: number; bones: [string, number][] } {
  const q = sub(p, wrist);
  const t = dot(q, f.u);
  const wv = dot(q, f.w);
  const L = f.L;
  const seg = (x: number, a: number, b: number, c: number, names: [string, string, string]): [string, number][] => {
    // blend smoothly across each joint (+-3% of the hand)
    const k1 = smooth((x - a + 0.03 * L) / (0.06 * L));
    const k2 = smooth((x - b + 0.03 * L) / (0.06 * L));
    const k3 = smooth((x - c + 0.03 * L) / (0.06 * L));
    return [[names[0], k1 * (1 - k2)], [names[1], k2 * (1 - k3)], [names[2], k3]];
  };
  if (f.thumb && wv > f.thumbEdge && t < 0.75 * L) {
    const s = dot(sub(p, f.thumb.base), f.thumb.dir) / (f.thumb.len || 1);
    const bones = seg(s, 0.1, 0.45, 0.72, ["ThumbMetacarpal", "ThumbProximal", "ThumbDistal"]).filter(([, x]) => x > 0);
    const used = bones.reduce((a, [, x]) => a + x, 0);
    return { hand: 1 - Math.min(1, used), bones };
  }
  const k = f.centers.reduce((b, c, j) => (Math.abs(wv - c) < Math.abs(wv - f.centers[b]) ? j : b), 0);
  const name = FINGERS[k];
  const bones = seg(t, 0.45 * L, 0.66 * L, 0.82 * L, [`${name}Proximal`, `${name}Intermediate`, `${name}Distal`]).filter(([, x]) => x > 0);
  const used = bones.reduce((a, [, x]) => a + x, 0);
  return { hand: 1 - Math.min(1, used), bones };
}

// ---------- the rig ----------

export const RIG_BONES = [
  "hips", "spine", "chest", "upperChest", "neck", "head", "leftEye", "rightEye",
  "leftShoulder", "leftUpperArm", "leftLowerArm", "leftHand", "rightShoulder", "rightUpperArm", "rightLowerArm", "rightHand",
  "leftUpperLeg", "leftLowerLeg", "leftFoot", "leftToes", "rightUpperLeg", "rightLowerLeg", "rightFoot", "rightToes",
  ...(["left", "right"] as const).flatMap((s) => [
    `${s}ThumbMetacarpal`, `${s}ThumbProximal`, `${s}ThumbDistal`,
    ...(["Index", "Middle", "Ring", "Little"] as const).flatMap((f) => [`${s}${f}Proximal`, `${s}${f}Intermediate`, `${s}${f}Distal`] as const),
  ] as const),
] as const;
type Bone = (typeof RIG_BONES)[number];
const PARENT: Partial<Record<Bone, Bone>> = {
  spine: "hips", chest: "spine", upperChest: "chest", neck: "upperChest", head: "neck", leftEye: "head", rightEye: "head",
  leftShoulder: "upperChest", leftUpperArm: "leftShoulder", leftLowerArm: "leftUpperArm", leftHand: "leftLowerArm",
  rightShoulder: "upperChest", rightUpperArm: "rightShoulder", rightLowerArm: "rightUpperArm", rightHand: "rightLowerArm",
  leftUpperLeg: "hips", leftLowerLeg: "leftUpperLeg", leftFoot: "leftLowerLeg", leftToes: "leftFoot",
  rightUpperLeg: "hips", rightLowerLeg: "rightUpperLeg", rightFoot: "rightLowerLeg", rightToes: "rightFoot",
};
for (const s of ["left", "right"] as const) {
  for (const f of ["Thumb", "Index", "Middle", "Ring", "Little"] as const) {
    const segs = f === "Thumb" ? ["Metacarpal", "Proximal", "Distal"] : ["Proximal", "Intermediate", "Distal"];
    segs.forEach((g, k) => (PARENT[`${s}${f}${g}` as Bone] = (k === 0 ? `${s}Hand` : `${s}${f}${segs[k - 1]}`) as Bone));
  }
}

const FINGERS = ["Index", "Middle", "Ring", "Little"] as const;

/**
 * Fingers of one hand, from the shape of the mesh beyond the wrist. Hand frame: u along the arm, w across the hand
 * (the fingers lie side by side along it; +w is the thumb's side, towards the front), n the third axis. The four
 * fingers are the four bands of vertices along w near the fingertips; the thumb is what lies beyond the index on
 * the thumb's side, closer to the wrist.
 */
function fingersOf(pts: V3[], wrist: V3, u: V3) {
  const rel = pts.map((p) => sub(p, wrist));
  const ts = rel.map((q) => dot(q, u));
  const L = maxOf(ts);
  if (!(L > 0.02)) return undefined;
  // width axis: main spread of the hand across the arm; its sign towards the front (+z), where the thumb is
  const perp = rel.map((q, i) => sub(q, scale(u, ts[i])));
  let w = fitLine(perp.map((q) => q)).d;
  if (w[2] < 0) w = scale(w, -1);
  const n: V3 = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
  const ws = perp.map((q) => dot(q, w));
  const ns = perp.map((q) => dot(q, n));
  // the four fingers near their tips (the thumb is shorter)
  const tipIdx = ts.map((t, i) => i).filter((i) => ts[i] > 0.7 * L && ts[i] < 0.96 * L);
  if (tipIdx.length < 12) return undefined;
  const wsTip = tipIdx.map((i) => ws[i]);
  let lo = minOf(wsTip), hi = maxOf(wsTip);
  let centers = [0, 1, 2, 3].map((k) => hi - ((k + 0.5) / 4) * (hi - lo)); // index (thumb side) first
  for (let it = 0; it < 12; it++) {
    const sums = centers.map(() => [0, 0]);
    for (const i of tipIdx) {
      const k = centers.reduce((b, c, j) => (Math.abs(ws[i] - c) < Math.abs(ws[i] - centers[b]) ? j : b), 0);
      sums[k][0] += ws[i];
      sums[k][1]++;
    }
    centers = centers.map((c, k) => (sums[k][1] ? sums[k][0] / sums[k][1] : c));
  }
  const nMean = (k: number) => {
    const sel = tipIdx.filter((i) => centers.reduce((b, c, j) => (Math.abs(ws[i] - c) < Math.abs(ws[i] - centers[b]) ? j : b), 0) === k);
    return sel.length ? sel.reduce((s, i) => s + ns[i], 0) / sel.length : 0;
  };
  const at = (t: number, wv: number, nv: number): V3 => add(add(add(wrist, scale(u, t)), scale(w, wv)), scale(n, nv));
  const joints: Record<string, V3> = {};
  const spacing = Math.abs(centers[0] - centers[3]) / 3 || 0.01;
  FINGERS.forEach((f, k) => {
    const nk = nMean(k);
    joints[`${f}Proximal`] = at(0.45 * L, centers[k], nk);
    joints[`${f}Intermediate`] = at(0.66 * L, centers[k], nk);
    joints[`${f}Distal`] = at(0.82 * L, centers[k], nk);
  });
  // thumb: beyond the index on the thumb's side, in the first part of the hand
  const thumbEdge = centers[0] + 0.6 * spacing;
  const thumbIdx = ts.map((t, i) => i).filter((i) => ws[i] > thumbEdge && ts[i] < 0.75 * L);
  let thumb: { base: V3; dir: V3; len: number } | undefined;
  if (thumbIdx.length >= 8) {
    const tp = thumbIdx.map((i) => pts[i]);
    let { c, d } = fitLine(tp);
    if (dot(d, u) < 0) d = scale(d, -1); // from the wrist out
    const proj = tp.map((p) => dot(sub(p, c), d));
    const a = minOf(proj), b = maxOf(proj);
    const base = add(c, scale(d, a));
    thumb = { base, dir: d, len: b - a };
    joints.ThumbMetacarpal = add(base, scale(d, 0.1 * (b - a)));
    joints.ThumbProximal = add(base, scale(d, 0.45 * (b - a)));
    joints.ThumbDistal = add(base, scale(d, 0.72 * (b - a)));
  }
  return { L, w, n, centers, thumbEdge, thumb, joints, u };
}

export interface RigResult {
  json: RigGltf;
  bin: Buffer;
  /** VRM 1.0 bone name -> node index. */
  humanBones: Record<string, number>;
  joints: Record<string, V3>;
}

/** True when the file has meshes but no skeleton at all. */
/**
 * The model's meshes in world space: one array of points per primitive of each mesh node. `bind`: skinned meshes
 * as they were modelled (their bind pose, the vertices as stored), else as they look at rest (skinning applied).
 */
export function restShape(json: RigGltf, bin: Buffer, bind = false): { node: number; prim: number; pos: V3[]; normal?: V3[]; blend?: M4[] }[] {
  const W = worldMatrices(json);
  const jm = (json.skins ?? []).map((s) => {
    const ibm = s.inverseBindMatrices !== undefined ? readAcc(json, bin, s.inverseBindMatrices) : s.joints.map(() => IDENTITY);
    return s.joints.map((j, k) => mul(W[j], ibm[k]));
  });
  const out: ReturnType<typeof restShape> = [];
  json.nodes.forEach((n, ni) => {
    if (n.mesh === undefined) return;
    json.meshes![n.mesh].primitives.forEach((p, pi) => {
      const local = readAcc(json, bin, p.attributes.POSITION);
      const nrm = p.attributes.NORMAL !== undefined ? readAcc(json, bin, p.attributes.NORMAL) : undefined;
      const skin = n.skin !== undefined ? jm[n.skin] : undefined;
      if (!skin || p.attributes.JOINTS_0 === undefined || p.attributes.WEIGHTS_0 === undefined || bind) {
        const m = skin && bind ? IDENTITY : W[ni]; // (a skinned mesh's own node transform does not apply to it)
        out.push({ node: ni, prim: pi, pos: local.map((v) => apply(m, v)), normal: nrm?.map((v) => dirOf(m, v)), blend: local.map(() => m) });
        return;
      }
      const js = readAcc(json, bin, p.attributes.JOINTS_0);
      const wa = json.accessors![p.attributes.WEIGHTS_0];
      const norm = wa.componentType === 5121 ? 255 : wa.componentType === 5123 ? 65535 : 1;
      const ws = readAcc(json, bin, p.attributes.WEIGHTS_0).map((w) => w.map((x) => x / norm));
      const blend = local.map((_, i) => {
        const m = new Array(16).fill(0);
        let t = 0;
        for (let k = 0; k < 4; k++) {
          const w = ws[i][k];
          if (!w) continue;
          t += w;
          const jmk = skin[js[i][k]] ?? IDENTITY;
          for (let e = 0; e < 16; e++) m[e] += w * jmk[e];
        }
        return t > 0 ? m.map((x) => x / t) : W[ni];
      });
      out.push({ node: ni, prim: pi, pos: local.map((v, i) => apply(blend[i], v)), normal: nrm?.map((v, i) => dirOf(blend[i], v)), blend });
    });
  });
  return out;
}

const IDENTITY: M4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
function dirOf(m: M4, v: number[]): V3 {
  const d: V3 = [0, 1, 2].map((r) => m[r] * v[0] + m[4 + r] * v[1] + m[8 + r] * v[2]) as V3;
  const l = Math.hypot(...d) || 1;
  return [d[0] / l, d[1] / l, d[2] / l];
}

/**
 * Takes the skeleton off a model (its meshes keep the shape they were modelled in), so it
 * can be rigged again from its shape: for models whose skeleton does not match the body (e.g. from an online
 * auto-rigger that put the head joint at the chest). Returns the new BIN chunk.
 */
export function unskin(json: RigGltf, binIn: Buffer): Buffer {
  const W = worldMatrices(json);
  // the shape as modelled: a skeleton that does not fit the body would have bent it out of shape at rest
  const shape = restShape(json, binIn, true);
  let bin = binIn;
  const addAccessor = (data: Buffer, acc: Omit<Acc, "bufferView">) => {
    const r = appendBin(json, bin, data);
    bin = r.bin;
    json.bufferViews!.push({ buffer: 0, byteOffset: r.offset, byteLength: data.length });
    json.accessors!.push({ ...acc, bufferView: json.bufferViews!.length - 1 });
    return json.accessors!.length - 1;
  };
  const vec3 = (pts: V3[], withBounds: boolean) => {
    const b = Buffer.alloc(pts.length * 12);
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    pts.forEach((v, i) => v.forEach((x, c) => {
      b.writeFloatLE(x, i * 12 + c * 4);
      lo[c] = Math.min(lo[c], x);
      hi[c] = Math.max(hi[c], x);
    }));
    return addAccessor(b, { componentType: 5126, count: pts.length, type: "VEC3", ...(withBounds ? { min: lo, max: hi } : {}) });
  };
  const jointSet = new Set((json.skins ?? []).flatMap((s) => s.joints));
  for (const sh of shape) {
    const node = json.nodes[sh.node];
    const prim = json.meshes![node.mesh!].primitives[sh.prim] as Prim & { targets?: Record<string, number>[] };
    if (node.skin === undefined && !prim.attributes.JOINTS_0) continue;
    // the mesh node may sit anywhere: its vertices are stored in its own frame
    const inv = invert(W[sh.node]);
    prim.attributes.POSITION = vec3(sh.pos.map((v) => apply(inv, v)), true);
    if (sh.normal) prim.attributes.NORMAL = vec3(sh.normal.map((v) => dirOf(inv, v)), false);
    // morph targets are offsets in the old bind frame: turn them with each vertex's own skinning
    prim.targets?.forEach((t) => {
      for (const key of ["POSITION", "NORMAL"]) {
        if (t[key] === undefined) continue;
        const d = readAcc(json, binIn, t[key]);
        const turned = d.map((v, i) => {
          const m = mul(inv, sh.blend![i]);
          const r: V3 = [0, 1, 2].map((c) => m[c] * v[0] + m[4 + c] * v[1] + m[8 + c] * v[2]) as V3;
          return r;
        });
        t[key] = vec3(turned, key === "POSITION");
      }
    });
    delete prim.attributes.JOINTS_0;
    delete prim.attributes.WEIGHTS_0;
    delete node.skin;
  }
  json.skins = [];
  // the old skeleton leaves the scene (anything that is not a joint under it moves up to the scene's root)
  const parent = new Map<number, number>();
  json.nodes.forEach((n, i) => n.children?.forEach((c) => parent.set(c, i)));
  const scene = json.scenes?.[json.scene ?? 0];
  const keep = (i: number, under: number | undefined) => {
    // re-attach a non-joint node found below a joint to the first non-joint ancestor (or the scene), keeping its place
    const n = json.nodes[i];
    const w = W[i];
    if (under === undefined) (scene!.nodes ??= []).push(i);
    else (json.nodes[under].children ??= []).push(i);
    const pw = under === undefined ? IDENTITY : W[under];
    n.matrix = mul(invert(pw), w);
    delete n.translation;
    delete n.rotation;
    delete n.scale;
  };
  const walk = (i: number, anchor: number | undefined) => {
    for (const c of [...(json.nodes[i].children ?? [])]) {
      if (!jointSet.has(c)) {
        json.nodes[i].children = json.nodes[i].children!.filter((k) => k !== c);
        keep(c, anchor);
      } else walk(c, anchor);
    }
  };
  for (const j of jointSet) {
    const p = parent.get(j);
    if (p !== undefined && jointSet.has(p)) continue; // only the top of each skeleton
    if (p !== undefined) json.nodes[p].children = json.nodes[p].children!.filter((c) => c !== j);
    else if (scene?.nodes) scene.nodes = scene.nodes.filter((c) => c !== j);
    walk(j, p);
  }
  for (const n of json.nodes) if (n.children && !n.children.length) delete n.children;
  return bin;
}

/** How much of the head's turn clothes reaching up the neck (not the head's own pieces) follow. */
const COLLAR_HEAD = 0.35;

export function needsRig(json: RigGltf): boolean {
  return !json.skins?.length && json.nodes.some((n) => n.mesh !== undefined);
}

/**
 * A long, thin tail sticking straight out behind the body: points far behind most of the mesh, in a narrow beam.
 * Returns the points that belong to it, a chain of joints along it (root at the body) and the weights of a point
 * on it (each stretch follows the joint at its start, blending at the joints; the root blends into the hips).
 */
function tailOf(meshes: V3[][], H: number) {
  const all = meshes.flat();
  const zs = all.map((p) => p[2]).sort((a, b) => a - b);
  const medZ = zs[Math.floor(zs.length / 2)];
  const far = all.filter((p) => p[2] < medZ - 0.3 * H);
  if (far.length < 100) return undefined;
  const x0 = minOf(far.map((p) => p[0])), x1 = maxOf(far.map((p) => p[0]));
  const y0 = minOf(far.map((p) => p[1])), y1 = maxOf(far.map((p) => p[1]));
  if (x1 - x0 > 0.12 * H || y1 - y0 > 0.12 * H) return undefined;
  const mx = 0.3 * (x1 - x0) + 0.01 * H, my = 0.3 * (y1 - y0) + 0.01 * H;
  const near = (p: V3) => p[2] < medZ - 0.12 * H && p[0] > x0 - mx && p[0] < x1 + mx && p[1] > y0 - my && p[1] < y1 + my;
  // (only in the meshes the tail is part of: long hair ending by its root is not tail)
  const set = new Set<V3>();
  for (const m of meshes) if (m.filter((p) => p[2] < medZ - 0.3 * H).length >= 50) for (const p of m) if (near(p)) set.add(p);
  const inTail = (p: V3) => set.has(p);
  const pts = [...set];
  const { c, d: d0 } = fitLine(pts);
  const d: V3 = d0[2] > 0 ? [-d0[0], -d0[1], -d0[2]] : d0; // from the body outwards (backwards)
  const ts = pts.map((p) => dot(sub(p, c), d));
  const t0 = minOf(ts), t1 = maxOf(ts);
  const N = 6;
  const seg = (t1 - t0) / N;
  const at = (t: number): V3 => add(c, scale(d, t));
  const joints = Array.from({ length: N }, (_, k) => at(t0 + k * seg));
  const weights = (p: V3): [string, number][] => {
    const s = (dot(sub(p, c), d) - t0) / seg; // in stretches from the root
    const k = Math.max(0, Math.min(N - 1, Math.floor(s)));
    const f = Math.max(0, Math.min(1, s - k));
    const name = (j: number) => (j < 0 ? "hips" : `tail_${Math.min(N - 1, j)}`);
    if (f > 0.5) return k < N - 1 ? [[name(k), 1.5 - f], [name(k + 1), f - 0.5]] : [[name(k), 1]]; // (the tip follows the last joint)
    return [[name(k), 0.5 + f], [name(k - 1), 0.5 - f]];
  };
  return { inTail, joints, weights };
}

export function autoRig(json: RigGltf, binIn: Buffer): RigResult {
  const W = worldMatrices(json);
  // every primitive, in world space
  const prims: { node: number; mesh: number; prim: number; pos: V3[]; index: number[] }[] = [];
  json.nodes.forEach((n, ni) => {
    if (n.mesh === undefined) return;
    json.meshes![n.mesh].primitives.forEach((p, pi) => {
      const local = readAcc(json, binIn, p.attributes.POSITION);
      const pos = local.map((v) => apply(W[ni], v));
      const index = p.indices !== undefined ? readAcc(json, binIn, p.indices).map((v) => v[0]) : pos.map((_, i) => i);
      prims.push({ node: ni, mesh: n.mesh!, prim: pi, pos, index });
    });
  });
  if (!prims.length) throw new Error("el modelo no tiene mallas");
  const everything = prims.flatMap((p) => p.pos);
  const minY = minOf(everything.map((p) => p[1]));
  const H = maxOf(everything.map((p) => p[1])) - minY;
  // A long tail sticking out behind her (Android 21's): left out when the joints are placed (it would pull the
  // spine back), and given a chain of bones of its own from the hips.
  const tail = tailOf(prims.map((p) => p.pos), H);
  const all = tail ? everything.filter((p) => !tail.inTail(p)) : everything;
  const Y = (f: number) => minY + f * H;
  const cx = (minOf(all.map((p) => p[0])) + maxOf(all.map((p) => p[0]))) / 2;

  // Arms: what sticks out sideways (beyond the hair and the torso), above the waist.
  const armLine = (side: number) => {
    // (not above the shoulders: hair sticking out to the side there, like pigtails, is not an arm)
    const pts = all.filter((p) => (p[0] - cx) * side > 0.17 * H && p[1] > Y(0.45) && p[1] < Y(0.83));
    if (pts.length < 20) throw new Error("no se encuentran los brazos (el modelo debe estar en pose T o A)");
    // (through the middle of each slice across the arm: a wide sleeve or cape would tilt a plain fit of all its
    // points towards the front or back)
    const mids: V3[] = [];
    const med = (a: number[]) => a.sort((x, y) => x - y)[Math.floor(a.length / 2)];
    const step = 0.02 * H;
    const bins = new Map<number, V3[]>();
    for (const p of pts) {
      const k = Math.floor(((p[0] - cx) * side) / step);
      (bins.get(k) ?? bins.set(k, []).get(k)!).push(p);
    }
    // (the innermost quarter can still catch hair or a cape beside the shoulder: left out)
    const reach0 = maxOf(pts.map((p) => (p[0] - cx) * side));
    const inner = 0.17 * H + 0.25 * (reach0 - 0.17 * H);
    for (const b of bins.values()) {
      if (b.length < 3 || med(b.map((p) => (p[0] - cx) * side)) < inner) continue;
      mids.push([med(b.map((p) => p[0])), med(b.map((p) => p[1])), med(b.map((p) => p[2]))]);
    }
    let { c, d } = fitLine(pts);
    // (only when the plain fit runs steeply front to back, which an arm in a T- or A-pose does not)
    const detailed = pts.length > 300 && mids.length >= 5 && Math.abs(d[2]) > 0.35;
    if (detailed) ({ c, d } = fitLine(mids));
    if (detailed) {
      // Its depth (front to back): near the shoulder, long hair falling down the back (or a wide sleeve) would pull
      // it backwards, so the arm runs from the body's middle depth (that of the thighs, where nothing hangs over
      // them) at the shoulder to the middle of its outer half.
      const reach = maxOf(pts.map((p) => (p[0] - cx) * side));
      const outer = pts.filter((p) => (p[0] - cx) * side > (0.17 * H + reach) / 2);
      const thighs = all.filter((p) => p[1] > Y(0.25) && p[1] < Y(0.35)).map((p) => p[2]);
      if (outer.length >= 10 && thighs.length >= 10) {
        const xo = med(outer.map((p) => p[0])), zo = med(outer.map((p) => p[2]));
        const xs = cx + side * 0.1 * H, zs = med(thighs);
        const l = Math.hypot(d[0], d[1]) || 1;
        const dx = d[0] / l, dy = d[1] / l;
        const yo = c[1] + (dy / (dx || 1e-6)) * (xo - c[0]);
        const slope = (zo - zs) / (xo - xs || 1e-6);
        const dd: V3 = [dx, dy, slope * dx];
        d = scale(dd, 1 / len(dd));
        c = [xo, yo, zo];
      }
    }
    if (d[0] * side < 0) d = scale(d, -1); // pointing out, towards the hand
    if (d[1] > 0.5) {
      // A line climbing steeply towards the hand is no arm in a T- or A-pose: long hair hanging beside the body
      // (e.g. Lusamine's) pulled it. The outer half of what sticks out is the arm alone: the line goes through it.
      const reach = maxOf(pts.map((p) => (p[0] - cx) * side));
      const outer = pts.filter((p) => (p[0] - cx) * side > (0.17 * H + reach) / 2);
      if (mids.length >= 5) {
        // (through the middles of the slices across it: the outer half alone is short, and its hand and cuff tilt
        // a line through all its points, which then misses the arm at the shoulder. The slices where the hair still
        // mixes in have their middle well off the arm: the line is the one most of the middles lie on)
        const off = (m: V3, a: V3, u: V3) => len(sub(sub(m, a), scale(u, dot(sub(m, a), u))));
        let best: V3[] = mids;
        let most = 0;
        for (let i = 0; i < mids.length; i++)
          for (let j = i + 1; j < mids.length; j++) {
            const u = sub(mids[j], mids[i]);
            if (len(u) < 0.05 * H) continue;
            // (the closer the middles lie to it, the better: a line tilted onto a cuff or a hand still reaches many)
            const r = mids.map((m) => off(m, mids[i], scale(u, 1 / len(u))) / (0.02 * H));
            const score = r.reduce((a, x) => a + Math.max(0, 1 - x * x), 0);
            if (score > most) [most, best] = [score, mids.filter((_, k) => r[k] < 1)];
          }
        ({ c, d } = fitLine(best.length >= 3 ? best : mids));
        if (d[0] * side < 0) d = scale(d, -1);
      } else if (outer.length >= 20) {
        ({ c, d } = fitLine(outer));
        if (d[0] * side < 0) d = scale(d, -1);
      }
    }
    const tip = pts.reduce((a, b) => (dot(sub(b, c), d) > dot(sub(a, c), d) ? b : a));
    const along = (x: number) => add(c, scale(d, (x - c[0]) / (d[0] || 1e-6))); // point of the line at a given x
    let shoulder = along(cx + side * 0.1 * H);
    let hanging = false;
    const tipOnLine = add(c, scale(d, dot(sub(tip, c), d)));
    const wrist = sub(tipOnLine, scale(d, 0.085 * H));
    if (shoulder[1] > Y(0.86)) {
      // Arms hanging close to the body (a low A-pose): only the forearm sticks out beyond the torso, and its line,
      // drawn back to the shoulder, lands above the head. The arm starts instead where the body widens below the
      // neck (the top of the shoulders), at the body's middle depth; it runs straight from there to the wrist.
      let top = Y(0.75);
      for (let f = 0.86; f > 0.7; f -= 0.01) {
        const band = all.filter((p) => Math.abs(p[1] - Y(f)) < 0.005 * H);
        if (band.some((p) => Math.abs(p[0] - cx) > 0.12 * H)) {
          top = Y(f + 0.01);
          break;
        }
      }
      const thighs = all.filter((p) => p[1] > Y(0.25) && p[1] < Y(0.35)).map((p) => p[2]).sort((a, b) => a - b);
      const z = thighs.length ? thighs[Math.floor(thighs.length / 2)] : wrist[2];
      shoulder = [cx + side * 0.1 * H, top, z];
      d = sub(wrist, shoulder);
      d = scale(d, 1 / len(d));
      hanging = true;
    }
    const elbow = lerp(shoulder, wrist, 0.48);
    return { d, shoulder, elbow, wrist, hanging };
  };
  const armL = armLine(1); // +x: her left (facing +z)
  const armR = armLine(-1);
  // A body slim for its height (a big head, a lot of hair, e.g. Lusamine): the usual place of the shoulders would be
  // out along the arm, which then sticks out level and bends there. They go where the torso ends under the arm.
  // (only for arms held level: hanging or sloping ones cover the side of the torso)
  const slim = new Set<ReturnType<typeof armLine>>();
  const torsoEdge = (side: number, a: ReturnType<typeof armLine>) => {
    const found: number[] = [];
    const cuts = [0.05, 0.06, 0.07, 0.08, 0.09, 0.1].map((f) => a.shoulder[1] - f * H);
    const far = cuts.map(() => 0);
    for (const p of prims)
      for (const verts of pieces(p.pos, p.index)) {
        if (verts.some((i) => p.pos[i][1] > Y(0.9))) continue; // (hair)
        const own = new Set(verts);
        for (let t = 0; t < p.index.length; t += 3) {
          if (!own.has(p.index[t])) continue;
          for (let k = 0; k < 3; k++) {
            const [q, r] = [p.pos[p.index[t + k]], p.pos[p.index[t + ((k + 1) % 3)]]];
            cuts.forEach((y, c) => {
              if (q[1] < y === r[1] < y) return;
              const m = lerp(q, r, (y - q[1]) / (r[1] - q[1]));
              far[c] = Math.max(far[c], (m[0] - cx) * side);
            });
          }
        }
      }
    for (const f of far) if (f > 0.03 * H) found.push(f);
    return found.length >= 4 ? found.sort((x, y) => x - y)[Math.floor(found.length / 2)] : undefined;
  };
  for (const [side, a] of [[1, armL], [-1, armR]] as const) {
    if (a.hanging || Math.abs(a.d[1]) >= 0.2) continue;
    const edge = torsoEdge(side, a);
    if (edge === undefined) continue;
    const x = Math.max(0.055 * H, edge + 0.015 * H);
    if (x > 0.085 * H) continue;
    a.shoulder = add(a.shoulder, scale(a.d, (cx + side * x - a.shoulder[0]) / a.d[0]));
    a.elbow = lerp(a.shoulder, a.wrist, 0.48);
    slim.add(a);
  }
  // Hands: what lies beyond the wrist along the arm (close to its line).
  const handOf = (a: ReturnType<typeof armLine>) => {
    const pts = all.filter((p) => {
      const t = dot(sub(p, a.wrist), a.d);
      const r = len(sub(sub(p, a.wrist), scale(a.d, t)));
      return t > -0.005 * H && t < 0.14 * H && r < 0.06 * H;
    });
    return pts.length > 30 ? fingersOf(pts, a.wrist, a.d) : undefined;
  };
  const handL = handOf(armL);
  const handR = handOf(armR);
  const shoulderY = (armL.shoulder[1] + armR.shoulder[1]) / 2;

  // Legs: below the hem the legs stand apart. Where something covers the middle (skirt or crotch) they end.
  let crotch = Y(0.3);
  for (let f = 0.12; f < 0.6; f += 0.005) {
    const y = Y(f);
    const mid = all.some((p) => Math.abs(p[1] - y) < 0.004 * H && Math.abs(p[0] - cx) < 0.008 * H);
    if (mid) break;
    crotch = y;
  }
  const hipY = Math.min(Y(0.56), Math.max(Y(0.45), crotch + 0.08 * H));
  const legAt = (side: number, y: number): V3 => {
    const pts = all.filter((p) => Math.abs(p[1] - y) < 0.01 * H && (p[0] - cx) * side > 0.004 * H && (p[0] - cx) * side < 0.12 * H);
    if (!pts.length) return [cx + side * 0.05 * H, y, 0];
    return [pts.reduce((s, p) => s + p[0], 0) / pts.length, y, pts.reduce((s, p) => s + p[2], 0) / pts.length];
  };
  const leg = (side: number) => {
    const low = legAt(side, Y(0.1));
    const high = legAt(side, Math.min(crotch - 0.02 * H, Y(0.38)));
    const k = (hipY - low[1]) / (high[1] - low[1] || 1);
    const hip: V3 = [low[0] + (high[0] - low[0]) * k, hipY, low[2] + (high[2] - low[2]) * k];
    if (Math.abs(hip[0] - cx) < 0.03 * H) hip[0] = cx + side * 0.03 * H;
    // (baggy trousers, gathered at the ankles: the line through them would put the hip joint far outside her hip)
    if (Math.abs(hip[0] - cx) > 0.09 * H) hip[0] = cx + side * 0.09 * H;
    const ankle: V3 = [low[0] + (high[0] - low[0]) * ((Y(0.045) - low[1]) / (high[1] - low[1] || 1)), Y(0.045), low[2]];
    const knee = lerp(ankle, hip, 0.5);
    knee[1] += 0.01 * H;
    const foot = all.filter((p) => p[1] < Y(0.03) && (p[0] - cx) * side > 0);
    const front = foot.length ? maxOf(foot.map((p) => p[2])) : ankle[2] + 0.05 * H;
    const toes: V3 = [ankle[0], Y(0.012), ankle[2] + 0.6 * (front - ankle[2])];
    return { hip, knee, ankle, toes };
  };
  const legL = leg(1);
  const legR = leg(-1);

  // Spine, neck and head: heights from the hips and shoulders; depth from the body itself.
  const depthAt = (y: number, halfW: number) => {
    const pts = all.filter((p) => Math.abs(p[1] - y) < 0.01 * H && Math.abs(p[0] - cx) < halfW);
    if (!pts.length) return 0;
    const front = maxOf(pts.map((p) => p[2]));
    let back = minOf(pts.map((p) => p[2]));
    // (deeper than any body, even a big-headed one: long hair spread out far behind her, e.g. Lusamine's, would
    // put the joints behind the body. Only what lies within a body's depth of the front counts then)
    if (front - back > 0.3 * H) back = minOf(pts.filter((p) => p[2] >= front - 0.2 * H).map((p) => p[2]));
    return (front + back) / 2;
  };
  let neckY = shoulderY + 0.025 * H;
  let headY = neckY + 0.04 * H;
  let eyeFloor: number | undefined; // (where the eyes are looked for above, when it is not the head joint)
  // A big head (stylised proportions) reaches lower than usual: the head turns from just below the chin. The chin
  // is where the front of the face steps back to the neck (looking down the middle of the body, below the
  // usual head height): only ever lowers the head.
  {
    const front = (y: number) => {
      const z = all.filter((p) => Math.abs(p[1] - y) < 0.005 * H && Math.abs(p[0] - cx) < 0.015 * H).map((p) => p[2]);
      return z.length >= 3 ? maxOf(z) : undefined;
    };
    let prev = front(headY);
    let found = false;
    let y = headY - 0.01 * H;
    for (; y > shoulderY + 0.03 * H; y -= 0.01 * H) {
      const f = front(y);
      if (f !== undefined && prev !== undefined && f < prev - 0.015 * H) {
        headY = y + 0.005 * H;
        neckY = Math.min(neckY, headY - 0.03 * H);
        found = true;
        break;
      }
      if (f !== undefined) prev = f;
    }
    // (a short neck: the chin can sit just above the shoulders; there, only a clear step back is the chin)
    for (; !found && y > shoulderY + 0.01 * H; y -= 0.01 * H) {
      const f = front(y);
      if (f !== undefined && prev !== undefined && f < prev - 0.018 * H) {
        // (a smaller step: the face goes on down to a high collar, Android 21. The eyes are still looked for as
        // high up as before, the face below them is no longer left to the neck)
        if (f > prev - 0.025 * H) eyeFloor = headY;
        headY = y + 0.005 * H;
        neckY = Math.min(neckY, headY - 0.03 * H);
        found = true;
      }
      if (f !== undefined) prev = f;
    }
  }
  const at = (y: number, halfW = 0.08 * H): V3 => [cx, y, depthAt(y, halfW)];
  const J: Record<string, V3> = {
    hips: at(hipY),
    spine: at(hipY + 0.25 * (shoulderY - hipY)),
    chest: at(hipY + 0.55 * (shoulderY - hipY)),
    upperChest: at(hipY + 0.8 * (shoulderY - hipY)),
    neck: at(neckY, 0.03 * H),
    head: at(headY, 0.05 * H),
  };
  // (hair close behind the neck counts as its depth and pulls these two back, out of the neck)
  J.neck[2] = Math.max(J.neck[2], J.upperChest[2] - 0.04 * H);
  J.head[2] = Math.max(J.head[2], J.neck[2] - 0.03 * H);
  for (const [s, hnd] of [["left", handL], ["right", handR]] as const) {
    if (!hnd) continue;
    for (const [k, v] of Object.entries(hnd.joints)) J[`${s}${k}`] = v;
    if (!hnd.thumb) for (const g of ["Metacarpal", "Proximal", "Distal"]) delete J[`${s}Thumb${g}`];
  }
  for (const [s, a, l] of [["left", armL, legL], ["right", armR, legR]] as const) {
    const side = s === "left" ? 1 : -1;
    J[`${s}Shoulder`] = [cx + side * 0.025 * H, shoulderY - 0.005 * H, J.upperChest[2]];
    J[`${s}UpperArm`] = a.shoulder;
    J[`${s}LowerArm`] = a.elbow;
    J[`${s}Hand`] = a.wrist;
    J[`${s}UpperLeg`] = l.hip;
    J[`${s}LowerLeg`] = l.knee;
    J[`${s}Foot`] = l.ankle;
    J[`${s}Toes`] = l.toes;
  }

  // Pieces of the mesh: those that reach the top of the head move with it (hair, face, eyes, ornaments).
  // (not a piece lying all along an arm held out, beyond the shoulder: a cuff or a part of the hand of an arm
  // held higher than a low head joint, e.g. Lusamine's, stayed in the air when the arm came down)
  const alongArm = (pos: V3[], verts: number[]) =>
    [armL, armR].some((a) =>
      verts.every((i) => {
        const q = sub(pos[i], a.shoulder);
        const t = dot(q, a.d);
        return t > 0.02 * H && len(sub(q, scale(a.d, t))) < 0.08 * H;
      }),
    );
  const allPieces: (Piece & { headPart: boolean })[] = [];
  for (const p of prims) {
    for (const verts of pieces(p.pos, p.index)) {
      const ys = verts.map((i) => p.pos[i][1]);
      const top = maxOf(ys);
      const bottom = minOf(ys);
      // (a piece wholly above the head joint goes with the head, however big: a face just above it, on a big head
      // whose joint sits low, e.g. Lusamine's, followed it only a third of the way, as a collar does)
      const head = top > Y(0.9) || bottom > headY;
      allPieces.push({ prim: p, verts, top, bottom, headPart: head && !(top < Y(0.9) && alongArm(p.pos, verts)) });
    }
  }
  // The skin as one piece (face and neck joined to the arms and hands, e.g. Columbina's model): it reaches the
  // top of the head, but it is not hair. A piece that wraps both forearms is body: the head moves what is above
  // the head joint, the rest is skinned like the body (arms, shoulders, neck).
  const wrapsForearm = (pc: { prim: { pos: V3[] }; verts: number[] }, a: ReturnType<typeof armLine>) => {
    const span = dot(sub(a.wrist, a.elbow), a.d);
    let n = 0;
    for (const i of pc.verts) {
      const q = sub(pc.prim.pos[i], a.elbow);
      const t = dot(q, a.d);
      if (t > 0.1 * span && t < 0.9 * span && len(sub(q, scale(a.d, t))) < 0.03 * H) n++;
    }
    return n >= 20;
  };
  // (the face's lower half, in front in the middle: the chin, the mouth; hair does not hang there)
  const hasChin = (pc: { prim: { pos: V3[] }; verts: number[] }) => {
    let face = 0;
    for (const i of pc.verts) {
      const q = pc.prim.pos[i];
      if (Math.abs(q[0] - cx) < 0.02 * H && q[1] > J.head[1] - 0.04 * H && q[1] < J.head[1] + 0.02 * H && q[2] > J.head[2] + 0.03 * H) face++;
    }
    return face >= 10;
  };
  // ...or that wraps all the way around the chest (the skin of the torso joined to the head, e.g. Android 21's
  // model): hair hangs down the back and the sides, it does not close around the front of the body
  const wrapsChest = (pc: { prim: { pos: V3[] }; verts: number[] }) => {
    const y0 = J.chest[1], y1 = J.upperChest[1];
    const sectors = new Set<number>();
    let zc = 0, n = 0;
    for (const i of pc.verts) { const q = pc.prim.pos[i]; if (q[1] > y0 && q[1] < y1 && Math.abs(q[0] - cx) < 0.12 * H) { zc += q[2]; n++; } }
    if (n < 40) return false;
    zc /= n;
    // (across the body's middle, on both sides of it)
    const xs = pc.verts.filter((i) => pc.prim.pos[i][1] > y0 && pc.prim.pos[i][1] < y1).map((i) => pc.prim.pos[i][0]);
    if (!(minOf(xs) < cx - 0.04 * H && maxOf(xs) > cx + 0.04 * H)) return false;
    // (and the face's lower half: hair does not hang there)
    if (!hasChin(pc)) return false;
    for (const i of pc.verts) {
      const q = pc.prim.pos[i];
      if (q[1] <= y0 || q[1] >= y1) continue;
      const r = Math.hypot(q[0] - cx, q[2] - zc);
      if (r > 0.12 * H) continue;
      sectors.add(Math.floor(((Math.atan2(q[2] - zc, q[0] - cx) + Math.PI) / (2 * Math.PI)) * 16) % 16);
    }
    return sectors.size >= 15;
  };
  // ...or the skin of the throat and the neckline, joined up under the chin to the inside of the head (Tsunade's
  // model): it reaches the top of the head, and it hangs below the neck like long hair, so it got swinging hair
  // bones and her throat came away in flaps. Hair does not cover the middle of the throat and the neckline in
  // front, and this piece stops above the chest (a braid worn in front hangs lower).
  const coversThroat = (pc: { prim: { pos: V3[] }; verts: number[]; bottom: number }) => {
    if (pc.bottom < J.chest[1]) return false;
    let n = 0;
    for (const i of pc.verts) {
      const q = pc.prim.pos[i];
      if (Math.abs(q[0] - cx) < 0.02 * H && q[1] > J.upperChest[1] - 0.04 * H && q[1] < J.neck[1] && q[2] > J.neck[2] + 0.03 * H) n++;
    }
    return n >= 8;
  };
  const bodySkin = new Set(allPieces.filter((pc) => pc.headPart && ((wrapsForearm(pc, armL) && wrapsForearm(pc, armR)) || wrapsChest(pc) || coversThroat(pc))));
  for (const pc of bodySkin) pc.headPart = false;

  // Eyes: a mirrored pair of openings in the face (pieces of the head), at eye height.
  const eyeHoles: { c: V3; w: number; box: number[] }[] = [];
  for (const p of prims) {
    for (const h of holes(p.pos, p.index)) {
      const xs = h.map((q) => q[0]);
      const ys = h.map((q) => q[1]);
      const w = maxOf(xs) - minOf(xs);
      const hh = maxOf(ys) - minOf(ys);
      const c: V3 = [(maxOf(xs) + minOf(xs)) / 2, (maxOf(ys) + minOf(ys)) / 2, maxOf(h.map((q) => q[2]))];
      // eyes sit in the upper half of the head (an anime head is about 1/6-1/7 of the height), near the middle
      if (c[1] < Math.max((eyeFloor ?? headY) + 0.03 * H, Y(0.85)) || c[1] > Y(0.97) || w < 0.01 * H || w > 0.06 * H || hh < 0.006 * H) continue;
      if (Math.abs(c[0] - cx) < 0.008 * H || Math.abs(c[0] - cx) > 0.05 * H) continue;
      if (hh > 0.04 * H || hh > 1.3 * w) continue; // gaps between strands of hair are long and narrow
      eyeHoles.push({ c, w, box: [minOf(xs), maxOf(xs), minOf(ys), maxOf(ys)] });
    }
  }
  let eyePair: [V3, V3] | undefined;
  let best = Infinity;
  for (const a of eyeHoles) for (const b of eyeHoles) {
    if (a.c[0] - cx <= 0 || b.c[0] - cx >= 0) continue;
    const mirror = Math.abs(a.c[0] - cx + (b.c[0] - cx)) + Math.abs(a.c[1] - b.c[1]) + Math.abs(a.c[2] - b.c[2]);
    // An eye is layered: its opening holds more openings (eye white, iris, eyelid patches); a hole in the hair
    // does not. So the symmetric pair with the most holes inside it, then the biggest.
    const nested = (e: { box: number[] }) => eyeHoles.filter((o) => o.c[0] > e.box[0] && o.c[0] < e.box[1] && o.c[1] > e.box[2] && o.c[1] < e.box[3]).length;
    const score = -Math.min(nested(a), nested(b)) * 1000 - (a.w + b.w) / H;
    if (mirror < 0.006 * H && score < best) {
      best = score;
      eyePair = [a.c, b.c];
    }
  }
  // No eye openings (the eyes sit in front of a closed face, as separate small meshes): a mirrored pair of small
  // pieces of the head at eye height, towards the front. They (and what lies on them: highlights) turn with the
  // eye bones, so she can look around.
  const eyePieces = new Map<Piece, "leftEye" | "rightEye">();
  let eyeHalves = false;
  let mouthBand: { at: V3; w: number } | undefined;
  const bridges = new Set<Piece>(); // (the middle of a band cut in halves: stays with the head)
  const eyeBoxes: { bone: "leftEye" | "rightEye"; box: number[]; z: number }[] = [];
  if (!eyePair) {
    const hx = J.head[0];
    const smallOf = (off = 0.008, minW = 0.008) => allPieces
      .filter((pc) => pc.headPart && pc.verts.length >= 8)
      .map((pc) => {
        const P = pc.verts.map((i) => pc.prim.pos[i]);
        const xs = P.map((q) => q[0]), ys = P.map((q) => q[1]);
        const w = maxOf(xs) - minOf(xs), hh = maxOf(ys) - minOf(ys);
        const c: V3 = [(maxOf(xs) + minOf(xs)) / 2, (maxOf(ys) + minOf(ys)) / 2, P.reduce((s2, q) => s2 + q[2], 0) / P.length];
        return { pc, c, w, hh, box: [minOf(xs), maxOf(xs), minOf(ys), maxOf(ys)] };
      })
      .filter((e) => e.w > minW * H && e.w < 0.05 * H && e.hh < 0.035 * H && e.c[1] > Math.max((eyeFloor ?? headY) + 0.02 * H, Y(0.8)) && e.c[1] < Y(0.97))
      .filter((e) => Math.abs(e.c[0] - hx) > off * H && Math.abs(e.c[0] - hx) < 0.05 * H);
    type Small = ReturnType<typeof smallOf>[number];
    const pairOf = (small: Small[], byFront: boolean) => {
      let bestPair: [Small, Small] | undefined;
      let bestScore = -Infinity;
      for (const a of small) for (const b of small) {
        if (a.c[0] - hx <= 0 || b.c[0] - hx >= 0) continue;
        // mirrored about the face's middle (the head's line; the whole model's middle can be off, e.g. a held object)
        if (Math.abs((a.c[0] + b.c[0]) / 2 - hx) > 0.015 * H) continue;
        const mirror = Math.abs(a.c[1] - b.c[1]) + Math.abs(a.c[2] - b.c[2]) + Math.abs(a.w - b.w);
        if (mirror > 0.008 * H) continue;
        if (!byFront && (a.w < 0.008 * H || b.w < 0.008 * H)) continue;
        // big, and in front; for bands, the one with bands lying on it (its lashes, in front of it)
        const lashes = (e: Small) => small.filter((o) => o !== e && o.c[2] > e.c[2] && o.c[0] > e.box[0] && o.c[0] < e.box[1] && o.c[1] > e.box[2] - 0.5 * e.hh && o.c[1] < e.box[3] + 0.5 * e.hh).length;
        const score = a.pc.verts.length + b.pc.verts.length + (byFront ? 1000 * (a.c[2] + b.c[2]) : 1e6 * Math.min(lashes(a), lashes(b)));
        if (score > bestScore) (bestScore = score), (bestPair = [a, b]);
      }
      return bestPair;
    };
    let small = smallOf();
    let bestPair = pairOf(small, true);
    // Both eyes drawn on one strip across the face (low-poly game models: the eyes painted on a band, the lashes on
    // bands in front of it): each band is cut at the face's middle into a left and a right half (the bit over the
    // nose stays with the head), and the halves are paired like separate eyes. The biggest band is the eyes; the
    // thinner bands lying on them are the lashes (lids), not part of the eye.
    let halves = false;
    const cut = new Set<Piece>();
    if (!bestPair) {
      const split = new Map<Piece, number[]>(); // (each band as it was, to put back if no eyes are found)
      for (const pc of allPieces) {
        if (!pc.headPart || pc.verts.length < 16 || pc.verts.length > 2000) continue;
        const xs = pc.verts.map((i) => pc.prim.pos[i][0]), ys = pc.verts.map((i) => pc.prim.pos[i][1]);
        const w = maxOf(xs) - minOf(xs), hh = maxOf(ys) - minOf(ys), cy = (maxOf(ys) + minOf(ys)) / 2;
        if (Math.abs((maxOf(xs) + minOf(xs)) / 2 - hx) > 0.003 * H || w < 0.016 * H || w > 0.1 * H || hh > 0.035 * H || hh > 0.5 * w) continue;
        if (cy < Math.max((eyeFloor ?? headY) + 0.02 * H, Y(0.8)) || cy > Y(0.97)) continue;
        // (a band low on the face is the mouth: lips and teeth drawn on a strip, with the lips' strip in front of it
        // like lashes. The eyes are a good way up from the jaw towards the top of the head; Tsunade's mouth band was
        // taken for her eyes, and her mouth blinked while her eyes stayed open)
        if (cy < (eyeFloor ?? headY) + 0.3 * (Y(1) - (eyeFloor ?? headY))) {
          // (kept as the place of her mouth, for the mouth the app draws there when she speaks)
          const front = maxOf(pc.verts.map((i) => pc.prim.pos[i][2]));
          if (!mouthBand || w > mouthBand.w) mouthBand = { at: [(maxOf(xs) + minOf(xs)) / 2, cy, front], w };
          continue;
        }
        const mid = 0.1 * (w / 2);
        const l = pc.verts.filter((i) => pc.prim.pos[i][0] > hx + mid), r = pc.verts.filter((i) => pc.prim.pos[i][0] < hx - mid);
        if (l.length < 8 || r.length < 8) continue;
        const part = (verts: number[]) => { const yv = verts.map((i) => pc.prim.pos[i][1]); return { ...pc, verts, top: maxOf(yv), bottom: minOf(yv) }; };
        split.set(pc, pc.verts);
        const [pl, pr] = [part(l), part(r)];
        allPieces.push(pl, pr);
        cut.add(pl).add(pr);
        pc.verts = pc.verts.filter((i) => Math.abs(pc.prim.pos[i][0] - hx) <= mid);
        bridges.add(pc);
      }
      if (split.size) {
        small = smallOf(0.005, 0.004); // (the halves of a lash band: close over the nose, thin)
        bestPair = pairOf(small, false);
        halves = eyeHalves = !!bestPair;
        if (!bestPair) {
          for (const pc of cut) allPieces.splice(allPieces.indexOf(pc as (typeof allPieces)[number]), 1);
          for (const [pc, verts] of split) pc.verts = verts;
          cut.clear();
          bridges.clear();
        }
      }
    }
    if (bestPair) {
      eyePair = [bestPair[0].c, bestPair[1].c];
      // the eye pieces, and small pieces lying within them (iris, highlights)
      for (const [e, bone] of [[bestPair[0], "leftEye"], [bestPair[1], "rightEye"]] as const) {
        for (const o of small) {
          if (!(o.c[0] >= e.box[0] && o.c[0] <= e.box[1] && o.c[1] >= e.box[2] && o.c[1] <= e.box[3])) continue;
          // (a piece wider than the eye and off its middle is a lid or lash strip over it, not part of the eye)
          if (o.w > e.w * 1.5 && Math.abs(o.c[1] - e.c[1]) > 0.25 * e.hh) continue;
          // (halves of bands: only what is much smaller than the eye lies on it; a band as wide is a lash strip)
          if (halves && o !== e && (o.w > 0.7 * e.w || cut.has(o.pc))) continue;
          eyePieces.set(o.pc, bone);
        }
        eyePieces.set(e.pc, bone);
        eyeBoxes.push({ bone, box: e.box, z: e.c[2] });
      }
      eyePair = [[eyePair[0][0], eyePair[0][1], eyePair[0][2] + 0.012 * H], [eyePair[1][0], eyePair[1][1], eyePair[1][2] + 0.012 * H]]; // (centre of the eyeball: just behind)
    }
  }
  if (eyePair) {
    J.leftEye = [eyePair[0][0], eyePair[0][1], eyePair[0][2] - 0.012 * H];
    J.rightEye = [eyePair[1][0], eyePair[1][1], eyePair[1][2] - 0.012 * H];
  }

  // Hair that hangs below the neck: chains of bones around the head (one every 36 degrees where there is hair),
  // so it can swing (spring physics in the app). Short hair and the face stay with the head.
  const hairPiece = (pc: { headPart: boolean; bottom: number }) => pc.headPart && pc.bottom < neckY;
  const rootY = J.head[1] + 0.04 * H; // about ear height: above it the hair lies on the head
  const hc = J.head;
  const angleOf = (p: V3) => Math.atan2(p[0] - hc[0], p[2] - hc[2]);
  const BINS = 10;
  const binOf = (a: number) => ((Math.floor(((a + Math.PI) / (2 * Math.PI)) * BINS) % BINS) + BINS) % BINS;
  const hairPts: V3[][] = Array.from({ length: BINS }, () => []);
  for (const pc of allPieces) {
    if (!hairPiece(pc)) continue;
    for (const i of pc.verts) {
      const v = pc.prim.pos[i];
      if (v[1] < rootY) hairPts[binOf(angleOf(v))].push(v);
    }
  }
  const chains: { bin: number; names: string[]; ys: number[] }[] = [];
  const PARENTS: Record<string, string> = { ...(PARENT as Record<string, string>) };
  hairPts.forEach((pts, bin) => {
    if (pts.length < 30) return;
    const bottom = minOf(pts.map((v) => v[1]));
    if (rootY - bottom < 0.06 * H) return;
    const ys = [0, 0.16, 0.33, 0.5, 0.66, 0.82, 0.96].map((f) => rootY - f * (rootY - bottom));
    const names: string[] = [];
    let prev: V3 | undefined;
    ys.forEach((y, k) => {
      const near = pts.filter((v) => Math.abs(v[1] - y) < 0.03 * H);
      const at: V3 = near.length
        ? [near.reduce((a, v) => a + v[0], 0) / near.length, y, near.reduce((a, v) => a + v[2], 0) / near.length]
        : prev ? [prev[0], y, prev[2]] : [hc[0], y, hc[2]];
      const name = `hair_${bin}_${k}`;
      J[name] = at;
      PARENTS[name] = k === 0 ? "head" : `hair_${bin}_${k - 1}`;
      names.push(name);
      prev = at;
    });
    chains.push({ bin, names, ys });
  });
  const hairBones = chains.flatMap((c) => c.names);

  // Eyelids for eyes made of separate pieces (they have no lids of their own: the lashes above and below them are
  // thin strips on the face). The strips of lashes just above each eye get a bone, and those just below another:
  // the app brings them together to close the eye (blink, smiling eyes, a squint) while the eye flattens under
  // them, instead of only squashing the eye.
  const lidPieces = new Map<Piece, string>();
  const lidBones: string[] = [];
  for (const { bone, box, z } of eyeBoxes) {
    const side = bone === "leftEye" ? "left" : "right";
    const w = box[1] - box[0], h = box[3] - box[2], cyE = (box[2] + box[3]) / 2;
    // (the widest piece of the eye: an eye white around a small iris; lash strips span it)
    let wEye = w;
    for (const [pc, b] of eyePieces) if (b === bone) { const xs = pc.verts.map((i) => pc.prim.pos[i][0]); wEye = Math.max(wEye, maxOf(xs) - minOf(xs)); }
    // (lash bands cut in halves hug the eye's middle more closely)
    const m = eyeHalves ? 0.1 : 0.2;
    for (const [lid, lo, hi] of [["UpperLid", cyE + m * h, box[3] + 0.5 * h], ["LowerLid", box[2] - 0.5 * h, cyE - m * h]] as const) {
      const found: { pc: (typeof allPieces)[number]; c: V3 }[] = [];
      for (const pc of allPieces) {
        if (!pc.headPart || eyePieces.has(pc) || bridges.has(pc) || pc.verts.length > 200) continue;
        const P = pc.verts.map((i) => pc.prim.pos[i]);
        const c: V3 = [0, 1, 2].map((k) => P.reduce((a, q) => a + q[k], 0) / P.length) as V3;
        if (c[0] < box[0] - 0.4 * w || c[0] > box[1] + 0.4 * w || c[1] < lo || c[1] > hi || c[2] < z - 0.01 * H) continue;
        const xs = P.map((q) => q[0]);
        if (maxOf(xs) - minOf(xs) > 2 * wEye) continue; // (not a strip across the face)
        // (on this eye's side of the face: not a mark between the eyes, like Tsunade's diamond on her forehead)
        const ex = (box[0] + box[1]) / 2 - J.head[0];
        if ((c[0] - J.head[0]) * Math.sign(ex) < 0.4 * Math.abs(ex)) continue;
        found.push({ pc, c });
      }
      if (!found.length) continue;
      const name = `${side}${lid}`;
      J[name] = [0, 1, 2].map((k) => found.reduce((a, f) => a + f.c[k], 0) / found.length) as V3;
      PARENTS[name] = "head";
      lidBones.push(name);
      for (const f of found) lidPieces.set(f.pc, name);
    }
  }

  // A mouth for eyes made of separate pieces (Columbina): the lips are modelled closed, with a slit between them
  // (open edges along the lip line, the lower lip's just under the upper's), the teeth and tongue behind. A jaw
  // bone takes the lower lip (fading towards the corners and the chin), the lower teeth and half the tongue, so
  // the app can open her mouth when she speaks.
  const jawOf = new Map<unknown, Map<number, number>>();
  let jawAt: V3 | undefined;
  if (eyeBoxes.length === 2) {
    const hx = (eyeBoxes[0].box[0] + eyeBoxes[0].box[1] + eyeBoxes[1].box[0] + eyeBoxes[1].box[1]) / 4; // (the face's middle)
    const eyeY = (eyeBoxes[0].box[2] + eyeBoxes[0].box[3] + eyeBoxes[1].box[2] + eyeBoxes[1].box[3]) / 4;
    const eyeZ = Math.min(eyeBoxes[0].z, eyeBoxes[1].z);
    let best: { pc: (typeof allPieces)[number]; lx: number; rx: number; cy: number; cz: number } | undefined;
    for (const pc of allPieces) {
      if (!pc.headPart || eyePieces.has(pc) || pc.verts.length > 3000) continue;
      const P = pc.verts.map((k) => pc.prim.pos[k]);
      const cyP = (minOf(P.map((q) => q[1])) + maxOf(P.map((q) => q[1]))) / 2;
      if (cyP > eyeY - 0.02 * H || cyP < eyeY - 0.15 * H) continue;
      if (Math.abs((minOf(P.map((q) => q[0])) + maxOf(P.map((q) => q[0]))) / 2 - hx) > 0.01 * H) continue;
      for (const loop of openLoops(pc.prim.pos, pc.prim.index, new Set(pc.verts))) {
        const xs = loop.map((q) => q[0]), ys = loop.map((q) => q[1]);
        const w = maxOf(xs) - minOf(xs), hh = maxOf(ys) - minOf(ys);
        if (w < 0.008 * H || w > 0.06 * H || hh > 0.1 * w || Math.abs((maxOf(xs) + minOf(xs)) / 2 - hx) > 0.005 * H) continue;
        const cz = maxOf(loop.map((q) => q[2]));
        if (cz < eyeZ - 0.03 * H) continue;
        if (!best || w > best.rx - best.lx) best = { pc, lx: minOf(xs), rx: maxOf(xs), cy: (minOf(ys) + maxOf(ys)) / 2, cz };
      }
    }
    if (best) {
      const { lx, rx, cy, cz } = best;
      const mcx = (lx + rx) / 2, half = (rx - lx) / 2;
      const put = (prim: unknown, k: number, w: number) => w > 0.01 && (jawOf.get(prim) ?? jawOf.set(prim, new Map()).get(prim)!).set(k, w);
      for (const pc of allPieces) {
        if (!pc.headPart || eyePieces.has(pc) || lidPieces.has(pc) || hairPiece(pc)) continue;
        const P = pc.verts.map((k) => pc.prim.pos[k]);
        const mn = [0, 1, 2].map((k) => minOf(P.map((q) => q[k]))), mx = [0, 1, 2].map((k) => maxOf(P.map((q) => q[k])));
        if (mx[0] < mcx - 2.5 * half || mn[0] > mcx + 2.5 * half || mn[1] > cy + half || mx[1] < cy - 3 * half) continue;
        // (small pieces inside the mouth, behind the lips: the lower teeth go with the jaw, the tongue halfway)
        if (pc !== best.pc && mn[0] > mcx - 1.3 * half && mx[0] < mcx + 1.3 * half && mn[1] > cy - half && mx[1] < cy + half && mx[2] <= cz + 0.002 * H) {
          const c = (mn[1] + mx[1]) / 2;
          const w = c < cy - 0.1 * half ? 1 : c < cy + 0.1 * half ? 0.5 : 0;
          for (const k of pc.verts) put(pc.prim, k, w);
          continue;
        }
        for (const k of pc.verts) {
          const q = pc.prim.pos[k];
          const depth = cy - q[1];
          if (depth <= 0) continue;
          const width = half * (1 + 0.9 * Math.min(1, depth / half));
          const wx = Math.max(0, 1 - ((q[0] - mcx) / width) ** 2);
          const wy = depth < 0.3 * half ? 1 : Math.max(0, 1 - (depth - 0.3 * half) / (1.5 * half));
          const wz = smooth((q[2] - (cz - 1.5 * half)) / (0.7 * half));
          put(pc.prim, k, wx * wy * wz);
        }
      }
      jawAt = [mcx, cy - 0.5 * half, cz - 1.5 * half];
    }
  }
  if (jawAt) {
    J.jaw = jawAt;
    PARENTS.jaw = "head";
  }
  // A mouth only painted, on a strip of its own low on the face: a bone with nothing on it marks where it is.
  const mouthMark = !jawAt && eyeHalves && mouthBand && mouthBand.at[1] < J.leftEye[1] ? mouthBand.at : undefined;
  if (mouthMark) {
    J.mouth = mouthMark;
    PARENTS.mouth = "head";
  }
  const tailBones: string[] = [];
  if (tail) {
    tail.joints.forEach((q, k) => {
      const name = `tail_${k}`;
      J[name] = q;
      PARENTS[name] = k === 0 ? "hips" : `tail_${k - 1}`;
      tailBones.push(name);
    });
  }
  const bones = [...RIG_BONES.filter((b) => J[b]), ...hairBones, ...lidBones, ...(jawAt ? ["jaw"] : []), ...(mouthMark ? ["mouth"] : []), ...tailBones];
  const bi = new Map<string, number>(bones.map((b, i) => [b, i]));

  // (an arm hanging by the body: its sleeve, which the line through the middle of the arm reaches less well, is
  // taken whole, up to the gap between it and the body)
  const armRadius = (a: ReturnType<typeof armLine>, t: number) => (a.hanging ? 0.053 : 0.045) * H + 0.025 * H * smooth(1 - t / (0.08 * H)); // wider at the shoulder (sleeves), not the chest
  const LOOSE = 0.03;
  // A piece is loose cloth around an arm when, along the arm, it lies on the arm and also, with no gap, just
  // beyond it (a fitted sleeve or the torso leave a gap there).
  const looseOn = (pc: { prim: { pos: V3[] }; verts: number[] }, a: ReturnType<typeof armLine>, side: number) => {
    const tW = dot(sub(a.wrist, a.shoulder), a.d);
    let on = 0, band = 0, upper = 0;
    for (const i of pc.verts) {
      const q = pc.prim.pos[i];
      if ((q[0] - cx) * side < 0.05 * H) continue;
      const v = sub(q, a.shoulder);
      const t = dot(v, a.d);
      if (t < 0.25 * tW || t > 1.1 * tW) continue;
      const r = len(sub(v, scale(a.d, t)));
      const rad = armRadius(a, t);
      if (r < rad) on++;
      else if (r < rad + LOOSE * H) band++;
      if (t < 0.5 * tW && r < rad + LOOSE * H) upper++;
    }
    // (cloth that reaches up the arm: bracelets and cuffs at the wrist are not loose cloth)
    return on >= 20 && band >= 0.3 * on && upper >= 10;
  };

  // ---------- weights ----------
  const weightsOf = (p: V3, part: number, loose?: { left: boolean; right: boolean }, feetJoined = false, skin = false, lid?: string): [string, number][] => {
    const headPart = part === 1 || part === 2;
    const w = new Map<string, number>();
    const put = (b: string, v: number) => v > 0 && w.set(b, (w.get(b) ?? 0) + v);
    if (part === 4 || part === 5) {
      put(part === 4 ? "leftEye" : "rightEye", 1);
      return [...w];
    }
    if (lid) {
      put(lid, 1);
      return [...w];
    }
    if (part === 2 && chains.length && p[1] < rootY + 0.02 * H) {
      // hanging hair: the two nearest chains around the head, and along each chain by height
      const a = angleOf(p);
      const angDist = (c: { bin: number }) => {
        const mid = -Math.PI + ((c.bin + 0.5) / BINS) * 2 * Math.PI;
        let d = Math.abs(a - mid);
        if (d > Math.PI) d = 2 * Math.PI - d;
        return d;
      };
      const near = [...chains].sort((x, y) => angDist(x) - angDist(y)).slice(0, 2);
      const d0 = angDist(near[0]);
      const d1 = near[1] ? angDist(near[1]) : Infinity;
      const w0 = near[1] ? d1 / (d0 + d1 || 1) : 1;
      const root = smooth((rootY + 0.02 * H - p[1]) / (0.04 * H)); // blends in from the head
      put("head", 1 - root);
      near.forEach((c, ci) => {
        const k = ci === 0 ? w0 : 1 - w0;
        const ys = c.ys;
        if (p[1] >= ys[0]) return put(c.names[0], root * k);
        for (let j = 0; j < ys.length - 1; j++) {
          if (p[1] >= ys[j + 1]) {
            const t = (ys[j] - p[1]) / (ys[j] - ys[j + 1] || 1);
            put(c.names[j], root * k * (1 - t));
            put(c.names[j + 1], root * k * t);
            return;
          }
        }
        put(c.names[ys.length - 1], root * k);
      });
      return [...w];
    }
    if (headPart) {
      // long hair below the neck follows the chest more and more (but stays mostly the head's: it is not body)
      const a = 0.45 * smooth((neckY - p[1]) / (0.15 * H));
      put("head", 1 - a);
      put("upperChest", a);
      return [...w];
    }
    // spine chain by height
    const spine = (k: number) => {
      const chain: [string, number][] = [["hips", J.hips[1]], ["spine", J.spine[1]], ["chest", J.chest[1]], ["upperChest", J.upperChest[1]], ["neck", J.neck[1]], ["head", J.head[1]]];
      const y = p[1];
      if (y <= chain[0][1]) return put("hips", k);
      for (let i = 0; i < chain.length - 1; i++) {
        const [a, ya] = chain[i];
        const [b, yb] = chain[i + 1];
        if (y <= yb) {
          // (clothes up the neck, a high collar, follow the head only a little: it turns inside them)
          // (straight blend up the spine: a turn of the upper body spreads evenly over the waist instead of
          // twisting in a band at each joint)
          const f = (y - ya) / (yb - ya);
          const t = (b === "head" ? smooth(f) * COLLAR_HEAD : f);
          put(a, k * (1 - t));
          put(b, k * t);
          return;
        }
      }
      put("neck", k * (1 - COLLAR_HEAD));
      put("head", k * COLLAR_HEAD);
    };
    // arms
    for (const [s, a] of [["left", armL], ["right", armR]] as const) {
      const side = s === "left" ? 1 : -1;
      if ((p[0] - cx) * side < 0.05 * H) continue;
      const t = dot(sub(p, a.shoulder), a.d);
      const r = len(sub(sub(p, a.shoulder), scale(a.d, t)));
      // (the skin piece of arms, neck and face has no torso below the shoulders: all of it there is arm and hand,
      // the back of a hand that rests against the hip included)
      const radius = armRadius(a, t) * (skin ? 1.6 : 1);
      // (loose cloth around the arm, a shawl or cape with no gap between what lies on the arm and what hangs
      // beside it: it goes over to the arm gradually, so it bends instead of tearing apart along a line)
      const lo = loose?.[s] ? LOOSE * H : 0;
      // (the tip of a thumb sticking out of the arm's line, beyond the hand's radius, is hand all the same)
      const fing = s === "left" ? handL : handR;
      const onThumb = (() => {
        const th = fing?.thumb;
        if (!th) return false;
        const k = Math.min(1.15 * th.len, Math.max(0, dot(sub(p, th.base), th.dir)));
        return len(sub(p, add(th.base, scale(th.dir, k)))) < 0.02 * H;
      })();
      if (t < -0.03 * H || (r > radius + lo && !onThumb)) continue;
      // (the sleeve as a whole goes with the arm: a long blend lets it lag behind and stretch like rubber; only its
      // last stretch, out where the loose cloth meets what hangs beside the arm, blends into the body)
      const fall = lo ? smooth((radius + lo - r) / (0.5 * lo)) : 1;
      const tE = dot(sub(a.elbow, a.shoulder), a.d);
      const tW = dot(sub(a.wrist, a.shoulder), a.d);
      // body -> arm over the whole shoulder (a short blend creases and stretches the skin as the arm comes down)
      // ... and only beside the body: the chest under the shoulder lies along the arm's line too (a sloping A-pose
      // arm), but it is torso
      const lateral = (p[0] - cx) * side;
      const beside = smooth((lateral - ((a.shoulder[0] - cx) * side - (slim.has(a) ? 0.05 : 0.035) * H)) / (0.045 * H));
      // (an arm modelled level, T-pose, turns a long way down: its top at the shoulder goes with it over a short
      // stretch, or it stays out level as a square ledge)
      const level = Math.abs(a.d[1]) < 0.2;
      // (on a slim body the bend is right at the torso: spread a little more, or the top of the shoulder stretches)
      const toArm = (slim.has(a) ? smooth((t + 0.02 * H) / (0.06 * H)) : level ? smooth((t + 0.015 * H) / (0.04 * H)) : smooth((t + 0.03 * H) / (0.08 * H))) * beside * fall;
      const e = smooth((t - tE + 0.02 * H) / (0.04 * H));
      // (loose cloth past the wrist hangs from the forearm: it does not bend with the hand and fingers)
      const h = lo ? 0 : smooth((t - tW + 0.012 * H) / (0.024 * H));
      put(`${s}UpperArm`, toArm * (1 - e));
      put(`${s}LowerArm`, toArm * e * (1 - h));
      const fingers = (s === "left" ? handL : handR);
      const fw = fingers ? fingerWeights(fingers, a.wrist, p) : undefined;
      if (fw) {
        put(`${s}Hand`, toArm * h * fw.hand);
        for (const [b, x] of fw.bones) put(`${s}${b}`, toArm * h * x);
      } else put(`${s}Hand`, toArm * h);
      if (toArm < 1) {
        // the top of the shoulder follows the collarbone; towards the neck and the chest, the spine
        const sh = (1 - toArm) * 0.6 * smooth((lateral - 0.03 * H) / (0.05 * H));
        put(`${s}Shoulder`, sh);
        spine(1 - toArm - sh);
      }
      return [...w];
    }
    // legs (below the hips, near a leg's axis; a skirt further out stays with the hips)
    if (p[1] < hipY) {
      const side = p[0] >= cx ? 1 : -1;
      const l = side > 0 ? legL : legR;
      const s = side > 0 ? "left" : "right";
      const axis = (y: number): V3 => {
        if (y >= l.knee[1]) return lerp(l.knee, l.hip, (y - l.knee[1]) / (l.hip[1] - l.knee[1] || 1));
        return lerp(l.ankle, l.knee, Math.max(0, (y - l.ankle[1]) / (l.knee[1] - l.ankle[1] || 1)));
      };
      const q = axis(p[1]);
      const r = Math.hypot(p[0] - q[0], p[2] - q[2]);
      const reach = p[1] < l.ankle[1] + 0.01 * H ? 0.16 * H : 0.075 * H; // feet stick out forward
      // (above the crotch, cloth across the middle, the front of a dress or skirt, stays with the hips: each half
      // following its own thigh would fold it down the middle)
      const middle = smooth((Math.abs(p[0] - cx) - 0.02 * H) / (0.04 * H));
      // (also the hem of that cloth, which reaches a little below the crotch: there the legs part)
      const nearCrotch = smooth((p[1] - (crotch - 0.06 * H)) / (0.03 * H));
      const midHem = 1 - nearCrotch * (1 - middle);
      const onLeg = part === 3 ? 0 : p[1] < crotch ? smooth((reach - r) / (0.02 * H)) * midHem : smooth((0.06 * H - r) / (0.02 * H)) * smooth((hipY - p[1]) / (hipY - crotch || 1)) * middle;
      if (onLeg > 0) {
        const kn = smooth((l.knee[1] + 0.02 * H - p[1]) / (0.04 * H)); // 1 below the knee
        const an = smooth((l.ankle[1] + 0.012 * H - p[1]) / (0.024 * H)); // 1 below the ankle
        put(`${s}UpperLeg`, onLeg * (1 - kn));
        put(`${s}LowerLeg`, onLeg * kn * (1 - an));
        // (feet that touch in the middle, toes together: right at the middle each foot takes a share of the
        // other, so moving one leg does not pull the touching points apart)
        const own = feetJoined ? 0.5 + 0.5 * smooth(Math.abs(p[0] - cx) / (0.012 * H)) : 1;
        put(`${s}Foot`, onLeg * an * own);
        if (own < 1) put(`${side > 0 ? "right" : "left"}Foot`, onLeg * an * (1 - own));
      }
      if (onLeg < 1) put("hips", 1 - onLeg);
      return [...w];
    }
    spine(1);
    return [...w];
  };

  // ---------- write: joints, skin, JOINTS_0 / WEIGHTS_0 ----------
  const roots = json.scenes?.[json.scene ?? 0]?.nodes ?? [];
  const rootIdx = roots[0] ?? 0;
  const rootW = W[rootIdx];
  const rootInv = invert(rootW);
  const firstJoint = json.nodes.length;
  const nodeOf = (b: string) => firstJoint + bi.get(b)!;
  bones.forEach((b) => {
    const parent = PARENTS[b];
    const pw = parent ? J[parent] : undefined;
    // joints have no rotation: their local offset is the world offset brought into the parent's (root's) frame
    const local = pw ? apply(rootInv, J[b]).map((v, k) => v - apply(rootInv, pw)[k]) : apply(rootInv, J[b]);
    json.nodes.push({ name: `rig_${b}`, translation: local });
  });
  bones.forEach((b) => {
    const parent = PARENTS[b];
    if (parent) (json.nodes[nodeOf(parent)].children ??= []).push(nodeOf(b));
  });
  (json.nodes[rootIdx].children ??= []).push(nodeOf("hips"));

  // World matrix of each joint (rest): root rotation/scale with the joint at its position.
  const jointWorld = bones.map((b) => {
    const m = [...rootW];
    m[12] = J[b][0];
    m[13] = J[b][1];
    m[14] = J[b][2];
    return m;
  });

  let bin = binIn;
  const addAccessor = (data: Buffer, acc: Omit<Acc, "bufferView">) => {
    const r = appendBin(json, bin, data);
    bin = r.bin;
    json.bufferViews!.push({ buffer: 0, byteOffset: r.offset, byteLength: data.length });
    json.accessors!.push({ ...acc, bufferView: json.bufferViews!.length - 1 });
    return json.accessors!.length - 1;
  };

  // Cloth hanging from the waist (a skirt, coat tails): a piece that comes down past the crotch and lies, in good
  // part, away from the legs. It follows the hips as one: split between the legs and the hips it would tear
  // apart at every step. (Legs, tights and boots hug the leg's line all the way down.)
  const legDist = (q: V3) =>
    Math.min(
      ...[legL, legR].map((l) => {
        const a = q[1] >= l.knee[1] ? lerp(l.knee, l.hip, (q[1] - l.knee[1]) / (l.hip[1] - l.knee[1] || 1)) : lerp(l.ankle, l.knee, Math.max(0, (q[1] - l.ankle[1]) / (l.knee[1] - l.ankle[1] || 1)));
        return Math.hypot(q[0] - a[0], q[2] - a[2]);
      }),
    );
  const drape = (pc: { prim: { pos: V3[] }; verts: number[]; top: number }) => {
    if (pc.top < hipY - 0.02 * H) return false; // (hangs from the waist)
    const below = pc.verts.filter((i) => pc.prim.pos[i][1] < crotch && pc.prim.pos[i][1] > Y(0.08));
    if (below.length < 20) return false;
    const away = below.filter((i) => legDist(pc.prim.pos[i]) > 0.075 * H).length;
    return away / below.length > 0.25;
  };
  // Loose cloth around the arms, and the narrow trims along its edges (a separate piece, often another material,
  // lying on it: it must bend the same way).
  const looseOf = new Map<unknown, Map<number, { left: boolean; right: boolean }>>();
  const loosePieces: { pc: (typeof allPieces)[number]; l: { left: boolean; right: boolean }; box: number[] }[] = [];
  const boxOf = (pc: (typeof allPieces)[number]) => {
    const P = pc.verts.map((i) => pc.prim.pos[i]);
    return [0, 1, 2].flatMap((k) => [minOf(P.map((q) => q[k])), maxOf(P.map((q) => q[k]))]);
  };
  const setLoose = (pc: (typeof allPieces)[number], l: { left: boolean; right: boolean }) => {
    const m = looseOf.get(pc.prim) ?? looseOf.set(pc.prim, new Map()).get(pc.prim)!;
    for (const i of pc.verts) m.set(i, l);
  };
  for (const pc of allPieces) {
    if (pc.headPart || eyePieces.has(pc) || bodySkin.has(pc)) continue;
    const l = { left: looseOn(pc, armL, 1), right: looseOn(pc, armR, -1) };
    if (!l.left && !l.right) continue;
    setLoose(pc, l);
    loosePieces.push({ pc, l, box: boxOf(pc) });
  }
  if (loosePieces.length) {
    const near = new Map<string, true>();
    const cell = 0.008 * H;
    const key = (q: V3) => q.map((x) => Math.floor(x / cell)).join();
    for (const { pc } of loosePieces) for (const i of pc.verts) near.set(key(pc.prim.pos[i]), true);
    for (const pc of allPieces) {
      if (pc.headPart || eyePieces.has(pc) || bodySkin.has(pc) || loosePieces.some((x) => x.pc === pc) || pc.verts.length > 400) continue;
      const close = (q: V3) => {
        const c = q.map((x) => Math.floor(x / cell));
        for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let d = -1; d <= 1; d++) if (near.has([c[0] + a, c[1] + b, c[2] + d].join())) return true;
        return false;
      };
      const on = pc.verts.filter((i) => close(pc.prim.pos[i])).length;
      if (on < 0.6 * pc.verts.length) continue;
      const b = boxOf(pc);
      const host = loosePieces.find((x) => b[0] >= x.box[0] - cell && b[1] <= x.box[1] + cell && b[2] >= x.box[2] - cell && b[3] <= x.box[3] + cell);
      if (host) setLoose(pc, host.l);
      else if (loosePieces.some((x) => x.l.left) && loosePieces.some((x) => x.l.right)) setLoose(pc, { left: true, right: true }); // a trim along both sides
    }
  }
  const skins = new Map<number, number>(); // mesh node -> skin
  for (const p of prims) {
    if (!skins.has(p.node)) {
      // inverse bind = (joint world)^-1 * mesh world, so the mesh stays where it was
      const ibm = Buffer.alloc(bones.length * 64);
      bones.forEach((_, k) => mul(invert(jointWorld[k]), W[p.node]).forEach((v, c) => ibm.writeFloatLE(v, k * 64 + c * 4)));
      const acc = addAccessor(ibm, { componentType: 5126, count: bones.length, type: "MAT4" });
      (json.skins ??= []).push({ joints: bones.map((b) => nodeOf(b)), inverseBindMatrices: acc, skeleton: nodeOf("hips") });
      skins.set(p.node, json.skins.length - 1);
      json.nodes[p.node].skin = json.skins.length - 1;
    }
    const part = new Uint8Array(p.pos.length); // 0 body, 1 head, 2 hanging hair, 3 drape (skirt, coat tails)
    const lidOf = new Map<number, string>();
    for (const [pc, name] of lidPieces) if (pc.prim === p) for (const i of pc.verts) lidOf.set(i, name);
    const skinVerts = new Set<number>();
    for (const pc of bodySkin) if (pc.prim === p) for (const i of pc.verts) skinVerts.add(i);
    // (a piece lying wholly at the wrist and beyond, e.g. a glove with a flared cuff: all of it is arm, even
    // where it stands out beyond the arm's usual width)
    for (const pc of allPieces) {
      if (pc.prim !== p || pc.headPart || eyePieces.has(pc)) continue;
      for (const [a, side] of [[armL, 1], [armR, -1]] as const) {
        const tW = dot(sub(a.wrist, a.shoulder), a.d);
        if (pc.verts.every((i) => dot(sub(p.pos[i], a.shoulder), a.d) > 0.85 * tW && (p.pos[i][0] - cx) * side > 0.15 * H)) for (const i of pc.verts) skinVerts.add(i);
      }
    }
    const joined = new Set<number>(); // pieces with both feet in them, touching in the middle
    for (const pc of allPieces) {
      if (pc.prim !== p || pc.headPart) continue;
      const low = pc.verts.filter((i) => p.pos[i][1] < Math.max(legL.ankle[1], legR.ankle[1]) + 0.01 * H);
      const side = (i: number) => Math.abs(p.pos[i][0] - cx) > 0.02 * H;
      // (both feet, and a good part of it right at the middle: the feet are pressed together)
      const mid = low.filter((i) => !side(i)).length;
      if (low.some((i) => side(i) && p.pos[i][0] > cx) && low.some((i) => side(i) && p.pos[i][0] < cx) && mid > 0.3 * low.length) for (const i of pc.verts) joined.add(i);
    }
    for (const pc of allPieces) {
      if (pc.prim !== p) continue;
      const eye = eyePieces.get(pc);
      if (eye) for (const i of pc.verts) part[i] = eye === "leftEye" ? 4 : 5;
      else if (pc.headPart) for (const i of pc.verts) part[i] = hairPiece(pc) ? 2 : 1;
      else if (bodySkin.has(pc)) for (const i of pc.verts) part[i] = p.pos[i][1] > J.head[1] ? 1 : 0;
      else if (drape(pc)) for (const i of pc.verts) part[i] = 3;
    }
    const jb = Buffer.alloc(p.pos.length * 8);
    const wb = Buffer.alloc(p.pos.length * 16);
    p.pos.forEach((v, i) => {
      let ws0 = tail?.inTail(v) ? tail.weights(v) : weightsOf(v, part[i], looseOf.get(p)?.get(i), joined.has(i), skinVerts.has(i), lidOf.get(i));
      const jw = jawOf.get(p)?.get(i);
      if (jw) {
        const t0 = ws0.reduce((a, [, x]) => a + x, 0) || 1;
        ws0 = [...ws0.map(([b, x]) => [b, (x / t0) * (1 - jw)] as [string, number]), ["jaw", jw]];
      }
      const ws = ws0.sort((a, b) => b[1] - a[1]).slice(0, 4);
      const total = ws.reduce((s, [, x]) => s + x, 0) || 1;
      if (!ws.length) ws.push(["hips", 1]);
      ws.forEach(([b, x], k) => {
        jb.writeUInt16LE(bi.get(b) ?? 0, i * 8 + k * 2);
        wb.writeFloatLE(x / total, i * 16 + k * 4);
      });
    });
    const prim = json.meshes![p.mesh].primitives[p.prim];
    prim.attributes.JOINTS_0 = addAccessor(jb, { componentType: 5123, count: p.pos.length, type: "VEC4" });
    prim.attributes.WEIGHTS_0 = addAccessor(wb, { componentType: 5126, count: p.pos.length, type: "VEC4" });
  }
  const human = new Set<string>(RIG_BONES);
  return { json, bin, humanBones: Object.fromEntries(bones.filter((b) => human.has(b)).map((b) => [b, nodeOf(b)])), joints: J as Record<string, V3> };
}
