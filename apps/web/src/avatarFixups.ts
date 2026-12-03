import * as THREE from "three";
import { MToonMaterial, VRMSpringBoneCollider, VRMSpringBoneColliderShapeCapsule, VRMSpringBoneColliderShapeSphere, VRMSpringBoneJoint, VRMSpringBoneManager, type VRM } from "@pixiv/three-vrm";

/**
 * Repairs for models that were not authored as VRM (e.g. game models converted through a generic exporter):
 * they arrive with realistic PBR materials, duplicated meshes, helper meshes and no hair physics.
 * Proper VRM models (MToon materials, spring bones) are left untouched.
 */

const FLAT_SHADED = /face|eye|mayu|brow|lash|cheek|mouth|tooth|teeth|tongue/i; // parts that must not get shadows

/** Replaces PBR materials with anime-style toon materials. Returns how many were converted. */
export function toonify(vrm: VRM): number {
  let converted = 0;
  const cache = new Map<THREE.Material, THREE.Material>();
  vrm.scene.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const convert = (m: THREE.Material): THREE.Material => {
      const std = m as THREE.MeshStandardMaterial;
      if (!std.isMeshStandardMaterial) return m;
      let out = cache.get(m);
      if (!out) {
        // (how the model asks this part to be drawn, if it says: see LOOKS)
        const look = LOOKS[String(m.userData.look ?? "")];
        const flat = FLAT_SHADED.test(m.name) || look?.flat;
        const factor = look?.shade ? new THREE.Color(...look.shade) : flat ? new THREE.Color(1, 1, 1) : new THREE.Color(0.8, 0.74, 0.84);
        const map = std.map ?? (look?.iris && irisUv(mesh) ? irisTexture() : null);
        const toon = new MToonMaterial({
          ...(map ? { map, shadeMultiplyTexture: map } : {}), // shadows = the texture itself, tinted
          color: std.color,
          // (without a texture the shade is that colour alone: her own colour, darker, not the same grey for all)
          shadeColorFactor: map ? factor : shadeOf(std.color, factor),
          shadingToonyFactor: look?.toony ?? 0.9,
          shadingShiftFactor: look?.shift ?? (flat ? 0 : -0.05),
          giEqualizationFactor: 0.9,
          ...(look?.gold && goldReflections() ? { matcapTexture: goldReflections()!, matcapFactor: new THREE.Color(1, 1, 1) } : {}),
          ...(look?.rim ? { parametricRimColorFactor: new THREE.Color(...look.rim), parametricRimFresnelPowerFactor: look.rimPower ?? 3, parametricRimLiftFactor: look.rimLift ?? 0, rimLightingMixFactor: 0.6 } : {}),
          transparent: std.transparent,
          alphaTest: std.alphaTest,
          side: std.side,
        });
        toon.name = m.name;
        toon.userData.toonBase = { color: toon.color.clone(), shade: toon.shadeColorFactor.clone(), factor, textured: !!map, original: toon.color.clone() };
        out = toon;
        cache.set(m, out);
        converted++;
      }
      // (every eye with that material gets its texture coordinates, not only the first)
      else if (LOOKS[String(m.userData.look ?? "")]?.iris) irisUv(mesh);
      return out;
    };
    mesh.material = Array.isArray(mesh.material) ? mesh.material.map(convert) : convert(mesh.material);
  });
  for (const old of cache.keys()) old.dispose();
  return converted;
}

/**
 * How a part asks to be drawn (the material's extras.look, set by the server for models it knows): its shadow
 * (a factor of its colour), a light at its edges (rim), how sharp the shadow is. Parts that say nothing keep the
 * default look.
 */
interface Look {
  shade?: [number, number, number];
  rim?: [number, number, number];
  rimPower?: number;
  rimLift?: number;
  toony?: number;
  shift?: number;
  flat?: boolean;
  iris?: boolean;
  /** Reflections of polished gold (added on top, by where the surface faces). */
  gold?: boolean;
}
const LOOKS: Record<string, Look> = {
  // gold: deep bronze shadows and a bright edge, like polished metal
  metal: { shade: [0.5, 0.36, 0.22], rim: [0.6, 0.45, 0.2], rimPower: 3, toony: 0.95, shift: 0, gold: true },
  // white hair: lavender-grey shadows, drawn sharp
  hair: { shade: [0.7, 0.68, 0.86], toony: 0.95, shift: -0.12 },
  // cloth: soft lavender shadows; on black, a faint sheen shows its shape
  cloth: { shade: [0.74, 0.72, 0.88], rim: [0.16, 0.16, 0.22], rimPower: 4, toony: 0.85 },
  leather: { rim: [0.3, 0.3, 0.36], rimPower: 3, toony: 0.95 },
  nails: { rim: [0.35, 0.35, 0.4], rimPower: 3 },
  // eyes: drawn on (pupil, darker rim, the lid's shadow, a highlight), no shading
  iris: { flat: true, iris: true },
};

/**
 * Texture coordinates for an eye that has only a flat colour: the eye as seen from the front (rest pose), so a
 * drawn iris (irisTexture) lies on the part of it that shows. False if it has no size.
 */
function irisUv(mesh: THREE.Mesh): boolean {
  const g = mesh.geometry;
  const pos = g.getAttribute("position");
  if (!pos) return false;
  mesh.updateWorldMatrix(true, false);
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i < pos.count; i++) {
    const v = new THREE.Vector3().fromBufferAttribute(pos, i);
    if ((mesh as THREE.SkinnedMesh).isSkinnedMesh) (mesh as THREE.SkinnedMesh).applyBoneTransform(i, v);
    pts.push(v.applyMatrix4(mesh.matrixWorld));
  }
  const box = new THREE.Box3().setFromPoints(pts);
  const w = box.max.x - box.min.x, h = box.max.y - box.min.y;
  if (!(w > 1e-5 && h > 1e-5)) return false;
  // How much of it shows between the lids (half-closed eyes hide its top): rays from the front.
  let root: THREE.Object3D = mesh;
  while (root.parent) root = root.parent;
  root.traverse((o) => (o as THREE.SkinnedMesh).isSkinnedMesh && ((o as THREE.SkinnedMesh).computeBoundingSphere(), (o as THREE.SkinnedMesh).computeBoundingBox()));
  const rc = new THREE.Raycaster();
  let top = -Infinity, bottom = Infinity;
  for (let i = 0; i <= 10; i++)
    for (let j = 0; j <= 10; j++) {
      const at = new THREE.Vector3(box.min.x + (w * i) / 10, box.min.y + (h * j) / 10, box.max.z + 1);
      rc.set(at, new THREE.Vector3(0, 0, -1));
      const hit = rc.intersectObject(root, true).find((x) => x.object.visible && (x.object as THREE.Mesh).isMesh);
      if (hit?.object === mesh) (top = Math.max(top, hit.point.y)), (bottom = Math.min(bottom, hit.point.y));
    }
  // The drawing (as wide as the eye) is centred on it, or lower when the lids cover its middle, so the pupil shows.
  const c = box.getCenter(new THREE.Vector3());
  const cy = top > bottom ? Math.min(c.y, top - 0.45 * (top - bottom)) : c.y;
  g.setAttribute("uv", new THREE.Float32BufferAttribute(pts.flatMap((p) => [(p.x - c.x) / w + 0.5, (p.y - cy) / w + 0.5]), 2));
  return true;
}

/**
 * A drawn iris: lighter in the middle, a darker ring, the pupil, the shadow of the upper lid and a highlight (in
 * grey: the part's colour tints it).
 */
function irisTexture(): THREE.Texture | null {
  if (typeof document === "undefined") return null;
  const N = 128;
  const c = document.createElement("canvas");
  c.width = c.height = N;
  const x = c.getContext("2d");
  if (!x) return null;
  const grey = (k: number, a = 1) => `rgba(${Math.round(255 * k)},${Math.round(255 * k)},${Math.round(255 * k)},${a})`;
  const r = N / 2;
  const iris = x.createRadialGradient(r, r * 1.05, 0, r, r, r);
  iris.addColorStop(0, grey(1));
  iris.addColorStop(0.55, grey(0.9));
  iris.addColorStop(0.85, grey(0.6));
  iris.addColorStop(1, grey(0.35));
  x.fillStyle = iris;
  x.fillRect(0, 0, N, N);
  const lid = x.createLinearGradient(0, 0, 0, N * 0.55); // (the shadow of the upper lid)
  lid.addColorStop(0, grey(0.1, 0.85));
  lid.addColorStop(1, grey(0.1, 0));
  x.fillStyle = lid;
  x.fillRect(0, 0, N, N);
  x.fillStyle = grey(0.08);
  x.beginPath();
  x.ellipse(r, r * 1.02, r * 0.26, r * 0.3, 0, 0, Math.PI * 2);
  x.fill();
  x.fillStyle = grey(1);
  x.beginPath();
  x.ellipse(r * 0.68, r * 0.62, r * 0.16, r * 0.14, 0, 0, Math.PI * 2);
  x.fill();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/**
 * What polished gold reflects, by the direction its surface faces (a "matcap", added to its colour): a bright
 * highlight from above left with a hot spot, warm light from the sky, a dark band at the horizon, a reflection
 * from the floor and a bright edge. Black adds nothing. Made once.
 */
let goldMap: THREE.Texture | null | undefined;
export function goldReflections(): THREE.Texture | null {
  if (goldMap !== undefined) return goldMap;
  if (typeof document === "undefined") return (goldMap = null);
  const N = 128;
  const c = document.createElement("canvas");
  c.width = c.height = N;
  const x = c.getContext("2d");
  if (!x) return (goldMap = null);
  const blob = (cx: number, cy: number, r: number, rgb: string, a: number) => {
    const g = x.createRadialGradient(cx * N, cy * N, 0, cx * N, cy * N, r * N);
    g.addColorStop(0, `rgba(${rgb},${a})`);
    g.addColorStop(1, `rgba(${rgb},0)`);
    x.fillStyle = g;
    x.fillRect(0, 0, N, N);
  };
  x.fillStyle = "#000";
  x.fillRect(0, 0, N, N);
  const sky = x.createLinearGradient(0, 0, 0, N); // (warm sky above, nothing at the horizon, a little floor below)
  sky.addColorStop(0, "rgba(150,110,40,1)");
  sky.addColorStop(0.42, "rgba(40,25,5,1)");
  sky.addColorStop(0.55, "rgba(0,0,0,1)");
  sky.addColorStop(0.8, "rgba(70,45,10,1)");
  sky.addColorStop(1, "rgba(110,75,20,1)");
  x.fillStyle = sky;
  x.fillRect(0, 0, N, N);
  blob(0.36, 0.3, 0.32, "255,220,130", 0.9);
  blob(0.33, 0.26, 0.09, "255,250,225", 1);
  blob(0.7, 0.72, 0.18, "200,140,50", 0.5);
  const edge = x.createRadialGradient(N / 2, N / 2, N * 0.38, N / 2, N / 2, N * 0.5); // (light along its edges)
  edge.addColorStop(0, "rgba(255,200,90,0)");
  edge.addColorStop(1, "rgba(255,200,90,0.7)");
  x.fillStyle = edge;
  x.fillRect(0, 0, N, N);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.flipY = false; // (the top of the picture is what faces up)
  return (goldMap = t);
}

/** The shadow colour of an untextured toon material: its colour, darker (the factor). */
export function shadeOf(color: THREE.Color, factor: THREE.Color): THREE.Color {
  return color.clone().multiply(factor);
}

/**
 * Colours the user gave to parts of the model (Ajustes > Partes del modelo), by material: a new colour for an
 * untextured part, a tint for a textured one. Parts without a choice get their own colour back. Call
 * setToonBrightness afterwards.
 */
export function setPartColors(parts: Map<string, THREE.Object3D[]>, colors: Record<string, string>) {
  for (const [name, objs] of parts) {
    const want = colors[name];
    for (const o of objs) {
      const mats = (o as THREE.Mesh).isMesh ? ((o as THREE.Mesh).material as THREE.Material | THREE.Material[]) : [];
      for (const m of Array.isArray(mats) ? mats : [mats]) {
        const base = m.userData.toonBase as { color: THREE.Color; shade: THREE.Color; factor?: THREE.Color; textured?: boolean; original?: THREE.Color } | undefined;
        if (base?.original && base.factor) {
          base.color.copy(want ? new THREE.Color(want) : base.original);
          if (!base.textured) base.shade.copy(shadeOf(base.color, base.factor));
          continue;
        }
        // (a model's own toon materials: its colour, as it was)
        const c = (m as THREE.Material & { color?: THREE.Color }).color;
        if (!c?.isColor) continue;
        const orig = (m.userData.partOriginal ??= c.clone()) as THREE.Color;
        c.copy(want ? new THREE.Color(want) : orig);
      }
    }
  }
}

/** The colour of each part (its first material's own colour), as "#rrggbb". */
export function partColors(parts: Map<string, THREE.Object3D[]>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, objs] of parts) {
    const m = [(objs[0] as THREE.Mesh).material].flat()[0] as (THREE.Material & { color?: THREE.Color }) | undefined;
    const c = (m?.userData.toonBase?.original as THREE.Color | undefined) ?? (m?.userData.partOriginal as THREE.Color | undefined) ?? m?.color;
    if (c?.isColor) out[name] = `#${c.getHexString()}`;
  }
  return out;
}

/**
 * Brightness of the converted (toonify) materials, per character (soul "look.brightness"). The scene's ambient
 * light adds to the key light, so pale models can burn out to pure white: below 1 they are drawn darker.
 */
export function setToonBrightness(vrm: VRM, k: number) {
  vrm.scene.traverse((o) => {
    const mats = (o as THREE.Mesh).isMesh ? ((o as THREE.Mesh).material as THREE.Material | THREE.Material[]) : [];
    for (const m of Array.isArray(mats) ? mats : [mats]) {
      // (an outline follows its part's colour)
      const of = m.userData.outlineOf as MToonMaterial | undefined;
      if (of) (m as MToonMaterial).outlineColorFactor.copy(inkOf(of, k));
      const base = m.userData.toonBase as { color: THREE.Color; shade: THREE.Color } | undefined;
      // (copies made elsewhere, the eyelid's skin: their toonBase lost its colours in the copy; they keep theirs)
      if (!base?.color?.isColor || !base.shade?.isColor) continue;
      const t = m as MToonMaterial;
      t.color.copy(base.color).multiplyScalar(k);
      t.shadeColorFactor.copy(base.shade).multiplyScalar(k);
    }
  });
}

/**
 * "Sombreado anime": a hard two-tone light (lit or in shade, a sharp line between them) and a soft rim of light on
 * the edges, on every toon material of the model. Each material's own values are kept, so turning it off gives
 * them back. Call again after materials are replaced (touch-ups).
 */
export function setAnimeShading(vrm: VRM, on: boolean) {
  vrm.scene.traverse((o) => {
    const mats = (o as THREE.Mesh).isMesh ? ((o as THREE.Mesh).material as THREE.Material | THREE.Material[]) : [];
    for (const m of Array.isArray(mats) ? mats : [mats]) {
      const t = m as MToonMaterial;
      if (!t.isMToonMaterial || m.userData.outlineOf || m.userData.isLine) continue;
      type Orig = { toony: number; shift: number; rim: THREE.Color; power: number; lift: number; mix: number };
      let orig = m.userData.animeOrig as Orig | undefined;
      if (on && !orig) {
        orig = m.userData.animeOrig = {
          toony: t.shadingToonyFactor,
          shift: t.shadingShiftFactor,
          rim: t.parametricRimColorFactor.clone(),
          power: t.parametricRimFresnelPowerFactor,
          lift: t.parametricRimLiftFactor,
          mix: t.rimLightingMixFactor,
        };
      }
      if (!orig) continue;
      if (on) {
        t.shadingToonyFactor = 0.97; // (a sharp edge between light and shade)
        t.shadingShiftFactor = Math.min(orig.shift, -0.05); // (a bit more of her in light)
        t.parametricRimColorFactor.setRGB(0.28, 0.27, 0.3);
        t.parametricRimFresnelPowerFactor = 4;
        t.parametricRimLiftFactor = 0.02;
        t.rimLightingMixFactor = 1;
      } else {
        t.shadingToonyFactor = orig.toony;
        t.shadingShiftFactor = orig.shift;
        t.parametricRimColorFactor.copy(orig.rim);
        t.parametricRimFresnelPowerFactor = orig.power;
        t.parametricRimLiftFactor = orig.lift;
        t.rimLightingMixFactor = orig.mix;
        delete m.userData.animeOrig;
      }
    }
  });
}

/** Parts that get no outline: eyes, brows, lashes, mouth (a line around them reads as a stroke across the face). */
const NO_OUTLINE = /eye|iris|pupil|brow|mayu|lash|mouth|tooth|teeth|tongue|cheek|blush|outline/i;
/** Line width: a fraction of half the screen's height (about 1.2 px on a 1080 px screen), the same at any zoom. */
const OUTLINE_WIDTH = 0.0022;

/** The ink of an outline: the part's own colour, much darker (a fixed dark ink over a texture). */
function inkOf(m: MToonMaterial, k = 1): THREE.Color {
  const base = m.userData.toonBase as { color?: THREE.Color; textured?: boolean } | undefined;
  if (base?.textured || m.map) return new THREE.Color(0.02, 0.015, 0.02);
  // (copies of a material made elsewhere carry a toonBase without real colours)
  const c = base?.color?.isColor ? base.color : m.color;
  return c.clone().multiplyScalar(0.07 * k);
}

/**
 * Thin drawn outlines, cel-shading style: each toon mesh gets a copy of itself (sharing its geometry, bones and
 * expressions) that draws only its back faces, pushed out along the normals by a line's width on screen. Made
 * once, then shown or hidden. Meshes whose own (VRM) materials already draw an outline are left as they are.
 * Returns how many meshes have an outline.
 */
export function setOutlines(vrm: VRM, on: boolean): number {
  vrm.scene.userData.outlinesOn = on;
  const made = vrm.scene.userData.outlines as THREE.Mesh[] | undefined;
  if (made) {
    for (const o of made) o.visible = on;
    return made.length;
  }
  if (!on) return 0;
  const surfaces: THREE.Mesh[] = [];
  vrm.scene.traverse((o) => (o as THREE.Mesh).isMesh && surfaces.push(o as THREE.Mesh));
  const out: THREE.Mesh[] = [];
  for (const mesh of surfaces) {
    const line = outlineFor(mesh);
    if (line) out.push(line);
  }
  vrm.scene.userData.outlines = out;
  return out.length;
}

/**
 * The outline of one mesh (a copy drawn inside out and slightly larger, in dark ink), added as its child; null
 * for parts that get none. Also used for pieces the user repainted (see appearance.ts).
 */
export function outlineFor(mesh: THREE.Mesh): THREE.Mesh | null {
  const mats = [mesh.material].flat() as MToonMaterial[];
  if (mats.some((m) => (m as MToonMaterial).isOutline)) return null; // (the model's own outline)
  // (thinner on small things, bracelets, earrings: there a whole line's width would cover them)
  if (!mesh.geometry.boundingSphere) mesh.geometry.computeBoundingSphere();
  const radius = (mesh.geometry.boundingSphere?.radius ?? 1) * mesh.getWorldScale(new THREE.Vector3()).x;
  const size = THREE.MathUtils.clamp(radius / 0.25, 0.35, 1);
  let any = false;
  const lines = mats.map((m) => {
    const t = m as MToonMaterial;
    const use = t.isMToonMaterial && !t.transparent && t.outlineWidthMode === "none" && !NO_OUTLINE.test(m.name);
    if (!use) return new THREE.MeshBasicMaterial({ visible: false });
    any = true;
    const line = t.clone();
    line.userData = { outlineOf: t };
    line.name = `${t.name} (contorno)`;
    line.isOutline = true;
    line.side = THREE.BackSide;
    line.outlineWidthMode = "screenCoordinates";
    line.outlineWidthFactor = OUTLINE_WIDTH * size;
    line.outlineLightingMixFactor = 0;
    line.outlineColorFactor = inkOf(t);
    return line;
  });
  if (!any) {
    for (const l of lines) l.dispose();
    return null;
  }
  const material = Array.isArray(mesh.material) ? lines : lines[0];
  let line: THREE.Mesh;
  if ((mesh as THREE.SkinnedMesh).isSkinnedMesh) {
    const sk = mesh as THREE.SkinnedMesh;
    const s = new THREE.SkinnedMesh(sk.geometry, material);
    s.bindMode = sk.bindMode;
    s.bind(sk.skeleton, sk.bindMatrix);
    line = s;
  } else line = new THREE.Mesh(mesh.geometry, material);
  // (the same expressions: the same array of weights)
  line.morphTargetInfluences = mesh.morphTargetInfluences;
  line.morphTargetDictionary = mesh.morphTargetDictionary;
  line.frustumCulled = mesh.frustumCulled;
  line.renderOrder = mesh.renderOrder;
  line.raycast = () => {}; // (touches and clicks are on her, not on her lines)
  line.name = `${mesh.name} (contorno)`;
  line.userData.isLine = true;
  mesh.add(line); // (where the mesh is, and hidden with it)
  return line;
}

export function hideHelperMeshes(vrm: VRM): string[] {
  const meshes: THREE.Mesh[] = [];
  vrm.scene.traverse((o) => (o as THREE.Mesh).isMesh && meshes.push(o as THREE.Mesh));
  const mapOf = (m: THREE.Mesh) => ((Array.isArray(m.material) ? m.material[0] : m.material) as THREE.MeshStandardMaterial).map ?? null;
  const textured = meshes.filter((m) => mapOf(m)).length;
  const seen = new Set<string>();
  const hidden: string[] = [];
  for (const m of meshes) {
    const map = mapOf(m);
    const verts = m.geometry.getAttribute("position")?.count ?? 0;
    const mat = (Array.isArray(m.material) ? m.material[0] : m.material) as THREE.MeshStandardMaterial;
    const matName = mat.name;
    // A baked ambient-occlusion shadow layer: the game multiplies it over the body; drawn plainly it is a grey patch.
    if (/AO[_ ]?Shadow/i.test(matName)) {
      m.visible = false;
      hidden.push(`${matName} (shadow layer)`);
      continue;
    }
    // An outline drawn as a black copy of a mesh ("inverted hull"): the game draws only its back faces, pushed
    // out a little; drawn plainly it covers the whole model in black. (The toon materials draw their own outline.)
    if (/outline/i.test(matName) && !map) {
      m.visible = false;
      hidden.push(`${matName} (outline copy)`);
      continue;
    }
    // Fully transparent in the file (alpha 0): invisible in the original too (effects the game drives itself).
    // Converting it to a toon material would lose that and show it as a solid white or black patch.
    if (mat.transparent && mat.opacity <= 0.01) {
      m.visible = false;
      hidden.push(`${matName} (invisible)`);
      continue;
    }
    if (!map && textured >= meshes.length - 2 && verts < 500) {
      m.visible = false;
      hidden.push(`${matName} (untextured overlay)`);
      continue;
    }
    const key = `${verts}:${map?.uuid ?? "none"}`;
    if (map && verts > 1000 && seen.has(key)) {
      m.visible = false;
      hidden.push(`${matName} (duplicate)`);
    }
    seen.add(key);
  }
  return hidden;
}

const SPRING_CHAIN = /^Sp_(He_Hair|Hi_Tail|He_Acc|Hi_Ribbon|So_Collar)\w*_\d\d(_\d{3,4})?$/; // hair, tail, ribbons
const CHAIN_LINK = /^Sp_\w+_\d\d(_\d{3,4})?$/;

/**
 * Adds simple spring physics to "Sp_*" bone chains (hair, tail, ribbons) on models that have such chains but no
 * VRM spring-bone data. No colliders, so settings are stiff to keep hair from sinking into the body.
 * Returns undefined when the model already has springs or has no such chains.
 */
const BACK_DOWN = new THREE.Vector3(0, -1, -0.4).normalize();

/**
 * A long tail modelled sticking straight out behind her, level (Android 21's model: 2.5 m of it, like a pole):
 * bent at its joints so it hangs down to the floor and lies along it, its end curling up and to her right. The
 * springs then keep that shape. Tails modelled with a shape of their own are left as they are.
 */
function curlStraightTail(vrm: VRM, root: THREE.Object3D): void {
  const chain: THREE.Object3D[] = [];
  for (let o: THREE.Object3D | undefined = root; o; o = o.children.find((c) => /^rig_tail_\d+$/.test(c.name))) chain.push(o);
  if (chain.length < 4) return;
  vrm.scene.updateMatrixWorld(true);
  const P = chain.map((o) => o.getWorldPosition(new THREE.Vector3()));
  const dir = P[P.length - 1].clone().sub(P[0]);
  const len = dir.length();
  dir.normalize();
  const size = (vrm.humanoid.getRawBoneNode("head")?.getWorldPosition(new THREE.Vector3()).y ?? 1.35) / 0.85;
  const straight = P.every((p) => p.clone().sub(P[0]).cross(dir).length() < 0.03 * len);
  if (!straight || Math.abs(dir.y) > 0.2 || len < 0.5 * size) return;
  const L = len / (chain.length - 1);
  const floor = new THREE.Box3().setFromObject(vrm.scene).min.y + 0.03 * size;
  const hips = vrm.humanoid.getRawBoneNode("hips")?.getWorldPosition(new THREE.Vector3()) ?? P[0];
  const right = vrm.humanoid.getRawBoneNode("rightUpperArm")?.getWorldPosition(new THREE.Vector3());
  const side = right ? Math.sign(right.x - hips.x) || -1 : -1;
  const back = new THREE.Vector3(dir.x, 0, dir.z).normalize();
  // The direction of each stretch (the last joint's runs to the tip): down while above the floor, then along it,
  // then curling up and round to the side.
  let y = P[0].y;
  let onFloor = 0;
  const want: THREE.Vector3[] = chain.map(() => {
    const drop = Math.min(Math.sin((75 * Math.PI) / 180) * L, Math.max(0, y - floor));
    let pitch = Math.asin(drop / L); // (down)
    let yaw = 0;
    if (drop < 0.3 * L) {
      onFloor++;
      pitch = (-15 * Math.PI) / 180 * (onFloor - 1); // the end rises
      yaw = ((30 * Math.PI) / 180) * onFloor;
    }
    y -= Math.sin(pitch) * L;
    const flat = back.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), -side * yaw);
    return flat.multiplyScalar(Math.cos(pitch)).add(new THREE.Vector3(0, -Math.sin(pitch), 0)).normalize();
  });
  chain.forEach((o, k) => {
    vrm.scene.updateMatrixWorld(true);
    const at = o.getWorldPosition(new THREE.Vector3());
    const next = chain[k + 1]?.getWorldPosition(new THREE.Vector3());
    const now = next ? next.sub(at).normalize() : at.clone().sub(chain[k - 1].getWorldPosition(new THREE.Vector3())).normalize();
    const turn = new THREE.Quaternion().setFromUnitVectors(now, want[k]); // (in the world)
    const parentQ = o.parent!.getWorldQuaternion(new THREE.Quaternion());
    const local = parentQ.clone().invert().multiply(turn).multiply(parentQ);
    o.quaternion.premultiply(local);
  });
  vrm.scene.updateMatrixWorld(true);
}

/**
 * A tail stroked with the cursor swishes: while `amount` (0..1) lasts, its spring joints are pulled to one side
 * and the other a few times a second, harder at the tip; with 0 they get their own settings back.
 */
const tailBase = new WeakMap<VRMSpringBoneJoint, { dir: THREE.Vector3; power: number }>();
export function tailFlick(mgr: VRMSpringBoneManager | undefined, amount: number, t: number, side: number) {
  if (!mgr) return;
  let k = 0;
  for (const j of mgr.joints) {
    if (!/tail/i.test(j.bone.name)) continue;
    let base = tailBase.get(j);
    if (!base) tailBase.set(j, (base = { dir: j.settings.gravityDir.clone(), power: j.settings.gravityPower }));
    if (amount <= 0) {
      j.settings.gravityDir.copy(base.dir);
      j.settings.gravityPower = base.power;
      continue;
    }
    k++;
    const swing = Math.sin(t * 9 - k * 0.5) * (side || 1);
    j.settings.gravityDir.set(swing, 0.35, 0.25).normalize();
    j.settings.gravityPower = base.power + 1.6 * amount * Math.min(1, 0.4 + 0.1 * k);
  }
}

export function addSpringChains(vrm: VRM, hairDamping = 0): VRMSpringBoneManager | undefined {
  if (vrm.springBoneManager && vrm.springBoneManager.joints.size > 0) return undefined;
  const mgr = new VRMSpringBoneManager();
  let count = 0;
  // Hair chains made by the server's automatic rig ("rig_hair_<n>_<k>"): long hair, with the body as obstacles.
  const hairRoots: THREE.Object3D[] = [];
  vrm.scene.traverse((o) => {
    if (/^rig_hair_\d+_0$/.test(o.name)) hairRoots.push(o);
  });
  if (hairRoots.length) {
    const colliders = bodyColliders(vrm);
    const group = { colliders, name: "body" };
    // Hair lying on the shoulders is part of the head's hair there (half of each strand follows the head): pushed
    // off the shoulders it would be torn. Only lower down do the arms push it aside.
    const Hb = vrm.humanoid;
    const armBones = new Set(["leftShoulder", "rightShoulder", "leftUpperArm", "rightUpperArm"].map((b) => Hb.getRawBoneNode(b as never)).filter(Boolean));
    const upperGroup = { colliders: colliders.filter((c) => !armBones.has(c.parent!)), name: "body (no shoulders)" };
    const shoulderLine = (Hb.getRawBoneNode("leftUpperArm")?.getWorldPosition(new THREE.Vector3()).y ?? 1.2);
    const size = (vrm.humanoid.getRawBoneNode("head")?.getWorldPosition(new THREE.Vector3()).y ?? 1.35) / 0.85; // her height
    for (const root of hairRoots) {
      // the first link (around the face, down to the chin) stays with the head: only below it does hair swing,
      // so strands next to the eyes never wave in front of them
      // (a third of the way down: the second link of a 4-joint chain, the third of a 7-joint one)
      const chain: THREE.Object3D[] = [root];
      for (let o: THREE.Object3D | undefined = root; o; ) {
        o = o.children.find((c) => /^rig_hair_\d+_\d+$/.test(c.name));
        if (o) chain.push(o);
      }
      const first = chain[chain.length > 4 ? 2 : 1];
      // Long hair keeps the shape it was modelled in (some designs spread out on purpose, like feathers or a wing
      // behind her), only leaning a little back and swinging gently. The same for every long lock: neighbouring
      // locks share the strands between them, and moved apart they would tear them.
      const long = chain[chain.length - 1].getWorldPosition(new THREE.Vector3()).y < shoulderLine - 0.08 * size;
      for (let o: THREE.Object3D | undefined = first; o; ) {
        const next: THREE.Object3D | undefined = o.children.find((c) => /^rig_hair_\d+_\d+$/.test(c.name));
        if (!next) break; // the last joint is the tip: nothing hangs from it
        // (hair that does not hang straight down, e.g. flaring out, keeps its shape instead of collapsing)
        const d = next.getWorldPosition(new THREE.Vector3()).sub(o.getWorldPosition(new THREE.Vector3())).normalize();
        const hang = Math.max(0, -d.y);
        const settings = long
          ? { stiffness: 1.0 + (1 - hang) * 3, dragForce: 0.4 + 0.5 * hairDamping, gravityPower: 0.12, gravityDir: BACK_DOWN, hitRadius: 0.02 * size }
          : { stiffness: 0.55 + (1 - hang) * 3, dragForce: 0.35, gravityPower: 0.35 * hang * hang, gravityDir: new THREE.Vector3(0, -1, 0), hitRadius: 0.02 * size };
        const high = next.getWorldPosition(new THREE.Vector3()).y > shoulderLine - 0.08 * size;
        mgr.addJoint(new VRMSpringBoneJoint(o, next, settings, [high ? upperGroup : group])); // (a lock of hair is about this thick)
        count++;
        o = next;
      }
    }
  }
  // A tail chain made by the server's automatic rig ("rig_tail_<k>", from the hips): it keeps the shape it was
  // modelled in and only sways a little as she moves, far behind the body (no obstacles).
  const tailRoot = vrm.scene.getObjectByName("rig_tail_0");
  if (tailRoot) curlStraightTail(vrm, tailRoot);
  for (let o: THREE.Object3D | undefined = tailRoot; o; ) {
    const next: THREE.Object3D | undefined = o.children.find((c) => /^rig_tail_\d+$/.test(c.name));
    if (!next) break;
    mgr.addJoint(new VRMSpringBoneJoint(o, next, { stiffness: 2.5, dragForce: 0.6, gravityPower: 0.03, gravityDir: new THREE.Vector3(0, -1, 0), hitRadius: 0.02 }, []));
    count++;
    o = next;
  }
  // Chains named by part ("hair FA01", "Clothes Skirt CSA.001.L", "Clothes Veil ...", "Clothes Tail FB02.L"):
  // each one swings from its root, with the body as obstacles.
  const NAMED = /^(hair|clothes[ _](tail|skirt|flap|veil|acc|cloth))/i; // (not wings: they hold their shape) // (three.js turns spaces into "_")
  const base = (n: string) => n.replace(/(_\d+)+$/, "");
  // AdvancedSkeleton dynamic joints: "HairBL_03_JNT", "SkirtF_01_JNT", "ChestRibbonL_b_00_JNT", "EarlaceL_01_JNT"
  // (armour, weapons and ornaments that hold their shape are left alone)
  const JNT = /^(Hair|Skirt|\w*Ribbon|Earlace)\w*_\d\d_JNT(_\d+)?$/;
  const isLink = (o: THREE.Object3D) => (NAMED.test(base(o.name)) || (JNT.test(o.name) && !/Belt|Butter/i.test(o.name))) && !/_end/.test(o.name);
  const roots: THREE.Object3D[] = [];
  vrm.scene.traverse((o) => {
    if (isLink(o) && !(o.parent && isLink(o.parent))) roots.push(o);
  });
  if (roots.length) {
    const all = bodyColliders(vrm, true);
    vrm.scene.updateMatrixWorld(true);
    for (const c of all) c.updateWorldMatrix(true, false);
    const groups = new Map<string, { colliders: VRMSpringBoneCollider[]; name: string }>();
    // A link whose tip already lies inside one of the obstacles at rest (bangs rooted under the head's sphere)
    // would be pushed out of it for ever and stay bent: that obstacle is left out for that link.
    const groupFor = (tip: THREE.Vector3, r: number) => {
      const t = new THREE.Vector3();
      const keep = all.filter((c) => c.shape.calculateCollision(c.colliderMatrix, tip, r, t) >= 0);
      const key = keep.map((c) => all.indexOf(c)).join(",");
      let g = groups.get(key);
      if (!g) groups.set(key, (g = { colliders: keep, name: "body" }));
      return g;
    };
    const size = (vrm.humanoid.getRawBoneNode("head")?.getWorldPosition(new THREE.Vector3()).y ?? 1.35) / 0.85;
    const walk = (o: THREE.Object3D) => {
      const kids = o.children.filter(isLink);
      const next = kids[0] ?? o.children.find((c) => /_end/.test(c.name)) ?? null;
      // (a last joint with nothing after it has no direction to keep: it would swing to an arbitrary one)
      if (!next) return;
      const cloth = /clothes|skirt|ribbon/i.test(o.name);
      // Keep the shape the artist gave it: a link that does not hang down (a lock swept up or out, a flared
      // skirt) would collapse under gravity, so the further from "down" it points, the stiffer and lighter it is.
      let hang = 1;
      if (next) {
        const d = next.getWorldPosition(new THREE.Vector3()).sub(o.getWorldPosition(new THREE.Vector3())).normalize();
        hang = Math.max(0, -d.y); // 1 straight down .. 0 horizontal or up
      }
      const stiffness = (cloth ? 2.2 : 1.6) + (1 - hang) * 3;
      const gravityPower = (cloth ? 0.04 : 0.08) * hang * hang;
      mgr.addJoint(new VRMSpringBoneJoint(o, next, { stiffness, dragForce: 0.45, gravityPower, gravityDir: new THREE.Vector3(0, -1, 0), hitRadius: (cloth ? 0.015 : 0.02) * size }, [groupFor(next.getWorldPosition(new THREE.Vector3()), (cloth ? 0.015 : 0.02) * size)]));
      count++;
      for (const k of kids) walk(k);
    };
    for (const r of roots) walk(r);
  }
  vrm.scene.traverse((o) => {
    if (!SPRING_CHAIN.test(o.name)) return;
    const next = o.children.find((c) => CHAIN_LINK.test(c.name)) ?? o.children.find((c) => /_end(_\d+)?$/.test(c.name)) ?? null;
    const isTail = /Tail/.test(o.name);
    mgr.addJoint(new VRMSpringBoneJoint(o, next, { stiffness: isTail ? 0.9 : 1.6, dragForce: 0.55, gravityPower: isTail ? 0.06 : 0.02, gravityDir: new THREE.Vector3(0, -1, 0), hitRadius: 0.01 }));
    count++;
  });
  if (count === 0) return undefined;
  mgr.setInitState();
  return mgr;
}

/**
 * Spheres and capsules standing for her head, neck, chest, hips and upper arms, so swinging hair slides over the
 * body instead of through it. Sizes from her height. Each collider is attached to its bone with the bone's world
 * scale undone, so its radius is in metres whatever the skeleton's scale.
 */
function bodyColliders(vrm: VRM, legs = false): VRMSpringBoneCollider[] {
  const H = vrm.humanoid;
  const size = (H.getRawBoneNode("head")?.getWorldPosition(new THREE.Vector3()).y ?? 1.35) / 0.85;
  const out: VRMSpringBoneCollider[] = [];
  const attach = (bone: string, shape: VRMSpringBoneColliderShapeSphere | VRMSpringBoneColliderShapeCapsule) => {
    const b = H.getRawBoneNode(bone as never);
    if (!b) return;
    const c = new VRMSpringBoneCollider(shape);
    b.updateWorldMatrix(true, false);
    c.scale.setScalar(1 / (b.getWorldScale(new THREE.Vector3()).x || 1));
    b.add(c);
    out.push(c);
  };
  const toward = (from: string, to: string, k = 1) => {
    const a = H.getRawBoneNode(from as never);
    const b = H.getRawBoneNode(to as never);
    if (!a || !b) return new THREE.Vector3();
    const d = b.getWorldPosition(new THREE.Vector3()).sub(a.getWorldPosition(new THREE.Vector3())).multiplyScalar(k);
    // into the bone's (unscaled) frame
    const q = a.getWorldQuaternion(new THREE.Quaternion()).invert();
    return d.applyQuaternion(q);
  };
  attach("head", new VRMSpringBoneColliderShapeSphere({ radius: 0.062 * size, offset: new THREE.Vector3(0, 0.05 * size, 0.005 * size) }));
  attach("neck", new VRMSpringBoneColliderShapeSphere({ radius: 0.03 * size }));
  // The torso, measured on her own mesh: at several heights, its width and depth around the body's middle line
  // (vertices that follow the spine bones). Each slice becomes spheres side by side filling that ellipse.
  const core = ["hips", "spine", "chest", "upperChest"].map((n) => H.getRawBoneNode(n as never)).filter((b): b is THREE.Object3D => !!b);
  const hipsY = core[0]?.getWorldPosition(new THREE.Vector3()).y ?? 0.8;
  const neckY = (H.getRawBoneNode("neck") ?? H.getRawBoneNode("head"))?.getWorldPosition(new THREE.Vector3()).y ?? hipsY + 0.5;
  const SL = 6;
  const slices: { xs: number[]; zs: number[] }[] = Array.from({ length: SL }, () => ({ xs: [], zs: [] }));
  const coreSet = new Set(core);
  vrm.scene.updateMatrixWorld(true);
  const v = new THREE.Vector3();
  vrm.scene.traverse((o) => {
    const m = o as THREE.SkinnedMesh;
    if (!m.isSkinnedMesh || !m.visible) return;
    const pos = m.geometry.attributes.position, si = m.geometry.attributes.skinIndex, sw = m.geometry.attributes.skinWeight;
    if (!si || !sw) return;
    for (let i = 0; i < pos.count; i += 2) {
      let best = 0;
      for (let k = 1; k < 4; k++) if (sw.getComponent(i, k) > sw.getComponent(i, best)) best = k;
      if (!coreSet.has(m.skeleton.bones[si.getComponent(i, best)])) continue;
      m.getVertexPosition(i, v).applyMatrix4(m.matrixWorld);
      const f = (v.y - hipsY) / (neckY - hipsY);
      if (f < 0 || f >= 1) continue;
      const sl = slices[Math.floor(f * SL)];
      sl.xs.push(v.x);
      sl.zs.push(v.z);
    }
  });
  const pct = (a: number[], q: number) => [...a].sort((x, y) => x - y)[Math.floor(q * (a.length - 1))];
  const hipsBone = core[0];
  slices.forEach((sl, k) => {
    if (sl.xs.length < 20 || !hipsBone) return;
    const x0 = pct(sl.xs, 0.04), x1 = pct(sl.xs, 0.96), z0 = pct(sl.zs, 0.04), z1 = pct(sl.zs, 0.96);
    const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2, hx = (x1 - x0) / 2, hz = (z1 - z0) / 2;
    const r = Math.min(hx, hz) * 1.05;
    const y = hipsY + ((k + 0.5) / SL) * (neckY - hipsY);
    const n = Math.max(1, Math.round(hx / r));
    // which bone carries this height (so the spheres bend with her)
    const bone = core.reduce((a, b) => (b.getWorldPosition(new THREE.Vector3()).y <= y ? b : a), core[0]);
    const bw = bone.getWorldPosition(new THREE.Vector3());
    const q = bone.getWorldQuaternion(new THREE.Quaternion()).invert();
    for (let j = 0; j < n; j++) {
      const x = n === 1 ? cx : cx - hx + r + (j * (2 * hx - 2 * r)) / (n - 1);
      const offset = new THREE.Vector3(x, y, cz).sub(bw).applyQuaternion(q);
      const c = new VRMSpringBoneCollider(new VRMSpringBoneColliderShapeSphere({ radius: r, offset }));
      c.scale.setScalar(1 / (bone.getWorldScale(new THREE.Vector3()).x || 1));
      bone.add(c);
      out.push(c);
    }
  });
  attach("hips", new VRMSpringBoneColliderShapeSphere({ radius: 0.09 * size }));
  // Shoulders and upper arms: capsules as thick as her own sleeves (measured on the mesh around each bone).
  const thickness = (bone: string, child: string) => {
    const a = H.getRawBoneNode(bone as never);
    const c = H.getRawBoneNode(child as never);
    if (!a || !c) return 0.03 * size;
    const A = a.getWorldPosition(new THREE.Vector3());
    const d = c.getWorldPosition(new THREE.Vector3()).sub(A);
    const L = d.length();
    d.normalize();
    const rs: number[] = [];
    const t = new THREE.Vector3();
    vrm.scene.traverse((o) => {
      const m = o as THREE.SkinnedMesh;
      if (!m.isSkinnedMesh || !m.visible) return;
      const si = m.geometry.attributes.skinIndex, sw = m.geometry.attributes.skinWeight;
      if (!si || !sw) return;
      for (let i = 0; i < m.geometry.attributes.position.count; i += 2) {
        let best = 0;
        for (let k = 1; k < 4; k++) if (sw.getComponent(i, k) > sw.getComponent(i, best)) best = k;
        if (m.skeleton.bones[si.getComponent(i, best)] !== a) continue;
        m.getVertexPosition(i, t).applyMatrix4(m.matrixWorld);
        const s2 = Math.max(0, Math.min(L, t.clone().sub(A).dot(d)));
        rs.push(t.distanceTo(A.clone().addScaledVector(d, s2)));
      }
    });
    if (rs.length < 20) return 0.03 * size;
    rs.sort((x, y) => x - y);
    return rs[Math.floor(rs.length * 0.9)];
  };
  if (legs) for (const s of ["left", "right"]) {
    // thighs, as thick as the mesh around them, so skirts slide over the legs
    attach(`${s}UpperLeg`, new VRMSpringBoneColliderShapeCapsule({ radius: thickness(`${s}UpperLeg`, `${s}LowerLeg`), tail: toward(`${s}UpperLeg`, `${s}LowerLeg`) }));
    attach(`${s}LowerLeg`, new VRMSpringBoneColliderShapeCapsule({ radius: thickness(`${s}LowerLeg`, `${s}Foot`), tail: toward(`${s}LowerLeg`, `${s}Foot`) }));
  }
  for (const s of ["left", "right"]) {
    attach(`${s}UpperArm`, new VRMSpringBoneColliderShapeCapsule({ radius: thickness(`${s}UpperArm`, `${s}LowerArm`), tail: toward(`${s}UpperArm`, `${s}LowerArm`) }));
    attach(`${s}Shoulder`, new VRMSpringBoneColliderShapeCapsule({ radius: thickness(`${s}Shoulder`, `${s}UpperArm`), tail: toward(`${s}Shoulder`, `${s}UpperArm`) }));
  }
  return out;
}

/**
 * Makes sure she stands up and faces the camera (+z): some converted models keep a rotation from their original
 * tool (lying down, leaning, or turned away). The body's own axis decides: hips -> head must point up, and the
 * eyes (or toes) must be in front. Upright models are left untouched. Returns true if it had to turn her.
 */
export function standUpright(vrm: VRM): boolean {
  const H = vrm.humanoid;
  const hips = H.getRawBoneNode("hips");
  const head = H.getRawBoneNode("head");
  if (!hips || !head) return false;
  vrm.scene.updateMatrixWorld(true);
  const W = (o: THREE.Object3D) => o.getWorldPosition(new THREE.Vector3());
  let turned = false;
  const up = W(head).sub(W(hips)).normalize();
  if (up.y < 0.95) {
    vrm.scene.quaternion.premultiply(new THREE.Quaternion().setFromUnitVectors(up, new THREE.Vector3(0, 1, 0)));
    vrm.scene.updateMatrixWorld(true);
    turned = true;
  }
  // facing: from the head to the eyes (or from the ankles to the toes), on the ground plane
  const eyes = (["leftEye", "rightEye"] as const).map((n) => H.getRawBoneNode(n)).filter((b): b is THREE.Object3D => !!b);
  const toes = (["leftToes", "rightToes"] as const).map((n) => H.getRawBoneNode(n)).filter((b): b is THREE.Object3D => !!b);
  const feet = (["leftFoot", "rightFoot"] as const).map((n) => H.getRawBoneNode(n)).filter((b): b is THREE.Object3D => !!b);
  const mid = (os: THREE.Object3D[]) => os.reduce((s, o) => s.add(W(o)), new THREE.Vector3()).multiplyScalar(1 / os.length);
  // (the toes are the safest guide: eye bones sometimes sit at the back of the eyeball, behind the head bone)
  void eyes;
  const f = toes.length && feet.length ? mid(toes).sub(mid(feet)) : undefined;
  if (f) {
    f.y = 0;
    // only when she is clearly turned (sideways or away): feet are often splayed a little
    if (f.lengthSq() > 1e-8 && f.normalize().z < 0.3) {
      const yaw = Math.atan2(f.x, f.z); // how far she is turned from +z
      vrm.scene.quaternion.premultiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -yaw));
      vrm.scene.updateMatrixWorld(true);
      turned = true;
    }
  }
  // feet back on the ground
  if (turned) {
    const box = new THREE.Box3().setFromObject(vrm.scene);
    vrm.scene.position.y -= box.min.y;
    vrm.scene.updateMatrixWorld(true);
    console.info("[avatar] the model was not standing up / facing the camera: turned upright");
  }
  return turned;
}

/**
 * True when the body mesh, as it is drawn, does not stand like its skeleton (it is deeper than it is tall):
 * some re-rigging tools put an upright skeleton on a mesh that is still lying down.
 */
export function meshLyingDown(vrm: VRM): boolean {
  vrm.scene.updateMatrixWorld(true);
  const ys: number[] = [];
  const zs: number[] = [];
  const t = new THREE.Vector3();
  vrm.scene.traverse((o) => {
    const m = o as THREE.SkinnedMesh;
    if (!m.isSkinnedMesh || !m.visible) return;
    const P = m.geometry.attributes.position;
    for (let i = 0; i < P.count; i += 9) {
      m.getVertexPosition(i, t);
      m.localToWorld(t);
      ys.push(t.y);
      zs.push(t.z);
    }
  });
  if (ys.length < 100) return false;
  // 2nd..98th percentile: a cape, a whip or a few stray points must not count (upright models measure <= 0.5)
  const span = (a: number[]) => {
    const s2 = [...a].sort((x, y) => x - y);
    return s2[Math.floor(0.98 * (s2.length - 1))] - s2[Math.floor(0.02 * (s2.length - 1))];
  };
  return span(zs) > 1.0 * span(ys);
}

/** Close-up for icons: the face, plus hat/ears when the model has them. */
export function faceFraming(vrm: VRM, headY: number, fovDeg: number): { y: number; dist: number } {
  const top = new THREE.Box3().setFromObject(vrm.scene).max.y;
  if (!Number.isFinite(top) || top - headY < 0.3) return { y: headY + 0.045, dist: 1.15 }; // ordinary head
  const hi = top + 0.02;
  const lo = headY - 0.07; // just under the chin
  return { y: (hi + lo) / 2, dist: (hi - lo) / 2 / Math.tan(THREE.MathUtils.degToRad(fovDeg / 2)) };
}

/**
 * Full-screen framing: from the top of the head (hat/ears included) down to the upper thighs, placed in the
 * upper part of the view so the controls at the bottom do not cover her. Works for any aspect ratio.
 */
export function fullFraming(vrm: VRM, fovDeg: number, aspect: number): { y: number; dist: number } {
  const box = new THREE.Box3().setFromObject(vrm.scene);
  const hips = vrm.humanoid.getNormalizedBoneNode("hips")?.getWorldPosition(new THREE.Vector3()).y ?? box.min.y + (box.max.y - box.min.y) * 0.5;
  const hi = box.max.y + 0.04;
  const lo = hips - 0.2;
  const visibleH = (hi - lo) / 0.7; // she fills the top ~70%, the controls take the rest
  const tan = Math.tan(THREE.MathUtils.degToRad(fovDeg / 2));
  const halfW = 0.42; // shoulders, arms and hair
  const dist = Math.max(visibleH / 2 / tan, halfW / (tan * Math.max(aspect, 0.3)));
  const visible = 2 * dist * tan;
  return { y: hi - visible / 2, dist };
}
