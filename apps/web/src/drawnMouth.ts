import * as THREE from "three";
import type { VRM } from "@pixiv/three-vrm";

/**
 * A mouth drawn over the face for models that have no way to open theirs: no "aa" expression, no jaw or lip
 * bones and no slit in the face mesh (the lips are only painted on, or not there at all: Tsunade, Android 21).
 * A dark opening, almost straight along the top and round below, is laid on the skin and grows as she speaks.
 * Nothing of her own mesh moves, so the face cannot be deformed.
 *
 * Where it goes is guessed from her eyes and chin, and the user can place it by hand (Editar apariencia > Boca):
 * the place is kept in the head bone's own space, so it follows the head whatever pose she is in.
 */

/** Where the mouth goes, in the head bone's space (metres), and how wide it is. */
export interface MouthPlace {
  at: [number, number, number];
  width: number;
}

/** Points of the face down the middle, from the eyes to below the chin: height and how far forward the skin is. */
export interface ProfileSample {
  y: number;
  /** undefined: no face there (the ray went past her). */
  z?: number;
}

/**
 * Where the mouth sits on the face's middle line, given the profile from the eyes down. The chin's tip is the
 * last point before the skin falls back sharply (to the neck) or ends; the mouth is a little more than halfway
 * from the eyes to it, as in anime faces. Returns undefined if no chin is found.
 */
export function mouthHeight(eyeY: number, eyeDist: number, profile: ProfileSample[]): number | undefined {
  let chin: number | undefined;
  let prev: ProfileSample | undefined;
  for (const s of profile) {
    if (s.y > eyeY - 0.5 * eyeDist) {
      prev = s;
      continue;
    }
    if (prev?.z !== undefined && (s.z === undefined || prev.z - s.z > 0.25 * eyeDist)) {
      chin = prev.y;
      break;
    }
    prev = s;
  }
  if (chin === undefined) return undefined;
  const d = eyeY - chin;
  // (a "chin" far too close or too far from the eyes is something else: the nose's tip, the collar...)
  if (d < 0.7 * eyeDist || d > 2.6 * eyeDist) return undefined;
  return eyeY - 0.58 * d;
}

/** The opening's outline, 1 wide each way and 1 deep (scaled to the mouth when drawn). */
export function lensShape(): THREE.Shape {
  const shape = new THREE.Shape();
  shape.moveTo(-1, 0);
  shape.quadraticCurveTo(0, 0.12, 1, 0);
  shape.bezierCurveTo(0.8, -0.9, -0.8, -0.9, -1, 0);
  return shape;
}

/** Things of hers a ray can land on (not the outlines, highlights or this mouth). */
function surfaces(vrm: VRM, skip?: THREE.Object3D): THREE.Mesh[] {
  const out: THREE.Mesh[] = [];
  const visible = (o: THREE.Object3D | null): boolean => !o || (o.visible && visible(o.parent));
  vrm.scene.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || o === skip || m.userData.isLine || m.userData.isHighlight || m.userData.drawnMouth || !visible(m)) return;
    if ((m as THREE.SkinnedMesh).isSkinnedMesh) (m as THREE.SkinnedMesh).computeBoundingSphere();
    out.push(m);
  });
  return out;
}

export class DrawnMouth {
  readonly mesh: THREE.Mesh;
  /** The place it was built at (to save it, or to rebuild it elsewhere). */
  readonly place: MouthPlace;
  private drop: number;
  /** Shown a little open whatever she says (placing it by hand: the user must see where it is). */
  preview = false;

  /** `metre`: one metre in the head bone's units (converted models can be scaled on their bones). */
  private constructor(mesh: THREE.Mesh, place: MouthPlace, metre: number) {
    this.mesh = mesh;
    this.place = place;
    this.drop = Math.min(0.012 * metre, 0.3 * place.width);
  }

  /** Her head's axes in its own space: right, up and forward as they were in the rest pose (VRM faces +z). */
  static axes(head: THREE.Object3D): { right: THREE.Vector3; up: THREE.Vector3; fwd: THREE.Vector3; q: THREE.Quaternion } {
    const q = head.userData.restWorldQuat as THREE.Quaternion | undefined;
    const inv = (q ?? head.getWorldQuaternion(new THREE.Quaternion())).clone().invert();
    return {
      right: new THREE.Vector3(1, 0, 0).applyQuaternion(inv),
      up: new THREE.Vector3(0, 1, 0).applyQuaternion(inv),
      fwd: new THREE.Vector3(0, 0, 1).applyQuaternion(inv),
      q: inv,
    };
  }

  /** Call once in the rest pose: remembers how the head is turned then (the mouth is laid out along it). */
  static rememberRest(vrm: VRM) {
    const head = vrm.humanoid.getRawBoneNode("head");
    if (!head) return;
    vrm.scene.updateMatrixWorld(true);
    head.userData.restWorldQuat = head.getWorldQuaternion(new THREE.Quaternion());
  }

  /** Where the skin is in front of a point of the head's space (along her forward), in the head's space. */
  private static skinAt(vrm: VRM, head: THREE.Object3D, local: THREE.Vector3, targets: THREE.Mesh[]): THREE.Vector3 | undefined {
    const { fwd } = DrawnMouth.axes(head);
    const scale = head.getWorldScale(new THREE.Vector3()).x || 1;
    const from = head.localToWorld(local.clone().addScaledVector(fwd, 0.25 / scale));
    const dir = head.localToWorld(local.clone()).sub(from).normalize();
    const rc = new THREE.Raycaster(from, dir, 0, 0.5);
    const hit = rc.intersectObjects(targets, false)[0];
    return hit ? head.worldToLocal(hit.point.clone()) : undefined;
  }

  /** Guesses the place from her eyes and chin (rest pose). undefined if her face cannot be found. */
  static guess(vrm: VRM): MouthPlace | undefined {
    const H = vrm.humanoid;
    const head = H.getRawBoneNode("head");
    const l = H.getRawBoneNode("leftEye"), r = H.getRawBoneNode("rightEye");
    if (!head || !l || !r) return undefined;
    vrm.scene.updateMatrixWorld(true);
    const a = l.getWorldPosition(new THREE.Vector3()), b = r.getWorldPosition(new THREE.Vector3());
    const ed = a.distanceTo(b);
    if (ed < 0.01 || ed > 0.3) return undefined;
    const mid = a.clone().add(b).multiplyScalar(0.5);
    const targets = surfaces(vrm);
    // The face's profile down the middle, in world space (rest pose: VRM models stand facing +z).
    const ray = new THREE.Raycaster();
    const profile: ProfileSample[] = [];
    for (let k = 0; k <= 40; k++) {
      const y = mid.y - (k / 40) * 3 * ed;
      ray.set(new THREE.Vector3(mid.x, y, mid.z + 0.5), new THREE.Vector3(0, 0, -1));
      ray.far = 1;
      const hit = ray.intersectObjects(targets, false)[0];
      profile.push({ y, z: hit?.point.z });
    }
    // (a mouth painted on a strip of its own: the app's rig marks where it is)
    const mark = vrm.scene.getObjectByName("rig_mouth");
    const y = mark ? mark.getWorldPosition(new THREE.Vector3()).y : mouthHeight(mid.y, ed, profile) ?? mid.y - 0.85 * ed;
    if (import.meta.env?.DEV) console.info(`[avatar] drawn mouth: eyes ${ed.toFixed(3)} apart, mouth ${(mid.y - y).toFixed(3)} below them`);
    const world = new THREE.Vector3(mid.x, y, mid.z);
    const local = head.worldToLocal(world.clone());
    const skin = DrawnMouth.skinAt(vrm, head, local, targets);
    if (!skin) return undefined;
    return { at: [skin.x, skin.y, skin.z], width: 0.42 * ed / (head.getWorldScale(new THREE.Vector3()).x || 1) };
  }

  /** Lays the mouth on the skin at `place` (any pose: it is measured along her head). */
  static build(vrm: VRM, place: MouthPlace): DrawnMouth | undefined {
    const head = vrm.humanoid.getRawBoneNode("head");
    if (!head || !(place.width > 0)) return undefined;
    vrm.scene.updateMatrixWorld(true);
    const { right, up, fwd, q } = DrawnMouth.axes(head);
    const centre = new THREE.Vector3(...place.at);
    const half = place.width / 2;
    const metre = 1 / (head.getWorldScale(new THREE.Vector3()).x || 1);
    const targets = surfaces(vrm);
    // How far forward her face is along the lip line and down to the bottom of the opening, wide open: the opening
    // lies flat just in front of the most forward of it, so the lips (often pieces of their own, bulging out over
    // the skin) never cover it.
    const N = 6;
    const deepest = Math.min(0.012 * metre, 0.3 * place.width) * 0.8 * 0.7;
    const front: number[] = [];
    for (let k = -N; k <= N; k++) {
      let z = -Infinity;
      for (const f of [0, 0.33, 0.66, 1]) {
        const p = centre.clone().addScaledVector(right, (k / N) * half).addScaledVector(up, -f * deepest);
        const s = DrawnMouth.skinAt(vrm, head, p, targets);
        if (s) z = Math.max(z, s.clone().sub(centre).dot(fwd));
      }
      front.push(z);
    }
    const ok = front.filter(Number.isFinite);
    // (each column at least as far forward as its neighbours: the bulge of a lip between two samples)
    const zs = front.map((z, k) => Math.max(...[front[k - 1], z, front[k + 1]].filter((x): x is number => x !== undefined && Number.isFinite(x)), ok.length ? Math.min(...ok) : 0));
    const geo = new THREE.ShapeGeometry(lensShape(), 12);
    // (drawn in a frame lined up with her rest pose: x right, y up, z forward; scaled to the mouth when shown)
    const pa = geo.attributes.position;
    for (let i = 0; i < pa.count; i++) {
      const u = (Math.max(-1, Math.min(1, pa.getX(i))) + 1) * N;
      const k = Math.min(2 * N - 1, Math.floor(u));
      pa.setZ(i, zs[k] + (zs[k + 1] - zs[k]) * (u - k) + 0.0008 * metre);
    }
    const mesh = new THREE.Mesh(
      geo,
      new THREE.MeshBasicMaterial({ color: 0x3a1418, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -4 }),
    );
    mesh.name = "mouth (drawn)";
    mesh.userData.drawnMouth = true;
    mesh.frustumCulled = false;
    mesh.visible = false;
    mesh.position.copy(centre);
    mesh.quaternion.copy(q);
    head.add(mesh);
    return new DrawnMouth(mesh, place, metre);
  }

  /** Opens it: `open` 0..1. Only its width and height are scaled; the bend onto the skin stays as measured. */
  apply(open: number) {
    const o = this.preview ? Math.max(open, 0.6) : open;
    this.mesh.visible = o > 0.03;
    this.mesh.scale.set(this.place.width / 2, Math.max(1e-4, o * this.drop * 0.8), 1);
  }

  dispose() {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}

/** One metre in her head bone's units (1 for most models; converted ones can be scaled on their bones). */
export function headMetre(vrm: VRM): number {
  const head = vrm.humanoid.getRawBoneNode("head");
  if (!head) return 1;
  vrm.scene.updateMatrixWorld(true);
  return 1 / (head.getWorldScale(new THREE.Vector3()).x || 1);
}

/** A click on her face (world point) as a place for the mouth, keeping the width it had. */
export function placeAt(vrm: VRM, point: THREE.Vector3, width: number): MouthPlace | undefined {
  const head = vrm.humanoid.getRawBoneNode("head");
  if (!head) return undefined;
  vrm.scene.updateMatrixWorld(true);
  const p = head.worldToLocal(point.clone());
  return { at: [p.x, p.y, p.z], width };
}
