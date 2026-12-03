import * as THREE from "three";

/**
 * Eyelids for eyes that are only painted: both eyes (with their lashes, often the eyebrows too) drawn on one strip
 * across the face, cut by the app's rig into a left and a right half on the eye bones (Tsunade). There is nothing
 * to bring down over such an eye, and squashing the strip squashes the eyebrow with it.
 *
 * So the lids are painted too, in the strip's own picture: the painted eye is found there (the patch that stands
 * out from the skin around it and holds the darkest ink, the iris, without the eyebrow's arc above it), and a few
 * copies of the picture are made with the skin coming down over each eye and a dark line of lashes along its edge.
 * Closing the eyes swaps the strip's picture for one of these: lit, shaded and bent exactly like the rest of it.
 */

const FRAMES = 6;
/** The copies are drawn this many times bigger than the picture (smoother lash lines on small textures). */
const UP = 4;

type Bone = THREE.Object3D;
type RGB = [number, number, number];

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

/** A painted eye in a patch of the picture: per column its top and bottom rows (undefined: no eye there). */
export interface PaintedEye {
  cols: ({ top: number; bottom: number } | undefined)[];
  /** The eye's upper edge (the first row of its body; the eyebrow is above it). */
  top: number;
  skin: RGB;
}

/**
 * Finds the painted eye in a patch of colours (rows from the top of the eye as seen). The skin is the most common
 * colour; the eye is the blob of other colours that holds the darkest texel, cut to the rows where it is wide (an
 * eyebrow drawn close can touch the eye's outer lashes). Exported for tests.
 */
export function findPaintedEye(grid: RGB[][]): PaintedEye | undefined {
  const rows = grid.length, cols = grid[0]?.length ?? 0;
  if (!rows || !cols) return undefined;
  const q = (c: RGB) => c.map((x) => Math.round(x * 15)).join(",");
  const count = new Map<string, { n: number; c: RGB }>();
  for (const row of grid) for (const c of row) {
    const e = count.get(q(c));
    if (e) e.n++;
    else count.set(q(c), { n: 1, c });
  }
  const skin = [...count.values()].sort((a, b) => b.n - a.n)[0].c;
  const dist = (c: RGB) => Math.hypot(c[0] - skin[0], c[1] - skin[1], c[2] - skin[2]);
  const ink = grid.map((row) => row.map((c) => dist(c) > 0.12));
  let dark: [number, number] | undefined, lum = Infinity;
  grid.forEach((row, r) => row.forEach((c, k) => {
    const l = 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2];
    if (ink[r][k] && l < lum) (lum = l), (dark = [r, k]);
  }));
  if (!dark) return undefined;
  // The eye: grown row by row from the iris, through runs of ink (gaps of a texel closed) that overlap the runs
  // taken in the row next to them. An eyebrow drawn down to the eye's corner touches it, but in rows of its own
  // beside the eye, so it is not taken.
  const runsOf = (r: number) => {
    const out: [number, number][] = [];
    for (let k = 0; k < cols; k++) {
      if (!ink[r][k]) continue;
      const last = out[out.length - 1];
      if (last && k - last[1] <= 2) last[1] = k;
      else out.push([k, k]);
    }
    return out;
  };
  const taken = new Map<number, [number, number][]>();
  const start = runsOf(dark[0]).filter(([a, b]) => a <= dark![1] && b >= dark![1]);
  taken.set(dark[0], start);
  for (const dir of [-1, 1]) {
    let prev = start;
    for (let r = dark[0] + dir; r >= 0 && r < rows && prev.length; r += dir) {
      const next = runsOf(r).filter(([a, b]) => prev.some(([c, d]) => a <= d && b >= c));
      if (next.length) taken.set(r, next);
      prev = next;
    }
  }
  const width = (r: number) => (taken.get(r) ?? []).reduce((a, [c, d]) => a + d - c + 1, 0);
  const rowsTaken = [...taken.keys()].sort((a, b) => a - b);
  const widest = Math.max(...rowsTaken.map(width));
  if (rowsTaken.length < 3 || widest < 4) return undefined;
  // (its top: the first row that is wide; a lash flicked up at the corner is left showing, like a lash)
  const r0 = rowsTaken.find((r) => width(r) >= 0.4 * widest)!;
  const out = Array.from({ length: cols }, (_, k) => {
    let top = -1, bottom = -1;
    for (const r of rowsTaken) if (r >= r0 && (taken.get(r) ?? []).some(([c, d]) => k >= c && k <= d)) {
      if (top < 0) top = r;
      bottom = r;
    }
    return top < 0 ? undefined : { top, bottom };
  });
  if (out.filter(Boolean).length < 4) return undefined;
  return { cols: out, top: r0, skin };
}

/** The eye's lower edge as a parabola through the bottoms of its columns, never above its top. */
function smoothBottom(eye: PaintedEye, c0: number, c1: number): (i: number) => number {
  let s0 = 0, s1 = 0, s2 = 0, s3 = 0, s4 = 0, t0 = 0, t1 = 0, t2 = 0;
  for (let i = c0; i <= c1; i++) {
    const c = eye.cols[i];
    if (!c) continue;
    const x = (i - c0) / Math.max(1, c1 - c0), y = c.bottom + 1;
    s0++; s1 += x; s2 += x * x; s3 += x * x * x; s4 += x * x * x * x; t0 += y; t1 += x * y; t2 += x * x * y;
  }
  const M = new THREE.Matrix3().set(s4, s3, s2, s3, s2, s1, s2, s1, s0);
  const ok = Math.abs(M.determinant()) > 1e-9;
  const p = ok ? new THREE.Vector3(t2, t1, t0).applyMatrix3(M.invert()) : new THREE.Vector3(0, 0, t0 / Math.max(1, s0));
  return (i) => {
    const x = (Math.max(c0, Math.min(c1, i)) - c0) / Math.max(1, c1 - c0);
    return Math.max(eye.top + 1, p.x * x * x + p.y * x + p.z);
  };
}

type MapMaterial = THREE.Material & { map?: THREE.Texture | null; shadeMultiplyTexture?: THREE.Texture | null };

export class PaintedLid {
  private frames: THREE.Texture[];
  private mat: MapMaterial;
  private shared: boolean;
  private shown = 0;

  private constructor(private mesh: THREE.SkinnedMesh, private original: THREE.Texture, frames: THREE.Texture[]) {
    this.frames = [original, ...frames];
    const m = [mesh.material].flat()[0] as MapMaterial;
    // (its own copy of the material: the picture may be shared with other pieces)
    this.mat = m.clone();
    this.shared = m.shadeMultiplyTexture === original;
    mesh.material = this.mat;
  }

  /** For the strip that holds both eyes (their bones). Undefined if no painted eyes are found on it. */
  static build(scene: THREE.Object3D, eyes: [Bone, Bone]): PaintedLid | undefined {
    let mesh: THREE.SkinnedMesh | undefined;
    const uvs: [number, number][][] = [[], []];
    let mixed = false;
    scene.traverse((o) => {
      const m = o as THREE.SkinnedMesh;
      if (!m.isSkinnedMesh || !m.geometry.attributes.skinIndex || !m.geometry.attributes.uv) return;
      const uv = m.geometry.attributes.uv;
      for (let i = 0; i < m.geometry.attributes.position.count; i++) {
        const side = eyes.indexOf(mainBone(m, i)!);
        if (side < 0) continue;
        if (mesh && mesh !== m) mixed = true;
        mesh = m;
        uvs[side].push([uv.getX(i), uv.getY(i)]);
      }
    });
    if (!mesh || mixed || Array.isArray(mesh.material) || uvs.some((u) => u.length < 4)) return undefined;
    const map = (mesh.material as MapMaterial).map;
    const img = map?.image as (CanvasImageSource & { width: number; height: number }) | undefined;
    if (!map || !img?.width) return undefined;
    const W = img.width, H = img.height;
    let data: Uint8ClampedArray;
    try {
      const cv = document.createElement("canvas");
      cv.width = W;
      cv.height = H;
      const g = cv.getContext("2d", { willReadFrequently: true })!;
      g.drawImage(img, 0, 0);
      data = g.getImageData(0, 0, W, H).data;
    } catch {
      return undefined;
    }
    // Each half's patch of the picture, in pixels (rows as stored: glTF pictures are not flipped).
    const flip = map.flipY;
    const row = (v: number) => (flip ? 1 - v : v) * H;
    const found: { x0: number; at: (r: number) => number; eye: PaintedEye }[] = [];
    for (const u of uvs) {
      const frac = (x: number) => ((x % 1) + 1) % 1;
      const x0 = Math.max(0, Math.floor(Math.min(...u.map((p) => frac(p[0]))) * W));
      const x1 = Math.min(W - 1, Math.ceil(Math.max(...u.map((p) => frac(p[0]))) * W) - 1);
      const ys = u.map((p) => row(frac(p[1])));
      const y0 = Math.max(0, Math.floor(Math.min(...ys))), y1 = Math.min(H - 1, Math.ceil(Math.max(...ys)) - 1);
      if (x1 - x0 < 6 || y1 - y0 < 6) return undefined;
      // (rows from the top of the eye as seen: upside down in a picture stored flipped)
      const at = (r: number) => (flip ? y1 - r : y0 + r);
      const grid: RGB[][] = [];
      for (let r = 0; r <= y1 - y0; r++) {
        const line: RGB[] = [];
        for (let x = x0; x <= x1; x++) {
          const k = (at(r) * W + x) * 4;
          line.push([data[k] / 255, data[k + 1] / 255, data[k + 2] / 255]);
        }
        grid.push(line);
      }
      const eye = findPaintedEye(grid);
      if (!eye) return undefined;
      found.push({ x0, at, eye });
    }
    // The copies: skin coming down over both eyes, a little more in each.
    const frames: THREE.Texture[] = [];
    for (let f = 1; f <= FRAMES; f++) {
      const k = f / FRAMES;
      const cv = document.createElement("canvas");
      cv.width = W * UP;
      cv.height = H * UP;
      const g = cv.getContext("2d")!;
      g.imageSmoothingEnabled = false;
      g.drawImage(img, 0, 0, W * UP, H * UP);
      for (const { x0, at, eye } of found) {
        const ks = eye.cols.map((c, i) => (c ? i : -1)).filter((i) => i >= 0);
        const c0 = ks[0], c1 = ks[ks.length - 1];
        // the eye's lower edge, smoothed (a parabola through the bottoms of its columns: the lid closes in a curve,
        // not along every texel of the lower lashes)
        const low = smoothBottom(eye, c0, c1);
        // the lid's edge in each column (in rows of the patch, fractional): from the eye's top towards its bottom
        const edge = (i: number) => eye.top + k * (low(i) - eye.top);
        const px = (i: number) => (x0 + i) * UP;
        // (a patch row's top edge in the picture; in a flipped picture the rows run upwards)
        const py = (r: number) => (flip ? (at(0) + 1 - r) * UP : (at(0) + r) * UP);
        const [sr, sg, sb] = eye.skin.map((x) => Math.round(x * 255));
        g.fillStyle = `rgb(${sr},${sg},${sb})`;
        g.beginPath();
        // (half a texel wider each way, from the eye's top edge: no ink is left at the rims)
        g.moveTo(px(c0 - 0.5), py(eye.top));
        g.lineTo(px(c1 + 1.5), py(eye.top));
        for (let i = c1; i >= c0; i--) g.lineTo(px(i + 1), py(edge(i)));
        g.lineTo(px(c0 - 0.5), py(edge(c0)));
        g.closePath();
        g.fill();
        // the lashes along the lid's edge, thicker once shut
        g.strokeStyle = "rgb(42,26,20)";
        g.lineCap = "round";
        g.lineJoin = "round";
        g.lineWidth = UP * (0.7 + 0.7 * k);
        g.beginPath();
        for (let i = c0; i <= c1; i++) {
          const x = px(i + 0.5), y = py(edge(i));
          if (i === c0) g.moveTo(x, y);
          else g.lineTo(x, y);
        }
        g.stroke();
      }
      const t = new THREE.CanvasTexture(cv);
      t.flipY = map.flipY;
      t.colorSpace = map.colorSpace;
      t.wrapS = map.wrapS;
      t.wrapT = map.wrapT;
      t.magFilter = map.magFilter;
      t.minFilter = map.minFilter;
      t.channel = map.channel;
      t.needsUpdate = true;
      frames.push(t);
    }
    return new PaintedLid(mesh, map, frames);
  }

  /** Closes both eyes: 0 open, 1 shut. */
  apply(close: number) {
    const f = Math.max(0, Math.min(FRAMES, Math.round(close * FRAMES)));
    // (the touch-ups can give the strip another material: it gets this one back only if it still shows her eyes)
    const cur = [this.mesh.material].flat()[0] as MapMaterial;
    if (cur !== this.mat && cur.map && this.frames.includes(cur.map)) this.mesh.material = this.mat;
    if (f === this.shown) return;
    this.shown = f;
    this.mat.map = this.frames[f];
    if (this.shared) this.mat.shadeMultiplyTexture = this.frames[f];
  }

  dispose() {
    for (const t of this.frames.slice(1)) t.dispose();
    this.mat.map = this.original;
    if (this.shared) this.mat.shadeMultiplyTexture = this.original;
  }
}
