import { describe, expect, it } from "vitest";
import { autoRig, needsRig, type RigGltf } from "./autorig.js";
import { brokenRig, fixVrm, readGlb, worldMatrices, writeGlb } from "./vrmfix.js";

/** A statue made of boxes (1.6 m, facing +z, arms in an A-pose), with no skeleton, as a VRM 1.0 file. */
function statue(arms: "A" | "hanging" | "T" = "A", extra: { slim?: boolean; skinStrip?: boolean; eyes?: boolean; mouth?: boolean; tail?: boolean; sideHair?: boolean; spreadHair?: boolean; flaredHair?: boolean } = {}) {
  const H = 1.6;
  const pos: number[] = [];
  const idx: number[] = [];
  const box = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number) => {
    const b = pos.length / 3;
    for (const z of [z0, z1]) for (const y of [y0, y1]) for (const x of [x0, x1]) pos.push(x * H, y * H, z * H);
    for (const f of [[0, 1, 3, 2], [4, 6, 7, 5], [0, 4, 5, 1], [2, 3, 7, 6], [0, 2, 6, 4], [1, 5, 7, 3]]) idx.push(b + f[0], b + f[1], b + f[2], b + f[0], b + f[2], b + f[3]);
  };
  // arms as a chain of small boxes sloping down from the shoulders (A-pose)
  // ("hanging": close to the body, the upper arm out a little and the forearm hanging almost straight down)
  const arm = (side: number) => {
    for (let k = 0; k < 14; k++) {
      if (arms === "T") {
        const x = 0.05 + k * 0.029;
        box(side > 0 ? x : -x - 0.03, side > 0 ? x + 0.03 : -x, 0.77, 0.81, -0.02, 0.02);
        continue;
      }
      const x = arms === "A" ? 0.1 + k * 0.025 : 0.1 + Math.min(k, 5) * 0.02 + Math.max(0, k - 5) * 0.006;
      const y = arms === "A" ? 0.79 - k * 0.012 : 0.79 - Math.min(k, 5) * 0.02 - Math.max(0, k - 5) * 0.03;
      box(side > 0 ? x : -x - 0.026, side > 0 ? x + 0.026 : -x, y - 0.02, y + 0.02, -0.02, 0.02);
    }
  };
  box(0.01, 0.07, 0, 0.47, -0.03, 0.03); // left leg (+x)
  box(-0.07, -0.01, 0, 0.47, -0.03, 0.03);
  box(0.01, 0.07, 0, 0.02, 0.03, 0.08); // feet (forward)
  box(-0.07, -0.01, 0, 0.02, 0.03, 0.08);
  const half = extra.slim ? 0.05 : 0.09;
  box(-half, half, 0.47, 0.82, -0.05, 0.05); // torso
  box(-0.06, 0.06, 0.84, 1.0, -0.06, 0.06); // head
  // long hair behind: strands of small boxes, down to mid-back
  for (let x = -0.07; x <= 0.071; x += 0.02) for (let y = 0.6; y < 0.99; y += 0.05) box(x, x + 0.015, y, y + 0.05, -0.09, -0.065);
  arm(1);
  arm(-1);
  if (extra.eyes) {
    // eyes as separate pieces in front of a closed face, with thin strips of lashes above and below each
    for (const side of [1, -1]) {
      const bx = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number) => box(side > 0 ? x0 : -x1, side > 0 ? x1 : -x0, y0, y1, z0, z1);
      bx(0.015, 0.04, 0.91, 0.93, 0.06, 0.065); // eye
      bx(0.015, 0.04, 0.932, 0.936, 0.058, 0.062); // upper lashes
      bx(0.015, 0.04, 0.904, 0.907, 0.058, 0.062); // lower lashes
    }
  }
  // a strip of quads (cols x 1) from y0 to y1 at depth z, its own vertices
  const strip = (x0: number, x1: number, y0: number, y1: number, z: number, cols = 6) => {
    const b = pos.length / 3;
    for (const y of [y0, y1]) for (let c = 0; c <= cols; c++) pos.push((x0 + ((x1 - x0) * c) / cols) * H, y * H, z * H);
    for (let c = 0; c < cols; c++) idx.push(b + c, b + c + 1, b + cols + 2 + c, b + c, b + cols + 2 + c, b + cols + 1 + c);
  };
  if (extra.mouth) {
    // closed lips: upper and lower lip, and the thin line between them (its own piece of mesh, as in Columbina's)
    strip(-0.02, 0.02, 0.8805, 0.89, 0.061);
    strip(-0.02, 0.02, 0.88, 0.8805, 0.061);
    strip(-0.02, 0.02, 0.87, 0.88, 0.061);
  }
  if (extra.sideHair) {
    // long hair hanging beside the body, from the head down to the hips, as far out as the elbows
    for (const side of [1, -1]) for (let x = 0.17; x < 0.215; x += 0.01) for (let y = 0.46; y < 0.83; y += 0.01) box(side > 0 ? x : -x - 0.008, side > 0 ? x + 0.008 : -x, y, y + 0.01, -0.03, -0.01);
  }
  if (extra.flaredHair) {
    // long hair hanging beside the body below the arms, out to the elbows (Lusamine's), and a cuff hanging below
    // each wrist: what the arms' line was drawn through, the outer half, then tilts down at the wrist
    for (const side of [1, -1]) {
      const bx = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number) => box(side > 0 ? x0 : -x1, side > 0 ? x1 : -x0, y0, y1, z0, z1);
      for (let x = 0.17; x < 0.255; x += 0.005) for (let y = 0.46; y < 0.7; y += 0.005) bx(x, x + 0.004, y, y + 0.01, -0.03, -0.01);
      for (let y = 0.57; y < 0.63; y += 0.01) bx(0.40, 0.46, y, y + 0.01, -0.03, 0.03);
    }
  }
  if (extra.spreadHair) {
    // long hair spread out far behind her, from the back of the head down past the hips
    for (let x = -0.08; x <= 0.081; x += 0.02) for (let y = 0.5; y < 0.98; y += 0.03) box(x, x + 0.015, y, y + 0.03, -0.42, -0.38);
    // (a real mesh has vertices at every height, not only at the corners of a box: thin slices of the torso and head)
    for (let y = 0.48; y < 0.99; y += 0.01) {
      if (y > 0.82 && y < 0.84) continue;
      const [w, d] = y < 0.82 ? [0.09, 0.05] : [0.06, 0.06];
      for (let x = -w; x < w - 0.001; x += 0.03) box(x, Math.min(w, x + 0.03), y, y + 0.002, -d, d);
    }
  }
  if (extra.tail) {
    // a long thin tail sticking straight out behind the hips
    for (let k = 0; k < 20; k++) box(-0.01, 0.01, 0.55, 0.57, -0.05 - (k + 1) * 0.04, -0.05 - k * 0.04);
    for (let k = 0; k < 20; k++) strip(-0.01, 0.01, 0.555, 0.565, -0.05 - k * 0.04 - 0.02, 2);
  }
  if (extra.skinStrip) {
    // the skin as one piece: a ribbon from one hand up the arm, over the head and down the other arm
    const path: [number, number][] = [];
    for (let k = 52; k >= 0; k--) path.push([0.113 + k * 0.00625, 0.79 - k * 0.003]);
    path.push([0.06, 0.86], [0.03, 0.99], [-0.03, 0.99], [-0.06, 0.86]);
    for (let k = 0; k <= 52; k++) path.push([-0.113 - k * 0.00625, 0.79 - k * 0.003]);
    const b = pos.length / 3;
    for (const [x, y] of path) for (const z of [-0.01, 0.01]) pos.push(x * H, y * H, z * H);
    for (let k = 0; k + 1 < path.length; k++) idx.push(b + 2 * k, b + 2 * k + 1, b + 2 * k + 3, b + 2 * k, b + 2 * k + 3, b + 2 * k + 2);
  }
  const posBuf = Buffer.alloc(pos.length * 4);
  pos.forEach((v, i) => posBuf.writeFloatLE(v, i * 4));
  const idxBuf = Buffer.alloc(idx.length * 4);
  idx.forEach((v, i) => idxBuf.writeUInt32LE(v, i * 4));
  const data = Buffer.concat([posBuf, idxBuf]);
  const json = {
    asset: { version: "2.0" },
    scenes: [{ nodes: [0] }],
    nodes: [{ name: "root", children: [1] }, { name: "statue", mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    buffers: [{ byteLength: data.length }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: posBuf.length },
      { buffer: 0, byteOffset: posBuf.length, byteLength: idxBuf.length },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: pos.length / 3, type: "VEC3", min: [-0.6, 0, -0.2], max: [0.6, 1.6, 0.2] },
      { bufferView: 1, componentType: 5125, count: idx.length, type: "SCALAR" },
    ],
    extensions: { VRMC_vrm: { specVersion: "1.0", humanoid: { humanBones: {} } } },
  };
  const header = Buffer.alloc(8);
  header.writeUInt32LE(data.length, 0);
  header.write("BIN\0", 4, "latin1");
  return { glb: writeGlb(json, Buffer.concat([header, data])), json, pos, H };
}

describe("rigging a model that has no skeleton", () => {
  it("is detected, rigged and given the humanoid bones when the file is repaired", () => {
    const { glb, json } = statue();
    expect(needsRig(json as unknown as RigGltf)).toBe(true);
    const r = fixVrm(glb)!;
    expect(r.rigged).toBe(true);
    const back = readGlb(r.fixed).json;
    const bones = back.extensions!.VRMC_vrm!.humanoid!.humanBones!;
    for (const b of ["hips", "spine", "head", "leftUpperArm", "leftLowerArm", "leftHand", "rightHand", "leftUpperLeg", "leftLowerLeg", "leftFoot", "rightFoot"]) expect(bones[b]).toBeDefined();
    expect(fixVrm(r.fixed)).toBeUndefined(); // nothing left to do
    // long hair gets chains of bones (for the app's hair physics), which are not humanoid bones
    const names = (back.nodes as { name?: string }[]).map((n) => n.name ?? "");
    expect(names.filter((n) => /^rig_hair_\d+_0$/.test(n)).length).toBeGreaterThan(0);
    expect(Object.keys(bones).some((b) => b.startsWith("rig_") || b.startsWith("hair"))).toBe(false);
  });

  it("places the joints where the body is and skins each part to its bones", () => {
    const { json, glb, pos, H } = statue();
    const { bin } = readGlb(glb);
    const r = autoRig(JSON.parse(JSON.stringify(json)) as RigGltf, bin!);
    const J = r.joints;
    expect(J.hips[1] / H).toBeGreaterThan(0.45);
    expect(J.hips[1] / H).toBeLessThan(0.58);
    expect(J.leftUpperArm[0]).toBeGreaterThan(0); // her left is +x (she faces +z)
    expect(J.leftHand[0] / H).toBeGreaterThan(0.35);
    expect(J.leftFoot[1] / H).toBeLessThan(0.08);
    expect(J.head[1]).toBeGreaterThan(J.neck[1]);
    // weights: read back JOINTS_0 / WEIGHTS_0 and check a few vertices
    const prim = r.json.meshes![0].primitives[0];
    const read = (acc: number, size: number, n: number, float: boolean) => {
      const a = r.json.accessors![acc];
      const bv = r.json.bufferViews![a.bufferView!];
      return (i: number, k: number) => (float ? r.bin.readFloatLE(8 + bv.byteOffset! + (i * n + k) * size) : r.bin.readUInt16LE(8 + bv.byteOffset! + (i * n + k) * size));
    };
    const jt = read(prim.attributes.JOINTS_0, 2, 4, false);
    const wt = read(prim.attributes.WEIGHTS_0, 4, 4, true);
    const joints = r.json.skins![0].joints;
    const main = (i: number) => {
      let best = 0;
      for (let k = 1; k < 4; k++) if (wt(i, k) > wt(i, best)) best = k;
      const node = joints[jt(i, best)];
      return Object.entries(r.humanBones).find(([, n]) => n === node)![0];
    };
    const near = (x: number, y: number, z: number) => {
      let best = 0;
      for (let i = 1; i < pos.length / 3; i++) if (Math.hypot(pos[i * 3] - x, pos[i * 3 + 1] - y, pos[i * 3 + 2] - z) < Math.hypot(pos[best * 3] - x, pos[best * 3 + 1] - y, pos[best * 3 + 2] - z)) best = i;
      return best;
    };
    expect(main(near(0.47 * H, 0.63 * H, 0))).toBe("leftHand");
    expect(main(near(-0.47 * H, 0.63 * H, 0))).toBe("rightHand");
    expect(main(near(0.07 * H, 0.0, 0.08 * H))).toBe("leftFoot");
    expect(main(near(0.0, 1.0 * H, 0.06 * H))).toBe("head");
    expect(main(near(0.08 * H, 0.99 * H, -0.09 * H))).toBe("head"); // hair follows the head
    expect(["chest", "upperChest", "neck", "leftShoulder"]).toContain(main(near(0.09 * H, 0.82 * H, 0.05 * H))); // torso (a box corner at the shoulders)
    // weights add up to 1
    for (let i = 0; i < pos.length / 3; i += 37) expect(wt(i, 0) + wt(i, 1) + wt(i, 2) + wt(i, 3)).toBeCloseTo(1, 5);
  });
  it("takes off a skeleton that does not fit the body and rigs the model again", () => {
    const { glb, H } = statue();
    const good = fixVrm(glb)!.fixed;
    const { json, bin } = readGlb(good);
    const hb = json.extensions!.VRMC_vrm!.humanoid!.humanBones!;
    expect(brokenRig(json, bin!)).toBe(false);
    const headY = worldMatrices(json)[hb.head.node][13];
    // as an online auto-rigger can leave it: the head joint down at the chest, an elbow far behind the shoulder
    const nodes = json.nodes as { translation?: number[] }[];
    nodes[hb.head.node].translation![1] -= 0.3 * H;
    nodes[hb.leftLowerArm.node].translation![2] -= 0.3 * H;
    expect(brokenRig(json, bin!)).toBe(false); // (the app's own skeleton is never rigged again)
    asOtherTool(json);
    const broken = writeGlb(json, bin!);
    expect(brokenRig(readGlb(broken).json, readGlb(broken).bin!)).toBe(true);
    const r = fixVrm(broken)!;
    expect(r.rigged).toBe(true);
    const back = readGlb(r.fixed).json;
    const hb2 = back.extensions!.VRMC_vrm!.humanoid!.humanBones!;
    const W = worldMatrices(back);
    expect(Math.abs(W[hb2.head.node][13] - headY)).toBeLessThan(0.02 * H); // the head joint is back where the head is
    expect(back.skins!.length).toBe(1); // only the new skeleton
    expect(fixVrm(r.fixed)).toBeUndefined();
  });
  it("also when both upper arms have no length and the shoulders are above the neck joint", () => {
    const { glb, H } = statue();
    const { json, bin } = readGlb(fixVrm(glb)!.fixed);
    const hb = json.extensions!.VRMC_vrm!.humanoid!.humanBones!;
    const nodes = json.nodes as { translation?: number[] }[];
    // as the "rigged" Chisa file came: each elbow joint on its shoulder joint, the neck joint down in the chest
    for (const s of ["left", "right"]) nodes[hb[`${s}LowerArm`].node].translation = [0, 0, 0];
    nodes[hb.neck.node].translation![1] -= 0.12 * H;
    asOtherTool(json);
    expect(brokenRig(json, bin!)).toBe(true);
    // (a correct skeleton with a short upper arm, or the neck alone low, is left alone)
    const ok = readGlb(fixVrm(glb)!.fixed);
    const okNodes = ok.json.nodes as { translation?: number[] }[];
    okNodes[ok.json.extensions!.VRMC_vrm!.humanoid!.humanBones!.neck.node].translation![1] -= 0.12 * H;
    asOtherTool(ok.json);
    expect(brokenRig(ok.json, ok.bin!)).toBe(false);
  });
});

/** A skeleton as another tool names it (the app never re-rigs its own: those joints are named rig_*). */
function asOtherTool(json: { nodes?: { name?: string }[] }) {
  for (const n of json.nodes ?? []) if (n.name?.startsWith("rig_")) n.name = `J_${n.name.slice(4)}`;
}

describe("a skeleton dropped beside the body", () => {
  it("is found when one leg has none of the mesh skinned to it", () => {
    const good = fixVrm(statue().glb)!.fixed;
    const { json, bin } = readGlb(good);
    expect(brokenRig(json, bin!)).toBe(false);
    // as the "rigged" Ririsa and Android 21 files come: the right leg's bones catch nothing (here: given to the hips)
    const hb = json.extensions!.VRMC_vrm!.humanoid!.humanBones!;
    const skin = json.skins![0];
    const k = (b: string) => skin.joints.indexOf(hb[b].node);
    const right = new Set(["rightUpperLeg", "rightLowerLeg", "rightFoot", "rightToes"].filter((b) => hb[b]).map(k));
    const acc = json.accessors![(json.meshes![0].primitives[0].attributes as Record<string, number>).JOINTS_0];
    const off = 8 + json.bufferViews![acc.bufferView!].byteOffset!;
    for (let i = 0; i < acc.count * 4; i++) if (right.has(bin!.readUInt16LE(off + i * 2))) bin!.writeUInt16LE(k("hips"), off + i * 2);
    asOtherTool(json);
    expect(brokenRig(json, bin!)).toBe(true);
    expect(fixVrm(writeGlb(json, bin!))!.rigged).toBe(true);
  });
});

describe("arms hanging close to the body (a low A-pose)", () => {
  it("start at the shoulders, not where the forearm's line would put them", () => {
    const { glb, H } = statue("hanging");
    const json = readGlb(fixVrm(glb)!.fixed).json;
    const hb = json.extensions!.VRMC_vrm!.humanoid!.humanBones!;
    const W = worldMatrices(json);
    const at = (b: string) => [W[hb[b].node][12] / H, W[hb[b].node][13] / H];
    for (const [s, side] of [["left", 1], ["right", -1]] as const) {
      const [x, y] = at(`${s}UpperArm`);
      expect(Math.abs(y - 0.8)).toBeLessThan(0.03); // the top of the shoulders, not above the head
      expect(x * side).toBeGreaterThan(0.05);
      const [hx, hy] = at(`${s}Hand`);
      expect(hy).toBeLessThan(0.6); // the wrist is down by the hips
      expect(hx * side).toBeGreaterThan(0.2);
    }
    expect(at("head")[1]).toBeGreaterThan(0.8);
    expect(at("head")[1]).toBeLessThan(0.95);
  });
});

describe("models made of separate pieces", () => {
  const mainBone = (glb: Buffer, x: number, y: number, z: number) => {
    const { json, bin } = readGlb(glb);
    const r = autoRig(JSON.parse(JSON.stringify(json)) as RigGltf, bin!);
    const P = (json.accessors as { count: number }[])[0].count;
    const posOf = (i: number) => [0, 1, 2].map((k) => bin!.readFloatLE(8 + (i * 3 + k) * 4));
    const prim = r.json.meshes![0].primitives[0];
    const acc = (n: number) => {
      const a = r.json.accessors![n];
      return r.json.bufferViews![a.bufferView!].byteOffset!;
    };
    const jo = acc(prim.attributes.JOINTS_0), wo = acc(prim.attributes.WEIGHTS_0);
    let best = 0;
    for (let i = 1; i < P; i++) if (Math.hypot(...posOf(i).map((v, k) => v - [x, y, z][k])) < Math.hypot(...posOf(best).map((v, k) => v - [x, y, z][k]))) best = i;
    let k0 = 0;
    for (let k = 1; k < 4; k++) if (r.bin.readFloatLE(8 + wo + (best * 4 + k) * 4) > r.bin.readFloatLE(8 + wo + (best * 4 + k0) * 4)) k0 = k;
    const node = r.json.skins![0].joints[r.bin.readUInt16LE(8 + jo + (best * 4 + k0) * 2)];
    return { name: (r.json.nodes![node] as { name?: string }).name ?? "", r };
  };
  it("the skin as one piece from the hands to the top of the head is skinned as a body, not as hanging hair", () => {
    const { glb, H } = statue("A", { skinStrip: true });
    const hand = mainBone(glb, 0.438 * H, 0.634 * H, 0.01 * H).name;
    expect(hand).not.toMatch(/hair/);
    expect(["rig_leftHand", "rig_leftLowerArm"]).toContain(hand);
    expect(mainBone(glb, 0.03 * H, 0.99 * H, 0.01 * H).name).toBe("rig_head");
  });
  it("eyes in front of a closed face get eyelid bones from the strips of lashes above and below them", () => {
    const { glb, H } = statue("A", { eyes: true });
    const up = mainBone(glb, 0.03 * H, 0.936 * H, 0.062 * H);
    const names = (up.r.json.nodes as { name?: string }[]).map((n) => n.name);
    for (const n of ["rig_leftUpperLid", "rig_leftLowerLid", "rig_rightUpperLid", "rig_rightLowerLid"]) expect(names).toContain(n);
    expect(up.name).toBe("rig_leftUpperLid");
    expect(mainBone(glb, -0.03 * H, 0.904 * H, 0.062 * H).name).toBe("rig_rightLowerLid");
    expect(mainBone(glb, 0.03 * H, 0.92 * H, 0.065 * H).name).toBe("rig_leftEye");
  });
  it("lips with a line between them get a jaw: the lower lip goes with it, the upper lip stays with the head", () => {
    const { glb, H } = statue("A", { eyes: true, mouth: true });
    const lower = mainBone(glb, 0, 0.871 * H, 0.061 * H);
    expect((lower.r.json.nodes as { name?: string }[]).map((n) => n.name)).toContain("rig_jaw");
    expect(lower.name).toBe("rig_jaw");
    expect(mainBone(glb, 0, 0.89 * H, 0.061 * H).name).toBe("rig_head");
  });
  it("a long tail behind her gets a chain of bones and does not pull the spine back", () => {
    const { glb, H } = statue("A", { tail: true });
    const tip = mainBone(glb, 0, 0.56 * H, -0.85 * H);
    expect(tip.name).toBe("rig_tail_5");
    expect(Math.abs(tip.r.joints.spine[2]) / H).toBeLessThan(0.05);
    expect(tip.r.joints.tail_0[2]).toBeLessThan(0);
    expect(mainBone(glb, 0.04 * H, 0.2 * H, 0).name).not.toMatch(/tail/);
  });
});

describe("a slim body with its arms held level", () => {
  const shoulder = (slim: boolean) => {
    const { glb, H } = statue("T", { slim });
    const json = readGlb(fixVrm(glb)!.fixed).json;
    const W = worldMatrices(json);
    const hb = json.extensions!.VRMC_vrm!.humanoid!.humanBones!;
    return (W[hb.leftUpperArm.node][12] - W[hb.rightUpperArm.node][12]) / 2 / H; // half the width between them
  };
  it("has the shoulders where its torso ends, not out along the arm", () => {
    expect(shoulder(true)).toBeCloseTo(0.065, 2);
    expect(shoulder(false)).toBeCloseTo(0.1, 2); // (the usual width: where they always were)
  });
});

describe("long hair", () => {
  const joints = (glb: Buffer) => {
    const json = readGlb(fixVrm(glb)!.fixed).json;
    const hb = json.extensions!.VRMC_vrm!.humanoid!.humanBones!;
    const W = worldMatrices(json);
    return (b: string) => [W[hb[b].node][12], W[hb[b].node][13], W[hb[b].node][14]];
  };
  it("hanging beside the body is not taken for the arms: she is rigged standing up", () => {
    const { glb, H } = statue("A", { sideHair: true });
    const at = joints(glb);
    expect(at("head")[1]).toBeGreaterThan(at("hips")[1]);
    expect(at("spine")[1]).toBeGreaterThan(at("hips")[1]);
    for (const [s, side] of [["left", 1], ["right", -1]] as const) {
      expect(Math.abs(at(`${s}UpperArm`)[1] / H - 0.79)).toBeLessThan(0.05);
      expect(at(`${s}Hand`)[1]).toBeLessThan(at(`${s}UpperArm`)[1]); // (an A-pose: the hand below the shoulder)
      expect((at(`${s}Hand`)[0] * side) / H).toBeGreaterThan(0.35);
    }
  });
  it("flaring out beside the body below the arms does not pull the arms' line down to it", () => {
    const { glb, H } = statue("A", { flaredHair: true });
    const at = joints(glb);
    for (const [s, side] of [["left", 1], ["right", -1]] as const)
      for (const b of ["UpperArm", "LowerArm", "Hand"]) {
        const p = at(`${s}${b}`);
        // (on the arm: the chain of boxes goes down 0.012 for each 0.025 out)
        expect(Math.abs(p[1] / H - (0.79 - ((p[0] * side) / H - 0.113) * 0.48))).toBeLessThan(0.02);
        expect(Math.abs(p[2] / H)).toBeLessThan(0.03);
      }
  });
  it("spread out far behind her does not pull the spine and head back out of the body", () => {
    const { glb, H } = statue("A", { spreadHair: true });
    const at = joints(glb);
    for (const b of ["spine", "chest", "neck", "head"]) expect(Math.abs(at(b)[2]) / H).toBeLessThan(0.05);
  });
});
