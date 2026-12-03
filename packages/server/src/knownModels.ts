import { appendBin, readAcc, restShape, type RigGltf } from "./autorig.js";

/**
 * Corrections for one specific model whose own data cannot tell them apart.
 *
 * Android 21 (a converted fan model, flat colours, no textures): her trousers and her tail were exported as one
 * piece with the skin's material, so they come out skin-pink, and some of her colours were exported off (lemon
 * yellow instead of gold, one sleeve dark green-grey instead of black). No general rule can know that a piece
 * painted like the skin is white cloth, so the model is recognised by its own material names (and the tail the
 * app gave it) and:
 * - the tail (what the tail bones carry) gets a material of its own in the skin's colour, the rest of that piece
 *   (the trousers) a white one ("Pantalón" and "Cola" in the parts panel, so the user can still recolour them);
 * - the top of her head (skin left bare above the brows where her hair does not reach, and a few strands of her
 *   crown painted like the skin) is given her hair's
 *   material (in her artwork the fringe covers it);
 * - skin, gold and black are set to the colours of the character's official artwork;
 * - each thing she wears gets a material of its own (named in the parts panel: collar, earrings, bracelets...),
 *   her nails a black one, and her hair, eyes, gold and clothes a hint of how to draw them (see ARTICLES).
 *
 * Runs after the rig (it needs the tail's weights). Returns the new BIN chunk, or undefined if the model is not
 * this one.
 */

type Prim = { attributes: Record<string, number>; indices?: number; material?: number; mode?: number };
type Mat = { name?: string; pbrMetallicRoughness?: { baseColorFactor?: number[]; baseColorTexture?: unknown }; extensions?: Record<string, unknown>; extras?: Record<string, unknown> };


const A21 = ["24_Body_1_16_16.004", "24_Tongue_1_16_16.003", "5_EyeballLeft_1_16_16", "5_EyeballRight_1_16_16", "5_Outline_2_1_16_16"];

/** sRGB 0..255 to the linear factor glTF stores. */
const lin = (c: number) => {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
};
const rgb = (r: number, g: number, b: number) => [lin(r), lin(g), lin(b), 1];

const SKIN = rgb(236, 156, 172);
const GOLD = rgb(205, 160, 60);
const BLACK = rgb(22, 22, 24);
const WHITE = rgb(240, 240, 242);

/**
 * Each thing she wears, by the nodes of the converted file that carry it (all of their primitives): its own
 * material, named for the parts panel, in its colour, with how it should look (extras.look, read by the app's
 * toon materials: "metal" shines at the edges, "cloth" has soft lavender shadows).
 */
const ARTICLES: { name: string; nodes: string[]; color: number[]; look?: string }[] = [
  { name: "Collar", nodes: ["Object_45"], color: GOLD, look: "metal" },
  { name: "Aretes", nodes: ["Object_53", "Object_55", "Object_93", "Object_95"], color: GOLD, look: "metal" }, // (one stud was green)
  { name: "Brazaletes", nodes: ["Object_37", "Object_39", "Object_41", "Object_43"], color: GOLD, look: "metal" },
  { name: "Cinturón", nodes: ["Object_75"], color: GOLD, look: "metal" },
  { name: "Aros de las botas", nodes: ["Object_33", "Object_35"], color: GOLD, look: "metal" },
  { name: "Puntas de las botas", nodes: ["Object_71", "Object_73"], color: GOLD, look: "metal" },
  { name: "Top", nodes: ["Object_77"], color: BLACK, look: "cloth" },
  { name: "Mangas", nodes: ["Object_79", "Object_81"], color: BLACK, look: "cloth" },
  { name: "Botas", nodes: ["Object_83"], color: BLACK, look: "leather" },
  { name: "Iris", nodes: ["Object_63", "Object_65"], color: rgb(110, 170, 215), look: "iris" },
];
/** Her hands: the nails are where the file's own texture is dark, a corner of it (u ≥ 0.965, v 0.02–0.065). */
const HANDS = ["Object_85", "Object_91"];
const onNail = ([u, v]: number[]) => u - Math.floor(u) >= 0.965 && v - Math.floor(v) >= 0.02 && v - Math.floor(v) <= 0.065;

export function knownModelLook(json: RigGltf, bin: Buffer): Buffer | undefined {
  const mats = ((json as unknown as { materials?: Mat[] }).materials ??= []);
  const names = new Set(mats.map((m) => m.name));
  if (!A21.every((n) => names.has(n))) return undefined;
  const nodes = json.nodes ?? [];
  if (!nodes.some((n) => n.name === "rig_tail_0")) return undefined;
  const skinMat = mats.findIndex((m) => m.name === "24_Body_1_16_16.004");
  if (mats.some((m) => m.name === "Pantalón")) return undefined; // (already done)

  const color = (m: Mat, c: number[]) => {
    m.pbrMetallicRoughness = { ...(m.pbrMetallicRoughness ?? {}), baseColorFactor: [...c] };
  };
  const pants: Mat = { ...JSON.parse(JSON.stringify(mats[skinMat])), name: "Pantalón" };
  const tail: Mat = { ...JSON.parse(JSON.stringify(mats[skinMat])), name: "Cola" };
  color(pants, WHITE);
  color(tail, SKIN);
  color(mats[skinMat], SKIN);
  for (const m of mats) {
    if (m.name === "Material.001" || m.name === "Material.002" || m.name === "Material.003") color(m, GOLD); // rings, belt, collar, boot tips
    if (m.name === "Material.007") color(m, BLACK); // (one sleeve; the other, Material.006, is already black)
  }
  mats.push(pants, tail);
  const pantsMat = mats.length - 2, tailMat = mats.length - 1;

  // The piece with the tail: the skin-material primitive skinned to the tail bones.
  let out = bin;
  const indexAcc = (tris: number[]) => {
    const wide = Math.max(...tris) > 65535;
    const data = Buffer.alloc(tris.length * (wide ? 4 : 2));
    tris.forEach((v, i) => (wide ? data.writeUInt32LE(v, i * 4) : data.writeUInt16LE(v, i * 2)));
    const r = appendBin(json, out, data);
    out = r.bin;
    json.bufferViews!.push({ buffer: 0, byteOffset: r.offset, byteLength: data.length });
    json.accessors!.push({ bufferView: json.bufferViews!.length - 1, componentType: wide ? 5125 : 5123, count: tris.length, type: "SCALAR" });
    return json.accessors!.length - 1;
  };
  let split = 0;
  (json.meshes ?? []).forEach((mesh) => {
    for (const prim of [...(mesh.primitives as Prim[])]) {
      if (prim.material !== skinMat || prim.indices === undefined || prim.attributes.JOINTS_0 === undefined) continue;
      const node = nodes.find((n) => n.mesh === (json.meshes ?? []).indexOf(mesh) && n.skin !== undefined);
      if (!node) continue;
      const joints = (json.skins ?? [])[node.skin!].joints;
      const J = readAcc(json, out, prim.attributes.JOINTS_0);
      const Wt = readAcc(json, out, prim.attributes.WEIGHTS_0);
      const onTail = J.map((j, i) => j.reduce((a, b, k) => a + (/^rig_tail_\d+$/.test(nodes[joints[b]]?.name ?? "") ? Wt[i][k] : 0), 0) >= 0.5);
      if (!onTail.some(Boolean)) continue;
      const idx = readAcc(json, out, prim.indices).map((v) => v[0]);
      const t: number[] = [], p: number[] = [];
      for (let k = 0; k < idx.length; k += 3) {
        const tri = [idx[k], idx[k + 1], idx[k + 2]];
        (tri.filter((i) => onTail[i]).length >= 2 ? t : p).push(...tri);
      }
      if (!t.length || !p.length) continue;
      prim.indices = indexAcc(p);
      prim.material = pantsMat;
      (mesh.primitives as Prim[]).push({ ...prim, attributes: { ...prim.attributes }, indices: indexAcc(t), material: tailMat });
      split++;
    }
  });
  // The bare top of the head and the locks beside her face: skin triangles of the head mesh above the brows (a
  // little above the eyes) or beside her face.
  const hairMat = mats.findIndex((m) => m.name === "Material.015");
  const eyeNode = nodes.findIndex((n) => n.name === "rig_leftEye");
  let scalp = 0;
  if (hairMat >= 0 && eyeNode >= 0) {
    const shapes = restShape(json, out);
    const eyeY = worldY(json, eyeNode);
    for (const q of shapes) {
      const mesh = (json.meshes ?? [])[nodes[q.node].mesh!];
      const prim = (mesh.primitives as Prim[])[q.prim];
      if (prim.material !== skinMat || prim.indices === undefined) continue;
      const idx = readAcc(json, out, prim.indices).map((v) => v[0]);
      const top: number[] = [], rest: number[] = [];
      for (let k = 0; k < idx.length; k += 3) {
        const tri = [idx[k], idx[k + 1], idx[k + 2]];
        // (above the brows: her forehead, under her fringe in the artwork; and beside her face, the curled locks
        // that frame it, which the file paints like the skin; not her shoulders, lower down)
        const c = [0, 1, 2].map((k) => (q.pos[tri[0]][k] + q.pos[tri[1]][k] + q.pos[tri[2]][k]) / 3);
        const hair = tri.every((i) => q.pos[i][1] > eyeY + 0.03) || (Math.abs(c[0]) > 0.13 && c[1] > eyeY - 0.12);
        (hair ? top : rest).push(...tri);
      }
      if (!top.length) continue;
      scalp += top.length / 3;
      // (a piece wholly up there: strands of her crown, painted with the skin's material)
      if (!rest.length) {
        prim.material = hairMat;
        continue;
      }
      if (top.length > rest.length) continue;
      prim.indices = indexAcc(rest);
      (mesh.primitives as Prim[]).push({ ...prim, attributes: { ...prim.attributes }, indices: indexAcc(top), material: hairMat });
    }
  }
  // Each thing she wears, its own material.
  const nodeMesh = (name: string) => nodes.find((n) => n.name === name)?.mesh;
  let articles = 0;
  for (const art of ARTICLES) {
    const meshes = art.nodes.map(nodeMesh).filter((m): m is number => m !== undefined);
    // (not the inked copy of the piece the converter added beside it, drawn by the game as its outline: the app
    // hides it by its material)
    const ink = (p: Prim) => p.material !== undefined && /outline/i.test(mats[p.material]?.name ?? "");
    const prims = meshes.flatMap((m) => (json.meshes ?? [])[m].primitives as Prim[]).filter((p) => !ink(p));
    if (!prims.length || prims[0].material === undefined) continue;
    const mat: Mat = { ...JSON.parse(JSON.stringify(mats[prims[0].material])), name: art.name, extras: { look: art.look } };
    delete mat.extensions; // (the converter's specular: the app draws its own shine)
    color(mat, art.color);
    mats.push(mat);
    for (const p of prims) p.material = mats.length - 1;
    articles++;
  }
  // (what is left of the old gold: the studs of her earrings, moved into her head's mesh with its material)
  const studs = mats.findIndex((m) => m.name === "Aretes");
  const oldGold = new Set(["Material.001", "Material.002", "Material.003", "Material.014"].map((n) => mats.findIndex((m) => m.name === n)));
  if (studs >= 0) for (const mesh of json.meshes ?? []) for (const p of mesh.primitives as Prim[]) if (p.material !== undefined && oldGold.has(p.material)) p.material = studs;
  // Her nails: black.
  const nails: Mat = { ...JSON.parse(JSON.stringify(mats[skinMat])), name: "Uñas", extras: { look: "nails" } };
  color(nails, rgb(18, 16, 20));
  mats.push(nails);
  const nailMat = mats.length - 1;
  let nailTris = 0;
  for (const h of HANDS) {
    const mi = nodeMesh(h);
    if (mi === undefined) continue;
    const mesh = (json.meshes ?? [])[mi];
    for (const prim of [...(mesh.primitives as Prim[])]) {
      if (prim.material !== skinMat || prim.indices === undefined || prim.attributes.TEXCOORD_0 === undefined) continue;
      const uv = readAcc(json, out, prim.attributes.TEXCOORD_0);
      const idx = readAcc(json, out, prim.indices).map((v) => v[0]);
      const nail: number[] = [], skin: number[] = [];
      for (let k = 0; k < idx.length; k += 3) {
        const tri = [idx[k], idx[k + 1], idx[k + 2]];
        (tri.filter((i) => onNail(uv[i])).length >= 2 ? nail : skin).push(...tri);
      }
      if (!nail.length || !skin.length) continue;
      prim.indices = indexAcc(skin);
      (mesh.primitives as Prim[]).push({ ...prim, attributes: { ...prim.attributes }, indices: indexAcc(nail), material: nailMat });
      nailTris += nail.length / 3;
    }
  }
  // Names for the parts panel, and how her hair, trousers and skin are drawn.
  if (hairMat >= 0) Object.assign(mats[hairMat], { name: "Pelo", extras: { look: "hair" } });
  Object.assign(pants, { extras: { look: "cloth" } });
  mats[skinMat].name = "Piel";
  if (eyeNode >= 0) console.log(`[avatar] Android 21: eyes at ${worldY(json, eyeNode).toFixed(3)}`);
  console.log(`[avatar] Android 21: ${articles} things she wears with materials of their own, ${nailTris} triangles of nails`);
  console.log(`[avatar] Android 21: colours of her artwork${split ? ", trousers and tail apart" : ""}${scalp ? `, ${scalp} triangles of bare scalp and crown given her hair` : ""}`);
  return out;
}

/** World height of a node in the rest pose (translations only: the rig's joints have no rotation or scale). */
function worldY(json: RigGltf, node: number): number {
  const nodes = json.nodes ?? [];
  const parent = new Map<number, number>();
  nodes.forEach((n, i) => (n.children ?? []).forEach((c) => parent.set(c, i)));
  let y = 0;
  for (let i: number | undefined = node; i !== undefined; i = parent.get(i)) y += nodes[i].translation?.[1] ?? 0;
  return y;
}
