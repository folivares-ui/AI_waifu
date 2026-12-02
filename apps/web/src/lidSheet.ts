import * as THREE from "three";
import { texelReader } from "./eyeCurtain";

/**
 * Skin over a shut eye, for eyes made of separate pieces in front of the face (models the app rigs itself, with
 * lid bones on the lash strips, see autorig on the server). Closing such an eye flattens the eye pieces and
 * brings the upper lashes down, but the face behind the eye is painted as the white of the eye (Columbina), so it
 * showed between the lashes and the flattened eye: the eye never looked shut.
 *
 * This is a sheet of the face's own skin colour lying in the eye's outline, between the face behind and the eye
 * pieces (so the eye and the lashes stay in front of it): from the top of the eye down to the lashes as they come
 * down. Hidden while the eye is open. Built in the rest pose, kept in the head bone's space.
 */

const COLS = 12;
const ROWS = 5;

type Bone = THREE.Object3D;

/** The bone with most weight on a vertex of a skinned mesh. */
function mainBone(m: THREE.SkinnedMesh, i: number): Bone | undefined {
  const si = m.geometry.attributes.skinIndex, sw = m.geometry.attributes.skinWeight;
  if (!si || !sw) return undefined;
  let best = 0, bw = -1;
  for (let k = 0; k < 4; k++) {
    const w = sw.getComponent(i, k);
    if (w > bw) (bw = w), (best = si.getComponent(i, k));
  }
  return m.skeleton.bones[best];
}

export class LidSheet {
  private mesh: THREE.Mesh;
  private last = "";
  private constructor(
    head: Bone,
    material: THREE.Material,
    uv: [number, number],
    private toHead: THREE.Matrix4,
    /** Per column (rest pose, world): x, top of the eye, bottom of the eye, lowest point of the upper lashes, depth of the sheet. */
    private cols: { x: number; top: number; bottom: number; lash: number; z: number }[],
    /** Middle of the eye (its bone's height). */
    private mid: number,
  ) {
    const n = cols.length * ROWS;
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(new Float32Array(n * 3), 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(new Float32Array(n * 3), 3));
    g.setAttribute("uv", new THREE.Float32BufferAttribute(new Float32Array(n * 2).map((_, k) => uv[k % 2]), 2));
    const idx: number[] = [];
    for (let c = 0; c < cols.length - 1; c++)
      for (let r = 0; r < ROWS - 1; r++) {
        const a = c * ROWS + r, b = a + 1, d = a + ROWS, e = d + 1;
        idx.push(a, b, d, b, e, d);
      }
    g.setIndex(idx);
    this.mesh = new THREE.Mesh(g, material);
    this.mesh.name = "eyelid (skin)";
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    head.add(this.mesh);
  }

  /** For one eye: its bone, the bones of its upper and lower lashes, and the head. Undefined if the face does not fit. */
  static build(scene: THREE.Object3D, head: Bone, eye: Bone, upper: Bone, lower: Bone | undefined): LidSheet | undefined {
    scene.updateMatrixWorld(true);
    const eyeP: THREE.Vector3[] = [], lashP: THREE.Vector3[] = [];
    const t = new THREE.Vector3();
    scene.traverse((o) => {
      const m = o as THREE.SkinnedMesh;
      if (!m.isSkinnedMesh || !m.geometry.attributes.skinIndex) return;
      for (let i = 0; i < m.geometry.attributes.position.count; i++) {
        const b = mainBone(m, i);
        if (b !== eye && b !== upper) continue;
        m.getVertexPosition(i, t).applyMatrix4(m.matrixWorld);
        (b === eye ? eyeP : lashP).push(t.clone());
      }
    });
    if (eyeP.length < 8 || lashP.length < 4) return undefined;
    const x0 = Math.min(...eyeP.map((p) => p.x)), x1 = Math.max(...eyeP.map((p) => p.x));
    const w = x1 - x0;
    if (!(w > 0.005 && w < 0.1)) return undefined;
    const mid = eye.getWorldPosition(new THREE.Vector3()).y;
    // what lies behind the eye (the face), from the front: not the eye, its lashes or hair in front of it
    const rc = new THREE.Raycaster();
    const ours = new Set<Bone | undefined>([eye, upper, lower]);
    const behind = (x: number, y: number, front: number) => {
      rc.set(new THREE.Vector3(x, y, front + 1), new THREE.Vector3(0, 0, -1));
      for (const h of rc.intersectObject(scene, true)) {
        const m = h.object as THREE.SkinnedMesh;
        if (!m.isSkinnedMesh || !h.face || ours.has(mainBone(m, h.face.a))) continue;
        if (h.point.z < front) return h;
      }
      return undefined;
    };
    let face: THREE.Mesh | undefined;
    const cols: { x: number; top: number; bottom: number; lash: number; z: number; front: number }[] = [];
    for (let c = 0; c <= COLS; c++) {
      const x = x0 + (w * c) / COLS;
      const near = (P: THREE.Vector3[]) => P.filter((p) => Math.abs(p.x - x) < w / COLS);
      const e = near(eyeP), l = near(lashP);
      if (e.length < 2) continue;
      const top = Math.max(...e.map((p) => p.y)), bottom = Math.min(...e.map((p) => p.y));
      const front = Math.min(...e.map((p) => p.z)); // (the eye's back edge, at this column)
      let zb = -Infinity;
      for (const f of [0.3, 0.5, 0.7]) {
        const h = behind(x, bottom + (top - bottom) * f, front);
        if (h && h.point.z > front - 0.02) (zb = Math.max(zb, h.point.z)), (face ??= h.object as THREE.Mesh);
      }
      // between the face and the eye, nearer the face
      const z = isFinite(zb) ? Math.min(front - 0.0005, zb + Math.max(0.0008, (front - zb) * 0.3)) : front - 0.002;
      cols.push({ x, top, bottom, lash: l.length ? Math.min(...l.map((p) => p.y)) : top, z, front });
    }
    if (cols.length < 4 || !face) return undefined;
    // The white of the eye painted on the face can reach past the eye pieces at a corner (it wraps round the
    // eyeball): columns there too, as long as the face behind is still that white (light and not warm, unlike skin).
    const texel = texelReader(face);
    const white = (h: THREE.Intersection | undefined) => {
      const c = h?.uv && h.object === face ? texel?.(h.uv.x, h.uv.y) : undefined;
      return !!c && c[0] + c[1] + c[2] > 1.6 && c[2] > c[0] - 0.025;
    };
    // (and beyond the eye pieces' outline above and below, which is rounder than the opening)
    const eyeTop = Math.max(...cols.map((c) => c.top)), eyeBottom = Math.min(...cols.map((c) => c.bottom));
    const roof = eyeTop + 0.003, floor = eyeBottom - 0.003;
    const whiteSpan = (x: number, front: number) => {
      let top = -Infinity, low = Infinity, zb = -Infinity;
      for (let j = 0; j <= 40; j++) {
        const y = floor + ((roof - floor) * j) / 40;
        const h = behind(x, y, front);
        if (white(h)) (top = Math.max(top, y)), (low = Math.min(low, y)), (zb = Math.max(zb, h!.point.z));
      }
      return { top, low, zb };
    };
    for (const c of cols) {
      const t = whiteSpan(c.x, c.front + 0.02);
      if (!isFinite(t.top)) continue;
      c.top = Math.max(c.top, t.top + 0.0012);
      c.bottom = Math.min(c.bottom, t.low - 0.001);
      c.z = Math.min(c.front - 0.0005, Math.max(c.z, t.zb + 0.0012));
    }
    for (const dir of [-1, 1]) {
      const edge = dir < 0 ? cols[0] : cols[cols.length - 1];
      for (let k = 1; k <= 16; k++) {
        const x = edge.x + dir * k * 0.0006;
        const t = whiteSpan(x, edge.front + 0.02);
        if (!isFinite(t.top)) break;
        const l = lashP.filter((p) => Math.abs(p.x - x) < 0.0015);
        // (in front of that white even where it is painted on the skin's surface, as at the corners, where the
        // lashes covered it)
        const col = { x, top: t.top + 0.0012, bottom: t.low - 0.001, lash: l.length ? Math.min(...l.map((p) => p.y)) : edge.lash, z: t.zb + 0.0012, front: Infinity };
        if (dir < 0) cols.unshift(col);
        else cols.push(col);
      }
    }
    // its colour: the skin just under the eye (the cheek), where it is like the skin above the lashes
    const uvAt = (x: number, y: number) => {
      const h = behind(x, y, 10);
      return h?.uv && h.object === face ? ([h.uv.x, h.uv.y] as [number, number]) : undefined;
    };
    const cx = (x0 + x1) / 2;
    const cands = [0.25, 0.4, 0.55].map((f) => uvAt(cx, floor - f * (eyeTop - eyeBottom))).filter((u): u is [number, number] => !!u);
    if (!cands.length) return undefined;
    // the brightest (blush and shadows are darker than the bare skin)
    const lum = (u: [number, number]) => {
      const c = texel?.(u[0], u[1]);
      return c ? c[0] + c[1] + c[2] : 0;
    };
    const uv = cands.reduce((a, b) => (lum(b) > lum(a) ? b : a));
    const mat = [face.material].flat()[0].clone();
    mat.side = THREE.DoubleSide;
    head.updateMatrixWorld(true);
    const toHead = head.matrixWorld.clone().invert();
    return new LidSheet(head, mat, uv, toHead, cols, mid);
  }

  /**
   * `close`: how shut the eye is (0..1); `lashDy`: how far the upper lashes have moved up (negative: down);
   * `eyeDy`: how far the middle of the eye has moved up. Rest-pose metres.
   */
  apply(close: number, lashDy: number, eyeDy: number) {
    const key = `${close.toFixed(3)} ${lashDy.toFixed(5)} ${eyeDy.toFixed(5)}`;
    if (key === this.last) return;
    this.last = key;
    this.mesh.visible = close > 0.02;
    if (!this.mesh.visible) return;
    const p = this.mesh.geometry.attributes.position as THREE.BufferAttribute;
    const v = new THREE.Vector3();
    this.cols.forEach((c, k) => {
      const top = c.top + 0.0005;
      // down to the lashes, or to the middle of the eye if they are not there yet (the eye covers the rest)
      const bottom = Math.max(c.bottom, Math.min(c.lash + lashDy, this.mid + eyeDy));
      for (let r = 0; r < ROWS; r++) {
        const y = top + ((Math.min(bottom, top) - top) * r) / (ROWS - 1);
        v.set(c.x, y, c.z).applyMatrix4(this.toHead);
        p.setXYZ(k * ROWS + r, v.x, v.y, v.z);
      }
    });
    p.needsUpdate = true;
    this.mesh.geometry.computeVertexNormals();
    this.mesh.geometry.boundingSphere = null; // (moved: recomputed when needed, e.g. for picking)
    this.mesh.geometry.boundingBox = null;
  }
}
