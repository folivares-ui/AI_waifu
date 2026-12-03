import * as THREE from "three";
import { MToonMaterial, type VRM } from "@pixiv/three-vrm";
import { goldReflections, outlineFor, shadeOf } from "./avatarFixups";

/**
 * Ajustes > Editar apariencia: the user picks pieces of the model (or brushes over an area) and gives them a
 * colour and a finish (plain, shiny metal, cloth, leather, matte). Works on any model; nothing is written into
 * the model file: the touch-ups are kept apart (per character, on the soul server) and applied when it loads.
 *
 * How: the chosen triangles leave their mesh and are drawn by a copy of it (same vertices, same bones, same
 * expressions) that has only them, with a material of their own.
 */

/** ("original": back to how the model itself draws it) */
export type Finish = "normal" | "metal" | "cloth" | "leather" | "matte" | "original";
export const FINISH_NAMES: Record<Exclude<Finish, "original">, string> = { normal: "Normal", metal: "Metal brillante", cloth: "Tela", leather: "Cuero", matte: "Mate" };

export interface AppearanceEdit {
  /** The mesh, as numbered when the model loads (see indexMeshes). */
  mesh: string;
  /** Triangles of that mesh as [first, last] ranges, flattened. */
  tris: number[];
  color: string;
  finish: Finish;
}

/** Triangles picked so far, per mesh id. */
export type Selection = Map<string, Set<number>>;

// ---------- numbering ----------

/** Numbers the model's meshes (call once, at load, before anything adds meshes) and returns its signature. */
export function indexMeshes(vrm: VRM): { meshes: Map<string, THREE.Mesh>; sig: string } {
  const meshes = new Map<string, THREE.Mesh>();
  const sig: string[] = [];
  let n = 0;
  vrm.scene.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || m.userData.isLine) return;
    const id = `${n++}:${m.name}`;
    m.userData.editId = id;
    meshes.set(id, m);
    const g = m.geometry;
    sig.push(`${g.index ? g.index.count / 3 : g.attributes.position.count / 3}`);
  });
  vrm.scene.userData.editMeshes = meshes;
  // (a short fingerprint of the meshes and their triangle counts)
  let h = 0x811c9dc5;
  for (const ch of `${[...meshes.keys()].join("|")}/${sig.join(",")}`) h = Math.imul(h ^ ch.charCodeAt(0), 0x01000193) >>> 0;
  return { meshes, sig: `${meshes.size}-${h.toString(16)}` };
}

// ---------- ranges ----------

export function toRanges(tris: Iterable<number>): number[] {
  const s = [...new Set(tris)].sort((a, b) => a - b);
  const out: number[] = [];
  for (const t of s) {
    if (out.length && out[out.length - 1] === t - 1) out[out.length - 1] = t;
    else out.push(t, t);
  }
  return out;
}

export function fromRanges(r: number[], limit = Infinity): number[] {
  const out: number[] = [];
  for (let i = 0; i + 1 < r.length; i += 2) for (let t = r[i]; t <= Math.min(r[i + 1], limit - 1); t++) out.push(t);
  return out;
}

// ---------- materials ----------

let silver: THREE.Texture | null | undefined;
/** The gold reflections without their warmth: the metal then takes the colour the user chose. */
function metalReflections(): THREE.Texture | null {
  if (silver !== undefined) return silver;
  const gold = goldReflections();
  const img = gold?.image as HTMLCanvasElement | undefined;
  const c = img && document.createElement("canvas");
  const x = c?.getContext("2d");
  if (!img || !c || !x) return (silver = null);
  c.width = img.width;
  c.height = img.height;
  x.drawImage(img, 0, 0);
  const d = x.getImageData(0, 0, c.width, c.height);
  for (let i = 0; i < d.data.length; i += 4) {
    const l = Math.min(255, 0.35 * d.data[i] + 0.55 * d.data[i + 1] + 0.4 * d.data[i + 2]);
    d.data[i] = d.data[i + 1] = d.data[i + 2] = l;
  }
  x.putImageData(d, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.flipY = false;
  return (silver = t);
}

/** A toon material of that colour and finish, for pieces of a mesh drawn with `base`. */
export function finishMaterial(base: THREE.Material, color: string, finish: Exclude<Finish, "original">): MToonMaterial {
  const c = new THREE.Color(color);
  const shade: Record<Exclude<Finish, "original">, [number, number, number]> = {
    normal: [0.8, 0.74, 0.84],
    metal: [0.45, 0.42, 0.45],
    cloth: [0.74, 0.72, 0.88],
    leather: [0.6, 0.58, 0.64],
    matte: [0.82, 0.8, 0.86],
  };
  const factor = new THREE.Color(...shade[finish]);
  const reflect = finish === "metal" ? metalReflections() : null;
  const sheen = finish === "metal" ? c.clone().lerp(new THREE.Color(1, 1, 1), 0.35) : finish === "leather" ? new THREE.Color(0.3, 0.3, 0.34) : finish === "cloth" ? new THREE.Color(0.14, 0.14, 0.18) : null;
  const m = new MToonMaterial({
    color: c,
    shadeColorFactor: shadeOf(c, factor),
    shadingToonyFactor: finish === "matte" ? 0.55 : finish === "cloth" ? 0.85 : 0.95,
    shadingShiftFactor: finish === "metal" ? 0 : -0.05,
    giEqualizationFactor: 0.9,
    ...(reflect ? { matcapTexture: reflect, matcapFactor: c.clone().lerp(new THREE.Color(1, 1, 1), 0.25) } : {}),
    ...(sheen ? { parametricRimColorFactor: sheen, parametricRimFresnelPowerFactor: finish === "cloth" ? 4 : 3, parametricRimLiftFactor: 0, rimLightingMixFactor: 0.6 } : {}),
    side: base.side,
    alphaTest: base.alphaTest,
  });
  m.name = `${base.name} (retoque)`;
  m.userData.toonBase = { color: c.clone(), shade: m.shadeColorFactor.clone(), factor, textured: false };
  m.userData.finish = finish;
  m.userData.hex = color;
  return m;
}

// ---------- splitting meshes ----------

interface Split {
  /** The mesh's own triangles, as loaded. */
  index: ArrayLike<number>;
  /** Triangles still drawn by the mesh itself (by their number as loaded). */
  kept: number[];
  pieces: THREE.Mesh[];
}

function splitOf(mesh: THREE.Mesh): Split {
  let s = mesh.userData.editSplit as Split | undefined;
  if (!s) {
    const g = mesh.geometry;
    const index = g.index ? Array.from(g.index.array) : Array.from({ length: g.attributes.position.count }, (_, i) => i);
    s = { index, kept: Array.from({ length: index.length / 3 }, (_, i) => i), pieces: [] };
    mesh.userData.editSplit = s;
  }
  return s;
}

function indexFor(src: ArrayLike<number>, tris: number[], count: number): THREE.BufferAttribute {
  const a = count > 65535 ? new Uint32Array(tris.length * 3) : new Uint16Array(tris.length * 3);
  tris.forEach((t, i) => {
    a[i * 3] = src[t * 3];
    a[i * 3 + 1] = src[t * 3 + 1];
    a[i * 3 + 2] = src[t * 3 + 2];
  });
  return new THREE.BufferAttribute(a, 1);
}

/** A copy of the mesh (same vertices, bones and expressions) drawing only these triangles. */
export function partialCopy(mesh: THREE.Mesh, tris: number[], material: THREE.Material): THREE.Mesh {
  const src = mesh.geometry;
  const g = new THREE.BufferGeometry();
  for (const [k, a] of Object.entries(src.attributes)) g.setAttribute(k, a);
  g.morphAttributes = src.morphAttributes;
  g.morphTargetsRelative = src.morphTargetsRelative;
  g.setIndex(indexFor(splitOf(mesh).index, tris, src.attributes.position.count));
  g.boundingSphere = src.boundingSphere;
  g.boundingBox = src.boundingBox;
  let copy: THREE.Mesh;
  if ((mesh as THREE.SkinnedMesh).isSkinnedMesh) {
    const sk = mesh as THREE.SkinnedMesh;
    const s = new THREE.SkinnedMesh(g, material);
    s.bindMode = sk.bindMode;
    s.bind(sk.skeleton, sk.bindMatrix);
    copy = s;
  } else copy = new THREE.Mesh(g, material);
  copy.morphTargetInfluences = mesh.morphTargetInfluences;
  copy.morphTargetDictionary = mesh.morphTargetDictionary;
  copy.frustumCulled = mesh.frustumCulled;
  copy.renderOrder = mesh.renderOrder;
  copy.userData.triMap = tris;
  copy.userData.pieceOf = mesh;
  mesh.add(copy);
  return copy;
}

function dropPieces(vrm: VRM, mesh: THREE.Mesh) {
  const s = splitOf(mesh);
  const lines = vrm.scene.userData.outlines as THREE.Mesh[] | undefined;
  for (const p of s.pieces) {
    p.removeFromParent();
    if (lines) {
      const i = lines.findIndex((l) => l.parent === p);
      if (i >= 0) lines.splice(i, 1);
    }
    p.geometry.dispose();
    for (const m of [p.material].flat()) m.dispose();
  }
  s.pieces = [];
}

/**
 * Draws the model with these touch-ups (later ones over earlier ones), undoing the previous ones first.
 * Returns how many triangles were repainted. Call setToonBrightness afterwards.
 */
export function applyAppearance(vrm: VRM, edits: AppearanceEdit[]): number {
  const meshes = vrm.scene.userData.editMeshes as Map<string, THREE.Mesh> | undefined;
  if (!meshes) return 0;
  // which edit each triangle ends up with
  const owner = new Map<THREE.Mesh, Map<number, number>>();
  edits.forEach((e, k) => {
    const mesh = meshes.get(e.mesh);
    if (!mesh) return;
    const n = splitOf(mesh).index.length / 3;
    const o = owner.get(mesh) ?? new Map<number, number>();
    for (const t of fromRanges(e.tris, n)) o.set(t, k);
    owner.set(mesh, o);
  });
  let painted = 0;
  for (const mesh of meshes.values()) {
    const s = mesh.userData.editSplit as Split | undefined;
    const o = owner.get(mesh);
    if (!s && !o) continue;
    const split = splitOf(mesh);
    dropPieces(vrm, mesh);
    const all = split.index.length / 3;
    const kept: number[] = [];
    const groups = new Map<number, number[]>();
    for (let t = 0; t < all; t++) {
      const k = o?.get(t);
      if (k === undefined || edits[k].finish === "original") kept.push(t);
      else groups.set(k, [...(groups.get(k) ?? []), t]);
    }
    split.kept = kept;
    mesh.geometry.setIndex(indexFor(split.index, kept, mesh.geometry.attributes.position.count));
    const base = [mesh.material].flat()[0];
    const lines = vrm.scene.userData.outlines as THREE.Mesh[] | undefined;
    for (const [k, tris] of groups) {
      const e = edits[k];
      if (e.finish === "original") continue;
      const piece = partialCopy(mesh, tris, finishMaterial(base, e.color, e.finish));
      piece.userData.edit = k;
      split.pieces.push(piece);
      painted += tris.length;
      if (lines) {
        const line = outlineFor(piece);
        if (line) {
          line.visible = vrm.scene.userData.outlinesOn !== false;
          lines.push(line);
        }
      }
    }
  }
  return painted;
}

// ---------- picking ----------

export interface Hit {
  /** The mesh id and triangle (by its number as loaded) under the cursor. */
  mesh: string;
  tri: number;
  point: THREE.Vector3;
  uv?: THREE.Vector2;
  object: THREE.Mesh;
}

/** What is under the cursor (only her own surfaces, not outlines or helpers). */
export function pickAt(vrm: VRM, camera: THREE.Camera, ndc: THREE.Vector2): Hit | null {
  vrm.scene.updateMatrixWorld(true);
  const rc = new THREE.Raycaster();
  rc.setFromCamera(ndc, camera);
  const targets: THREE.Object3D[] = [];
  vrm.scene.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || m.userData.isLine || m.userData.isHighlight) return;
    if (!m.userData.editId && !m.userData.pieceOf) return;
    if ((m as THREE.SkinnedMesh).isSkinnedMesh) (m as THREE.SkinnedMesh).computeBoundingSphere();
    targets.push(m);
  });
  const visible = (o: THREE.Object3D | null): boolean => !o || (o.visible && visible(o.parent));
  for (const h of rc.intersectObjects(targets, false)) {
    const obj = h.object as THREE.Mesh;
    if (!visible(obj) || h.faceIndex == null) continue;
    const owner = (obj.userData.pieceOf as THREE.Mesh | undefined) ?? obj;
    const tri = obj.userData.pieceOf ? (obj.userData.triMap as number[])[h.faceIndex] : splitOf(owner).kept[h.faceIndex];
    if (tri === undefined) continue;
    return { mesh: owner.userData.editId as string, tri, point: h.point.clone(), uv: h.uv?.clone(), object: obj };
  }
  return null;
}

/** The whole piece a triangle belongs to: every triangle joined to it through shared corners (seams included). */
export function pieceOf(vrm: VRM, meshId: string, tri: number): number[] {
  const mesh = (vrm.scene.userData.editMeshes as Map<string, THREE.Mesh>).get(meshId);
  if (!mesh) return [];
  let comp = mesh.userData.editPieces as Int32Array | undefined;
  if (!comp) {
    const idx = splitOf(mesh).index;
    const pos = mesh.geometry.attributes.position;
    // corners at the same place are the same corner (texture seams split them)
    const weld = new Map<string, number>();
    const vid = new Int32Array(pos.count);
    for (let i = 0; i < pos.count; i++) {
      const key = `${Math.round(pos.getX(i) * 1e5)},${Math.round(pos.getY(i) * 1e5)},${Math.round(pos.getZ(i) * 1e5)}`;
      let w = weld.get(key);
      if (w === undefined) weld.set(key, (w = weld.size));
      vid[i] = w;
    }
    const parent = new Int32Array(weld.size).map((_, i) => i);
    const find = (a: number): number => {
      while (parent[a] !== a) a = parent[a] = parent[parent[a]];
      return a;
    };
    for (let t = 0; t < idx.length; t += 3) {
      const a = find(vid[idx[t]]);
      for (const k of [1, 2]) {
        const b = find(vid[idx[t + k]]);
        if (a !== b) parent[b] = a;
      }
    }
    comp = new Int32Array(idx.length / 3);
    for (let t = 0; t < comp.length; t++) comp[t] = find(vid[idx[t * 3]]);
    mesh.userData.editPieces = comp;
  }
  const want = comp[tri];
  const out: number[] = [];
  for (let t = 0; t < comp.length; t++) if (comp[t] === want) out.push(t);
  return out;
}

/** Where every triangle of the mesh is now (posed, with expressions), in the world: its middle. */
export function triangleCentres(vrm: VRM, meshId: string): Float32Array | null {
  const mesh = (vrm.scene.userData.editMeshes as Map<string, THREE.Mesh>).get(meshId);
  if (!mesh) return null;
  mesh.updateMatrixWorld(true);
  const idx = splitOf(mesh).index;
  const pos = mesh.geometry.attributes.position;
  const at = new Float32Array(pos.count * 3);
  const v = new THREE.Vector3();
  const sk = mesh as THREE.SkinnedMesh;
  for (let i = 0; i < pos.count; i++) {
    if (sk.isSkinnedMesh) sk.getVertexPosition(i, v);
    else v.fromBufferAttribute(pos, i);
    if (sk.isSkinnedMesh) v.applyMatrix4(sk.matrixWorld);
    else v.applyMatrix4(mesh.matrixWorld);
    at[i * 3] = v.x;
    at[i * 3 + 1] = v.y;
    at[i * 3 + 2] = v.z;
  }
  const out = new Float32Array(idx.length);
  for (let t = 0; t < idx.length; t += 3)
    for (let k = 0; k < 3; k++) out[t + k] = (at[idx[t] * 3 + k] + at[idx[t + 1] * 3 + k] + at[idx[t + 2] * 3 + k]) / 3;
  return out;
}

/** The triangles whose middle lies within `radius` of the point. */
export function brushAt(centres: Float32Array, point: THREE.Vector3, radius: number): number[] {
  const r2 = radius * radius;
  const out: number[] = [];
  for (let t = 0; t < centres.length / 3; t++) {
    const dx = centres[t * 3] - point.x, dy = centres[t * 3 + 1] - point.y, dz = centres[t * 3 + 2] - point.z;
    if (dx * dx + dy * dy + dz * dz <= r2) out.push(t);
  }
  return out;
}

// ---------- the selection, shown ----------

const HIGHLIGHT = new THREE.MeshBasicMaterial({ color: 0x38e0ff, transparent: true, opacity: 0.55, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });

/** Shows the picked triangles in a bright see-through colour (replacing what was shown). */
export function showSelection(vrm: VRM, sel: Selection) {
  for (const h of (vrm.scene.userData.highlights as THREE.Mesh[] | undefined) ?? []) {
    h.removeFromParent();
    h.geometry.dispose();
  }
  const meshes = vrm.scene.userData.editMeshes as Map<string, THREE.Mesh> | undefined;
  const made: THREE.Mesh[] = [];
  for (const [id, tris] of sel) {
    const mesh = meshes?.get(id);
    if (!mesh || tris.size === 0) continue;
    const h = partialCopy(mesh, [...tris], HIGHLIGHT);
    h.userData.pieceOf = undefined;
    h.userData.isHighlight = true;
    h.renderOrder = 10;
    h.raycast = () => {};
    made.push(h);
  }
  vrm.scene.userData.highlights = made;
}

// ---------- eyedropper ----------

const texels = new WeakMap<object, CanvasRenderingContext2D | null>();
/** The colour of the surface under the cursor (its texture there, times its colour) and its finish. */
export function colourAt(hit: Hit): { color: string; finish?: Finish } {
  const m = [hit.object.material].flat()[0] as MToonMaterial & { color?: THREE.Color; map?: THREE.Texture | null };
  const base = (m.userData.toonBase?.color as THREE.Color | undefined) ?? m.color ?? new THREE.Color(1, 1, 1);
  const c = base.clone();
  const img = m.map?.image as (CanvasImageSource & { width: number; height: number }) | undefined;
  if (img && hit.uv && img.width > 0) {
    let x = texels.get(img);
    if (x === undefined) {
      const cv = document.createElement("canvas");
      cv.width = img.width;
      cv.height = img.height;
      x = cv.getContext("2d", { willReadFrequently: true });
      x?.drawImage(img, 0, 0);
      texels.set(img, x);
    }
    if (x) {
      const uv = hit.uv.clone();
      m.map!.transformUv(uv); // (wrapping, and flipped or not, as the texture is drawn)
      const px = x.getImageData(Math.min(img.width - 1, Math.floor(uv.x * img.width)), Math.min(img.height - 1, Math.floor(uv.y * img.height)), 1, 1).data;
      c.multiply(new THREE.Color().setRGB(px[0] / 255, px[1] / 255, px[2] / 255, THREE.SRGBColorSpace));
    }
  }
  return { color: `#${c.getHexString()}`, finish: m.userData.finish as Finish | undefined };
}
