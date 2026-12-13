import { describe, expect, it } from "vitest";
import { mouthHeight, paintedEyes, type FaceSample, type ProfileSample } from "./drawnMouth";

/** A face seen from the side: skin at z 0.1 from the eyes down to the chin, then the neck well behind it. */
const profile = (eyeY: number, chinY: number, step = 0.002): ProfileSample[] => {
  const out: ProfileSample[] = [];
  for (let y = eyeY; y > chinY - 0.05; y -= step) out.push({ y, z: y >= chinY ? 0.1 - (eyeY - y) * 0.2 : 0.04 });
  return out;
};

/** A face seen from the front on a 2.5 mm grid: dark where `dark(x, y)` says. */
const face = (dark: (x: number, y: number) => boolean): FaceSample[] => {
  const out: FaceSample[] = [];
  for (let y = 1.4; y <= 1.6; y += 0.0025) for (let x = -0.07; x <= 0.07; x += 0.0025) out.push({ x, y, dark: dark(x, y) });
  return out;
};
const eye = (x: number, y: number, cx: number, cy: number) => Math.hypot((x - cx) / 0.012, (y - cy) / 0.008) < 1;

describe("painted eyes", () => {
  it("are the two dark patches either side of the middle", () => {
    const e = paintedEyes(face((x, y) => eye(x, y, -0.045, 1.51) || eye(x, y, 0.045, 1.51)), 0, 0.0025)!;
    expect(e.dist).toBeCloseTo(0.09, 2);
    expect(e.y).toBeCloseTo(1.51, 2);
    expect(Math.abs(e.x)).toBeLessThan(0.003);
  });
  it("not thin brows above them", () => {
    const brow = (x: number, y: number) => Math.abs(y - 1.535) < 0.0013 && Math.abs(x) > 0.03 && Math.abs(x) < 0.06;
    const e = paintedEyes(face((x, y) => eye(x, y, -0.045, 1.51) || eye(x, y, 0.045, 1.51) || brow(x, y)), 0, 0.0025)!;
    expect(e.y).toBeCloseTo(1.51, 2);
  });
  it("not a fringe of dark hair right across, nor a mark on one cheek", () => {
    expect(paintedEyes(face((_, y) => y > 1.5 && y < 1.52), 0, 0.0025)).toBeUndefined();
    expect(paintedEyes(face((x, y) => eye(x, y, -0.045, 1.47)), 0, 0.0025)).toBeUndefined();
  });
});

describe("drawn mouth placement", () => {
  it("goes a little more than halfway from the eyes to the chin", () => {
    const y = mouthHeight(1.5, 0.06, profile(1.5, 1.42))!;
    expect(y).toBeGreaterThan(1.45);
    expect(y).toBeLessThan(1.46);
  });
  it("also when the face simply ends below the chin (no neck in front)", () => {
    const p = profile(1.5, 1.42).map((s) => (s.y < 1.42 ? { y: s.y } : s));
    expect(mouthHeight(1.5, 0.06, p)).toBeCloseTo(1.5 - 0.58 * (1.5 - p.filter((s) => s.z !== undefined).at(-1)!.y), 6);
  });
  it("gives up when what it finds cannot be a chin", () => {
    expect(mouthHeight(1.5, 0.06, profile(1.5, 1.49))).toBeUndefined(); // the nose's tip, right under the eyes
    expect(mouthHeight(1.5, 0.06, [{ y: 1.5, z: 0.1 }, { y: 1.3, z: 0.1 }])).toBeUndefined(); // no drop at all
  });
});

import * as THREE from "three";
import type { VRM } from "@pixiv/three-vrm";
import { DrawnMouth } from "./drawnMouth";

/** A head (a sphere, 9 cm across, its front at z 0.09) with eyes, on a thin neck, under a head bone at y 1.5. */
function fakeVrm(turn = 0) {
  const scene = new THREE.Group();
  const neck = new THREE.Object3D();
  neck.position.set(0, 1.4, 0);
  neck.rotation.y = turn; // (a converted model's head bone can come turned)
  scene.add(neck);
  const head = new THREE.Object3D();
  head.position.set(0, 0.1, 0);
  neck.add(head);
  const face = new THREE.Mesh(new THREE.SphereGeometry(0.09, 64, 64));
  face.position.set(0, 1.5, 0);
  const neckMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.2));
  neckMesh.position.set(0, 1.38, 0);
  scene.add(face, neckMesh);
  const eye = (x: number) => {
    const e = new THREE.Object3D();
    head.add(e);
    scene.updateMatrixWorld(true);
    e.position.copy(head.worldToLocal(new THREE.Vector3(x, 1.53, 0.07)));
    return e;
  };
  const bones: Record<string, THREE.Object3D> = { head, leftEye: eye(0.03), rightEye: eye(-0.03) };
  scene.updateMatrixWorld(true);
  return { vrm: { scene, humanoid: { getRawBoneNode: (n: string) => bones[n] ?? null } } as unknown as VRM, head };
}

describe("drawn mouth on a face", () => {
  it("is guessed between the eyes and the chin, on the skin", () => {
    const { vrm, head } = fakeVrm();
    const place = DrawnMouth.guess(vrm)!;
    const w = head.localToWorld(new THREE.Vector3(...place.at));
    expect(w.x).toBeCloseTo(0, 3);
    expect(w.y).toBeLessThan(1.5);
    expect(w.y).toBeGreaterThan(1.43);
    expect(Math.hypot(w.x, w.y - 1.5, w.z)).toBeCloseTo(0.09, 2); // on the sphere's surface
    expect(w.z).toBeGreaterThan(0);
    expect(place.width).toBeCloseTo(0.42 * 0.06, 4);
  });
  it("lies on the skin, faces forward and opens downwards, also on a head bone that is turned", () => {
    for (const turn of [0, Math.PI / 2]) {
      const { vrm, head } = fakeVrm(turn);
      DrawnMouth.rememberRest(vrm);
      const m = DrawnMouth.build(vrm, DrawnMouth.guess(vrm)!)!;
      m.apply(1);
      expect(m.mesh.visible).toBe(true);
      vrm.scene.updateMatrixWorld(true);
      const pa = m.mesh.geometry.attributes.position;
      const ys: number[] = [];
      for (let i = 0; i < pa.count; i++) {
        const p = m.mesh.localToWorld(new THREE.Vector3().fromBufferAttribute(pa, i));
        const r = Math.hypot(p.x, p.y - 1.5, p.z);
        expect(r).toBeGreaterThan(0.09); // in front of the skin...
        expect(r).toBeLessThan(0.0925); // ...and close to it
        ys.push(p.y);
      }
      const at = head.localToWorld(new THREE.Vector3(...m.place.at));
      expect(Math.max(...ys)).toBeLessThan(at.y + 0.002);
      expect(Math.min(...ys)).toBeLessThan(at.y - 0.003); // the opening hangs below the lip line
      m.apply(0);
      expect(m.mesh.visible).toBe(false);
    }
  });
});
