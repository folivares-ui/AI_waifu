import { useEffect, useRef } from "react";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { VRM, VRMLoaderPlugin, VRMUtils } from "@pixiv/three-vrm";
import type { Emotion, LookStyle, MotionStyle, TouchRegion } from "@waifu/core";
import { addSpringChains, tailFlick, faceFraming, fullFraming, hideHelperMeshes, meshLyingDown, partColors, setAnimeShading, setOutlines, setPartColors, setToonBrightness, standUpright, toonify } from "./avatarFixups";
import { collectParts } from "./modelParts";
import { DrawnMouth, headMetre, placeAt, type MouthPlace } from "./drawnMouth";
import { PaintedLid } from "./paintedLid";
import { applyAppearance, brushAt, colourAt, indexMeshes, pickAt, pieceOf, showSelection, triangleCentres, type AppearanceEdit, type Finish, type Selection } from "./appearance";
import { BODY_BONES, FINGER_NAMES, FINGER_SEGMENT_BEND, bodyPose, fingerCurl } from "./bodyMotion";
import { solveArmPoses, type ArmSolutions } from "./armIK";
import { TorsoGuard } from "./torsoGuard";
import { measureArmLift } from "./restPose";
import { LidSheet } from "./lidSheet";
import { BoneFaceRig, CHANNEL_NAMES, RIG_POSES, type Channel } from "./boneFace";
import { REACTIONS, StrokeTracker, TouchMap, envelope } from "./petting";

export interface AvatarProps {
  emotion: Emotion;
  speaking: boolean;
  listening: boolean;
  /** Live loudness 0..1 of her voice, for lip-sync. If absent while speaking, a flap is simulated. */
  getLevel?: () => number;
  /** She was stroked on this body region with the cursor (fires once per stroke, at most every ~2.5 s per region). */
  onTouch?: (region: TouchRegion) => void;
  /** Model parts to hide (e.g. a weapon in her hand), by part name (see modelParts.ts). */
  hiddenParts?: string[];
  /** Called once the model is loaded, with the names of its parts. */
  onParts?: (parts: string[]) => void;
  /** Colours chosen for parts (part name -> "#rrggbb"); the others keep their own. */
  partColors?: Record<string, string>;
  /** Called once the model is loaded, with each part's own colour. */
  onPartColors?: (colors: Record<string, string>) => void;
  /** How lively this character's body is (soul "motion"). */
  motion?: MotionStyle;
  /** How her model is drawn (soul "look"). */
  look?: LookStyle;
  /** Thin drawn outlines around her (cel-shading style). On unless turned off. */
  outline?: boolean;
  /** "Sombreado anime": hard two-tone light and a soft rim light on every material. Off unless turned on. */
  animeShading?: boolean;
  /** Colours and finishes the user painted on pieces of the model (Editar apariencia). */
  appearance?: AppearanceEdit[];
  /** Called once the model is loaded, with its signature (which version of the model touch-ups belong to). */
  onModelSig?: (sig: string) => void;
  /** Editing her appearance: clicks pick pieces, brush or take a colour instead of petting her. */
  edit?: EditTool | null;
  selection?: Selection;
  onSelection?: (sel: Selection) => void;
  /** The eyedropper took this colour (and finish, on a repainted piece). */
  onPick?: (c: { color: string; finish?: Finish }) => void;
  /** Where the drawn mouth goes (models with no mouth of their own), placed by hand; "off": none. Guessed if absent. */
  mouth?: MouthPlace | "off";
  /** The user clicked her face with the Boca tool: the mouth goes there. */
  onMouthPlaced?: (p: MouthPlace) => void;
  /** Called once the model is loaded (and when the mouth moves): whether she needs a drawn mouth (no mouth of her
   * own), and where it is or would go (undefined if her face could not be found), and one metre in her head's
   * units (the place is kept in them; converted models can be scaled on their bones). */
  onDrawnMouth?: (needs: boolean, place?: MouthPlace, metre?: number) => void;
}

export interface EditTool {
  tool: "piece" | "brush" | "pick" | "mouth";
  /** Brush radius, in metres. */
  brush: number;
  /** Take away from the selection instead of adding. */
  erase: boolean;
}

/** Floating hearts / sweat drops next to the cursor (rendered by AvatarStage). */
export interface TouchFx {
  x: number;
  y: number;
  glyph: string;
  color: string;
}

/** Expression weights (VRM preset names) and gaze/head offsets per emotion. */
const POSES: Record<Emotion, { expr: Record<string, number>; look: [number, number]; tilt: number; yaw?: number; chinUp?: number }> = {
  neutral: { expr: {}, look: [0, 0], tilt: 0 },
  happy: { expr: { happy: 0.9 }, look: [0, 0.03], tilt: 0.04 },
  sad: { expr: { sad: 1 }, look: [0, -0.15], tilt: -0.03 },
  // Tsundere "hmph": head turned away with the chin up, eyes still glaring at you from the side.
  angry: { expr: { angry: 1 }, look: [0, 0], tilt: 0.06, yaw: 0.38, chinUp: 0.1 },
  surprised: { expr: { surprised: 1 }, look: [0, 0.05], tilt: 0 },
  thinking: { expr: { relaxed: 0.4 }, look: [0.25, 0.25], tilt: 0.09 },
  shy: { expr: { relaxed: 0.7 }, look: [-0.15, -0.2], tilt: 0.1 },
};
const EXPR_NAMES = ["happy", "sad", "angry", "surprised", "relaxed", "aa", "oh", "ih", "blink"];

/** `?capture=face` renders a transparent face close-up (used by scripts/make-icons.mjs to build app icons). */
const CAPTURE_FACE = new URLSearchParams(location.search).get("capture") === "face";
if (CAPTURE_FACE) document.body.classList.add("capture");

export function VrmAvatar({ data, ...props }: AvatarProps & { data: ArrayBuffer }) {
  const host = useRef<HTMLDivElement>(null);
  const live = useRef(props);
  live.current = props;
  const parts = useRef<Map<string, THREE.Object3D[]>>(new Map());
  const applyHidden = () => {
    const hide = new Set(live.current.hiddenParts ?? []);
    for (const [name, objs] of parts.current) for (const o of objs) o.visible = !hide.has(name);
  };
  // Hide/show parts whenever the choice changes.
  useEffect(applyHidden, [props.hiddenParts]);
  // Per-character brightness (converted models), also when it arrives after the model.
  const model = useRef<VRM | undefined>(undefined);
  const applyLook = () => {
    if (!model.current) return;
    setPartColors(parts.current, live.current.partColors ?? {});
    setToonBrightness(model.current, live.current.look?.brightness ?? 1);
  };
  useEffect(applyLook, [props.look?.brightness, props.partColors]);
  useEffect(() => {
    if (model.current) setOutlines(model.current, live.current.outline !== false);
  }, [props.outline]);
  useEffect(() => {
    if (model.current) setAnimeShading(model.current, !!live.current.animeShading);
  }, [props.animeShading]);
  // Touch-ups (Editar apariencia) and the pieces picked to touch up.
  useEffect(() => {
    if (!model.current) return;
    applyAppearance(model.current, live.current.appearance ?? []);
    setAnimeShading(model.current, !!live.current.animeShading);
    setToonBrightness(model.current, live.current.look?.brightness ?? 1);
  }, [props.appearance]);
  // The drawn mouth moved or turned off (Editar apariencia > Boca), also when the saved place arrives late.
  const mouthUpdate = useRef<() => void>(undefined);
  useEffect(() => mouthUpdate.current?.(), [JSON.stringify(props.mouth ?? null)]);
  useEffect(() => {
    if (model.current) showSelection(model.current, live.current.selection ?? new Map());
  }, [props.selection]);

  useEffect(() => {
    const el = host.current!;
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    el.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(24, 1, 0.1, 20);
    const key = new THREE.DirectionalLight(0xffffff, Math.PI);
    key.position.set(0.6, 1, 1.2);
    scene.add(key, new THREE.AmbientLight(0xffffff, 0.6));
    const gaze = new THREE.Object3D(); // what her eyes follow
    scene.add(gaze);

    let vrm: VRM | undefined;
    let raf = 0;
    let disposed = false;
    const timer = new THREE.Timer();
    const cur: Record<string, number> = Object.fromEntries(EXPR_NAMES.map((n) => [n, 0]));
    let nextBlink = 1.5;
    let blinkT = -1;
    // Models without expressions but with facial bones are animated through this rig instead.
    let rig: BoneFaceRig | undefined;
    let armPoses: ArmSolutions = {};
    let torso: TorsoGuard | undefined;
    let armLift = { left: 0, right: 0 };
    let autoRigged = false; // skeleton made by the app (see the shoulder sharing in the loop)
    // Eyelid bones the app adds to models whose eyes and lashes are separate pieces (no face rig).
    type Lid = [THREE.Object3D, THREE.Vector3, THREE.Vector3]; // bone, rest position, her 'up' in the parent's space (per metre)
    let lids: { eyes: Lid[]; upper: Lid[]; lower: Lid[]; h: number; sheets: LidSheet[] } | undefined;
    // Eyes only painted on a strip across the face, with no lashes of their own to bring down (see paintedLid.ts).
    let painted: PaintedLid | undefined;
    let paintedCur = 0;
    const lidCur = { close: 0, raise: 0, wide: 0 };
    // A jaw bone the app adds to such models when their lips have a slit between them: it opens her mouth to speak.
    let jaw: { bone: Lid; drop: number } | undefined;
    let jawCur = 0;
    // A mouth drawn over the face, for models with no way at all to open theirs (see drawnMouth.ts).
    let drawn: DrawnMouth | undefined;
    let needsMouth = false;
    let mouthCur = 0;
    let guessedMouth: MouthPlace | undefined;
    let mouthKey = "";
    const setMouth = (v: VRM) => {
      const saved = live.current.mouth;
      const place = !needsMouth || saved === "off" ? undefined : saved ?? guessedMouth;
      const key = JSON.stringify(place ?? null);
      if (key === mouthKey && (drawn || !place)) return;
      mouthKey = key;
      drawn?.dispose();
      drawn = place ? DrawnMouth.build(v, place) : undefined;
      live.current.onDrawnMouth?.(needsMouth, drawn?.place ?? guessedMouth, headMetre(v));
      if (import.meta.env.DEV && needsMouth) console.info(`[avatar] drawn mouth: ${drawn ? JSON.stringify(drawn.place) : saved === "off" ? "turned off" : "face not found"}`);
    };
    mouthUpdate.current = () => vrm && setMouth(vrm);
    /** Extra outward opening of the hanging arms per mood, measured on her body at load. */
    const clearance: Partial<Record<Emotion, { left: number; right: number }>> = {};
    let voiceLevelSmooth = 0;
    const poseState = new Map<string, [number, number, number]>();
    let springs: ReturnType<typeof addSpringChains>;
    const rigCur = Object.fromEntries(CHANNEL_NAMES.map((n) => [n, 0])) as Record<Channel, number>;
    let nextTwitch = 3;
    // Petting
    let touchMap: TouchMap | undefined;
    const strokes = new StrokeTracker();
    const pointer = { x: 0, y: 0, moved: 0, inside: false, lastMove: -1, lastFx: 0 };
    let reaction: { region: TouchRegion; start: number; lastActive: number; side: number } | undefined;
    const canvas = renderer.domElement;
    canvas.style.touchAction = "none"; // strokes with a finger on touch screens
    const onPointerMove = (e: PointerEvent) => {
      const r = canvas.getBoundingClientRect();
      const x = e.clientX - r.left;
      const y = e.clientY - r.top;
      if (pointer.inside) pointer.moved += Math.hypot(x - pointer.x, y - pointer.y);
      Object.assign(pointer, { x, y, inside: true, lastMove: timer.getElapsed() });
    };
    const onPointerLeave = () => {
      pointer.inside = false;
      pointer.moved = 0;
      canvas.style.cursor = "";
    };
    canvas.addEventListener("pointermove", onPointerMove);
    // Editing her appearance: a click picks a piece (or takes its colour), a drag brushes over an area.
    const stroke = { down: false, last: 0, centres: new Map<string, { at: Float32Array; t: number }>() };
    const editAt = (e: PointerEvent) => {
      const ed = live.current.edit;
      if (!ed || !vrm) return;
      const r = canvas.getBoundingClientRect();
      const hit = pickAt(vrm, camera, new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1));
      if (!hit) return;
      if (ed.tool === "pick") return live.current.onPick?.(colourAt(hit));
      if (ed.tool === "mouth") {
        if (e.type !== "pointerdown") return;
        // (3 cm wide if nothing better is known, in her head's units)
        const place = placeAt(vrm, hit.point, drawn?.place.width ?? DrawnMouth.guess(vrm)?.width ?? 0.03 * headMetre(vrm));
        if (place) live.current.onMouthPlaced?.(place);
        return;
      }
      let tris: number[];
      if (ed.tool === "piece") tris = pieceOf(vrm, hit.mesh, hit.tri);
      else {
        // (where her triangles are now; measured again now and then, she moves a little while you brush)
        const now = performance.now();
        let c = stroke.centres.get(hit.mesh);
        if (!c || now - c.t > 300) {
          const at = triangleCentres(vrm, hit.mesh);
          if (!at) return;
          stroke.centres.set(hit.mesh, (c = { at, t: now }));
        }
        tris = brushAt(c.at, hit.point, ed.brush);
      }
      const sel: Selection = new Map([...(live.current.selection ?? new Map<string, Set<number>>())].map(([k, v]) => [k, new Set(v)] as const));
      const set = sel.get(hit.mesh) ?? new Set<number>();
      // (a click on a piece already picked takes it away again)
      const remove = ed.erase || (ed.tool === "piece" && tris.every((t) => set.has(t)));
      for (const t of tris) remove ? set.delete(t) : set.add(t);
      if (set.size) sel.set(hit.mesh, set);
      else sel.delete(hit.mesh);
      live.current.selection = sel; // (the next brush step builds on this one before React answers)
      live.current.onSelection?.(sel);
    };
    const onPointerDown = (e: PointerEvent) => {
      if (!live.current.edit) return;
      e.preventDefault();
      stroke.down = true;
      stroke.centres.clear();
      canvas.setPointerCapture(e.pointerId);
      editAt(e);
    };
    const onPointerUp = () => (stroke.down = false);
    const onEditMove = (e: PointerEvent) => {
      if (!stroke.down || live.current.edit?.tool !== "brush") return;
      const now = performance.now();
      if (now - stroke.last < 40) return;
      stroke.last = now;
      editAt(e);
    };
    canvas.addEventListener("pointerdown", onPointerDown);
    canvas.addEventListener("pointerup", onPointerUp);
    canvas.addEventListener("pointercancel", onPointerUp);
    canvas.addEventListener("pointermove", onEditMove);
    // She waves back when you wave at the camera.
    let waveStart = -10;
    const fingerState = new Map<string, number>();
    const onWave = () => (waveStart = timer.getElapsed());
    window.addEventListener("waifu:avatar-wave", onWave);
    canvas.addEventListener("pointerleave", onPointerLeave);
    let twitchT = -1;
    let twitchSide: Channel = "earTwitchL";

    let frame: () => void = () => {}; // re-aims the camera for the current window shape
    const resize = () => {
      const w = el.clientWidth || 300;
      const h = el.clientHeight || 360;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      frame();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    resize();

    const loader = new GLTFLoader();
    loader.register((p) => new VRMLoaderPlugin(p));
    loader
      .parseAsync(data.slice(0), "")
      .then((gltf) => {
        if (disposed) return;
        const v = gltf.userData.vrm as VRM;
        VRMUtils.removeUnnecessaryVertices(gltf.scene);
        VRMUtils.combineSkeletons(gltf.scene);
        VRMUtils.rotateVRM0(v); // no-op for VRM 1.0, turns VRM 0.x models to face the camera
        standUpright(v); // converted models can come lying down or facing away
        if (meshLyingDown(v)) {
          console.warn("[avatar] the body mesh does not stand like its skeleton (re-rigged model?)");
          window.dispatchEvent(new CustomEvent("waifu:avatar-problem", { detail: "Este modelo tiene el cuerpo tumbado respecto a su esqueleto (pasa con algunas herramientas de auto-rigging). Carga el modelo original: la app reconoce sola sus huesos." }));
        }
        scene.add(v.scene);
        // Repairs for models converted from other formats (no-ops for proper VRM models).
        const hidden = hideHelperMeshes(v);
        // Parts the user can hide (helper meshes hidden above are not offered).
        parts.current = new Map([...collectParts(v.scene)].map(([n, objs]) => [n, objs.filter((o) => o.visible)] as const).filter(([, objs]) => objs.length > 0));
        applyHidden();
        live.current.onParts?.([...parts.current.keys()]);
        const tooned = toonify(v);
        // (numbered before anything else adds meshes: touch-ups are saved by these numbers)
        live.current.onModelSig?.(indexMeshes(v).sig);
        live.current.onPartColors?.(partColors(parts.current));
        setPartColors(parts.current, live.current.partColors ?? {});
        setToonBrightness(v, live.current.look?.brightness ?? 1);
        rig = BoneFaceRig.detect(v); // must run in the rest pose
        autoRigged = !!v.humanoid.getRawBoneNode("hips")?.name.startsWith("rig_");
        lids = undefined;
        painted?.dispose();
        painted = undefined;
        jaw = undefined;
        // (the face rig may have only a mouth, made from the mesh: the app's eyelid bones then close the eyes)
        if (autoRigged && !rig?.channels.has("blink")) {
          v.scene.updateMatrixWorld(true);
          const rest = (o: THREE.Object3D | null | undefined): Lid[] => {
            if (!o?.parent) return [];
            const at = o.getWorldPosition(new THREE.Vector3());
            const up = o.parent.worldToLocal(at.clone().add(new THREE.Vector3(0, 1, 0))).sub(o.parent.worldToLocal(at.clone()));
            return [[o, o.position.clone(), up]];
          };
          const up = ["left", "right"].flatMap((s) => rest(v.scene.getObjectByName(`rig_${s}UpperLid`)));
          const lo = ["left", "right"].flatMap((s) => rest(v.scene.getObjectByName(`rig_${s}LowerLid`)));
          const eyes = ["leftEye", "rightEye"].flatMap((n) => rest(v.humanoid.getRawBoneNode(n as never)));
          const j = rest(v.scene.getObjectByName("rig_jaw"));
          const eyeL = v.humanoid.getRawBoneNode("leftEye"), eyeR = v.humanoid.getRawBoneNode("rightEye");
          if (!rig && j.length && eyeL && eyeR) {
            // (how far it drops, from the size of her face: the distance between her eyes)
            const d = eyeL.getWorldPosition(new THREE.Vector3()).distanceTo(eyeR.getWorldPosition(new THREE.Vector3()));
            if (d > 0.01 && d < 0.3) jaw = { bone: j[0], drop: 0.15 * d };
          }
          if (up.length === 2 && lo.length === 2) {
            const w = (o: THREE.Object3D) => o.getWorldPosition(new THREE.Vector3());
            // how far the upper lid comes down: to the lower lashes, but no further than as far below the eye's middle
            // as it starts above it (lower lashes drawn well under the eye: Android 21)
            const gap = (i: number) => Math.min(w(up[i][0]).y - w(lo[i][0]).y, eyes.length === 2 ? 2 * (w(up[i][0]).y - w(eyes[i][0]).y) : Infinity);
            const h = (gap(0) + gap(1)) / 2;
            if (h > 0.003 && h < 0.1) {
              // skin over the shut eye (the face behind it can be painted as the white of the eye)
              const head = v.humanoid.getRawBoneNode("head");
              const sheets = head
                ? (["left", "right"] as const).flatMap((s) => {
                    const e = v.humanoid.getRawBoneNode(`${s}Eye`), u = v.scene.getObjectByName(`rig_${s}UpperLid`);
                    const sh = e && u ? LidSheet.build(v.scene, head, e, u, v.scene.getObjectByName(`rig_${s}LowerLid`)) : undefined;
                    return sh ? [sh] : [];
                  })
                : [];
              lids = { eyes, upper: up, lower: lo, h, sheets };
            }
          }
          if (!lids && up.length === 0 && eyeL && eyeR) {
            painted = PaintedLid.build(v.scene, [eyeL, eyeR]);
            // (a painted eye turned on its bone goes into the face on one side: such eyes stay put, her head looks)
            if (painted && v.lookAt) v.lookAt.autoUpdate = false;
            if (import.meta.env.DEV) console.info(`[avatar] painted eyelids: ${painted ? "yes" : "no"}`);
          }
        }
        // No mouth of her own at all (no "aa" expression that moves anything, no jaw or lip bones, no slit in the
        // face): a mouth is drawn over her face instead, guessed from her eyes and chin or placed by hand.
        DrawnMouth.rememberRest(v);
        const ownAa = v.expressionManager?.getExpression("aa");
        needsMouth = !(ownAa && ownAa.binds.length) && !rig?.channels.has("mouthOpen") && !jaw;
        guessedMouth = needsMouth ? DrawnMouth.guess(v) : undefined; // (in the rest pose: measured on her standing straight)
        setMouth(v);
        armLift = measureArmLift(v); // A-pose models: lift the arms back to the T-pose the poses are written for
        torso = live.current.motion?.armGuard === false ? undefined : TorsoGuard.measure(v); // her real body shape, so the arms never go through it (not for a wide robe: it would push the arms out of its sleeves)
        armPoses = solveArmPoses(v, torso, armLift.left); // hands on the hips, at the chin... for her proportions, outside her body
        if (import.meta.env.DEV) console.info(`[avatar] arm lift (A-pose correction): ${JSON.stringify(armLift)}`);
        // How far the hanging-arm poses must open so the arms clear her body (wide hips, bulky clothes...).
        if (torso) {
          const kk = v.meta.metaVersion === "0" ? -1 : 1;
          for (const emo of ["neutral", "happy", "sad"] as Emotion[]) {
            const pose0 = bodyPose({ t: 0, emotion: emo, speaking: false, level: 0, listening: false, arms: armPoses });
            for (const name of BODY_BONES) {
              const e = pose0[name];
              const b = v.humanoid.getNormalizedBoneNode(name as never);
              if (e && b && name !== "spine" && name !== "chest") b.rotation.set(e[0] * kk, e[1], e[2] * kk + (name === "leftUpperArm" ? armLift.left : name === "rightUpperArm" ? armLift.right : 0));
            }
            clearance[emo] = { left: torso.need("left", kk, 1.05), right: torso.need("right", -kk, 1.05) };
          }
          if (import.meta.env.DEV) console.info(`[avatar] arm clearance: ${JSON.stringify(clearance)}`);
        }
        if (import.meta.env.DEV) console.info(`[avatar] arm poses solved: ${Object.keys(armPoses).join(", ") || "none"}`);
        touchMap = new TouchMap(v);
        springs = addSpringChains(v, live.current.motion?.hairDamping ?? 0);
        if (hidden.length || tooned || rig || springs) {
          console.info(`[avatar] converted model: ${tooned} materials made toon, hidden: [${hidden.join(", ")}], face rig: ${rig ? [...rig.channels].join(",") : "none"}, hair springs: ${springs ? springs.joints.size : 0}`);
        }
        // (last: the face and body measurements above must see only her own meshes)
        const outlined = setOutlines(v, live.current.outline !== false);
        applyAppearance(v, live.current.appearance ?? []);
        setAnimeShading(v, !!live.current.animeShading);
        showSelection(v, live.current.selection ?? new Map());
        setToonBrightness(v, live.current.look?.brightness ?? 1);
        if (import.meta.env.DEV) console.info(`[avatar] outlines: ${outlined} meshes`);
        vrm = v;
        model.current = v;
        if (import.meta.env.DEV) Object.assign(window, { __vrm: v, __THREE: THREE, __camera: camera, __rig: rig }); // for rig experiments
        // Relaxed pose instead of the default T-pose.
        const bone = (n: string) => v.humanoid.getNormalizedBoneNode(n as never);
        const set = (n: string, x: number, y: number, z: number) => bone(n)?.rotation.set(x, y, z);
        // VRM 0.x normalized bones are mirrored relative to VRM 1.0 (after rotateVRM0), so flip the sign.
        const k = v.meta.metaVersion === "0" ? -1 : 1;
        set("leftUpperArm", 0, 0, -1.2 * k);
        set("rightUpperArm", 0, 0, 1.2 * k);
        set("leftLowerArm", 0, 0, -0.1 * k);
        set("rightLowerArm", 0, 0, 0.1 * k);
        v.scene.updateMatrixWorld(true);
        const head = bone("head")!.getWorldPosition(new THREE.Vector3());
        // The head bone sits at the base of the skull: frame from above the hair down to the chest.
        frame = () => {
          const f = CAPTURE_FACE ? faceFraming(v, head.y, camera.fov) : fullFraming(v, camera.fov, camera.aspect);
          camera.position.set(0, f.y, f.dist);
          camera.lookAt(0, f.y, 0);
        };
        frame();
        gaze.position.set(0, head.y + 0.08, 1.6);
        if (v.lookAt) v.lookAt.target = gaze;
      })
      .catch((e) => console.error("VRM load failed", e));

    const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      timer.update();
      const dt = Math.min(timer.getDelta(), 0.1);
      const t = timer.getElapsed();
      if (!vrm) return renderer.render(scene, camera);
      const p = live.current;
      const pose = POSES[p.emotion];
      // Dev hook: the face follows the emotion forced for the body too.
      const faceEmotion = (import.meta.env.DEV ? (window as unknown as { __bodyEmotion?: Emotion }).__bodyEmotion : undefined) ?? p.emotion;
      let voiceLevel = 0;

      // Targets
      const target: Record<string, number> = Object.fromEntries(EXPR_NAMES.map((n) => [n, 0]));
      Object.assign(target, pose.expr);
      // (dev hook: the mouth follows speaking forced for the body too)
      if ((import.meta.env.DEV ? (window as unknown as { __bodySpeaking?: boolean }).__bodySpeaking : undefined) ?? p.speaking) {
        const raw = p.getLevel?.() ?? -1; // negative = no audio signal (browser voice): simulate flapping
        const lvl = raw >= 0 ? raw : 0.35 + 0.35 * Math.sin(t * 13) * Math.sin(t * 5.3);
        voiceLevelSmooth += (lvl - voiceLevelSmooth) * Math.min(1, dt * 5); // gestures follow the voice, not every peak
        voiceLevel = voiceLevelSmooth;
        const open = Math.min(0.8, lvl * 2.2); // leave room for the emotion to stay visible
        const shape = (Math.sin(t * 6.1) + 1) / 2; // vary vowels a little
        target.aa = open * (0.55 + 0.45 * shape);
        target.oh = open * (1 - shape) * 0.5;
        target.ih = open * shape * 0.25;
      }
      // Blinking
      if (!CAPTURE_FACE && blinkT < 0 && t > nextBlink) blinkT = 0; // icons: never capture mid-blink
      if (blinkT >= 0) {
        blinkT += dt;
        target.blink = Math.sin(Math.min(1, blinkT / 0.16) * Math.PI);
        if (blinkT > 0.16) {
          blinkT = -1;
          nextBlink = t + 2 + Math.random() * 3.5;
        }
      }
      if (import.meta.env.DEV) {
        const hold = (window as unknown as { __blinkHold?: number }).__blinkHold; // dev: hold the eyes at this much closed
        if (hold !== undefined) target.blink = hold;
      }
      // Being petted: the reaction is layered on top of her current emotion while it lasts.
      const re = reaction ? REACTIONS[reaction.region] : undefined;
      const env = reaction ? envelope(t, reaction.start, reaction.lastActive) : 0;
      if (reaction && env === 0 && t > reaction.start + 1) reaction = undefined;
      if (re && env > 0) for (const [n, w] of Object.entries(re.expr)) target[n] = Math.max(target[n] ?? 0, w * env);
      // A skeleton made by the app with eye bones but no face rig (eyes as separate pieces in front of the face).
      if (autoRigged && (lids || jaw || painted)) {
        const blink = Math.max(0, target.blink ?? 0);
        if (lids) {
          // Eyelids from the lash strips: blinks, smiling or narrowed eyes, wide-open surprise.
          const want: Partial<Record<Channel, number>> = { ...RIG_POSES[faceEmotion] };
          if (re && env > 0) for (const [c, w] of Object.entries(re.rig)) want[c as Channel] = Math.max(want[c as Channel] ?? 0, (w ?? 0) * env);
          const smile = want.eyeSmile ?? 0, squint = want.squint ?? 0, wide = want.eyeWide ?? 0;
          const k = Math.min(1, dt * 6);
          lidCur.close = lerp(lidCur.close, 0.55 * smile + 0.35 * squint, k);
          lidCur.raise = lerp(lidCur.raise, 0.35 * smile + 0.15 * squint, k);
          lidCur.wide = lerp(lidCur.wide, wide, k);
          const raise = lidCur.raise;
          // Blink only the gap that is still open.
          const close = Math.min(1 - raise, Math.max(0, lidCur.close - 0.15 * lidCur.wide) + blink * (1 - raise - lidCur.close));
          const h = lids.h;
          // Moves along her own 'up' (follows the head when it tilts).
          const shift = ([o, r, up]: Lid, dy: number) => o.position.copy(r).addScaledVector(up, dy);
          for (const l of lids.upper) shift(l, -close * h + 0.12 * lidCur.wide * h);
          for (const l of lids.lower) shift(l, raise * h);
          // (what is left of the eye between the lids; a thin band of it reads as a white stripe, not a shut eye:
          // below about a third it fades out, and the skin over the eye covers the rest)
          const gap = 1 - close - raise;
          const eyeLeft = gap >= 0.35 ? gap : gap <= 0.22 ? 0.01 : Math.max(0.01, ((gap - 0.22) / 0.13) * 0.35);
          for (const l of lids.eyes) {
            l[0].scale.y = eyeLeft * (1 + 0.08 * lidCur.wide);
            shift(l, ((raise - close) * h) / 2);
          }
          for (const sh of lids.sheets) sh.apply(close, -close * h + 0.12 * lidCur.wide * h, ((raise - close) * h) / 2);
        }
        if (jaw) {
          const open = Math.min(1, target.aa * 1.1 + target.oh * 0.9 + target.ih * 0.5);
          jawCur = lerp(jawCur, open, Math.min(1, dt * 22));
          const [o, r, up] = jaw.bone;
          o.position.copy(r).addScaledVector(up, -jawCur * jaw.drop);
        }
        if (painted) {
          // blinks, and eyes half shut when she smiles (or is petted: the reaction blinks)
          const want: Partial<Record<Channel, number>> = { ...RIG_POSES[faceEmotion] };
          if (re && env > 0) for (const [c, w] of Object.entries(re.rig)) want[c as Channel] = Math.max(want[c as Channel] ?? 0, (w ?? 0) * env);
          const half = Math.min(0.6, 0.5 * (want.eyeSmile ?? 0) + 0.3 * (want.squint ?? 0));
          paintedCur = lerp(paintedCur, half, Math.min(1, dt * 6));
          painted.apply(paintedCur + blink * (1 - paintedCur));
        } else if (!lids) {
          for (const n of ["leftEye", "rightEye"]) {
            const e = vrm.humanoid.getRawBoneNode(n as never);
            if (e) e.scale.y = 1 - 0.9 * blink;
          }
        }
      }
      for (const n of EXPR_NAMES) {
        const fast = n === "aa" || n === "oh" || n === "ih" || n === "blink";
        cur[n] = lerp(cur[n], target[n], Math.min(1, dt * (fast ? 22 : 6)));
        vrm.expressionManager?.setValue(n, cur[n]);
      }

      if (drawn) {
        const open = Math.min(1, target.aa * 1.1 + target.oh * 0.9 + target.ih * 0.5);
        mouthCur = lerp(mouthCur, open, Math.min(1, dt * 22));
        drawn.preview = live.current.edit?.tool === "mouth";
        drawn.apply(mouthCur);
      }
      if (rig) {
        const want: Partial<Record<Channel, number>> = { ...RIG_POSES[faceEmotion] };
        if (re && env > 0) {
          // The touch reaction wins over the mood (smile vs frown would fight otherwise).
          for (const c of CHANNEL_NAMES) if (want[c] && !(c in re.rig)) want[c] = (want[c] ?? 0) * (1 - env);
          for (const [c, w] of Object.entries(re.rig)) want[c as Channel] = Math.max(want[c as Channel] ?? 0, (w ?? 0) * env);
          // (eyelid bones: smiling eyes already come down most of the way, and a blink on top of them would push the
          // lids on through the face, Rice. Only the faces the app made itself need the blink to shut)
          if (re.rig.blink && !rig.synthEyes) want.blink = (want.blink ?? 0) * (1 - 0.85 * (want.eyeSmile ?? 0));
          if (re.earWiggle) {
            const wob = (Math.sin(t * 26) + 1) / 2;
            want.earTwitchL = wob * env;
            want.earTwitchR = (1 - wob) * env;
          }
        }
        const add = (c: Channel, v: number) => (want[c] = Math.min(1, Math.max(want[c] ?? 0, 0) + v));
        // Visemes and blinking reuse the values computed above for standard models.
        want.mouthOpen = Math.max(want.mouthOpen ?? 0, Math.min(1, target.aa * 1.1 + target.oh * 0.9 + target.ih * 0.5));
        add("mouthNarrow", target.oh * 0.9);
        add("mouthWide", target.ih);
        // Smiling eyes are already nearly shut: blink only the remaining gap.
        want.blink = Math.max(want.blink ?? 0, target.blink * (1 - 0.85 * (want.eyeSmile ?? 0)));
        // Ears flick now and then, like the real animal's.
        if (rig.channels.has("earTwitchL") && !re?.earWiggle) {
          if (twitchT < 0 && t > nextTwitch) {
            twitchT = 0;
            twitchSide = Math.random() < 0.5 ? "earTwitchL" : "earTwitchR";
          }
          if (twitchT >= 0) {
            twitchT += dt;
            want[twitchSide] = Math.sin(Math.min(1, twitchT / 0.28) * Math.PI);
            if (twitchT > 0.28) {
              twitchT = -1;
              nextTwitch = t + 3 + Math.random() * 6;
            }
          }
        }
        for (const c of CHANNEL_NAMES) {
          const fast = c === "blink" || c.startsWith("mouth") || c.startsWith("earTwitch");
          rigCur[c] = lerp(rigCur[c], want[c] ?? 0, Math.min(1, dt * (fast ? 22 : 6)));
        }
        // Dev-only hooks to tune the rig from the browser console: pause it, or force exact weights.
        const dev = import.meta.env.DEV ? (window as unknown as { __rigPause?: boolean; __rigOverride?: typeof rigCur }) : undefined;
        if (!dev?.__rigPause) rig.apply(dev?.__rigOverride ?? rigCur);
      }

      // Gaze + idle body motion
      const headY = vrm.humanoid.getNormalizedBoneNode("head")?.getWorldPosition(new THREE.Vector3()).y ?? 1.4;
      let lookX = pose.look[0];
      let lookY = headY + 0.08 + pose.look[1];
      if (re && env > 0 && reaction) {
        if (re.lookAtHand && pointer.inside) {
          // eyes follow the hand: a point in front of her under the cursor
          const ndc = new THREE.Vector3((pointer.x / canvas.clientWidth) * 2 - 1, -(pointer.y / canvas.clientHeight) * 2 + 1, 0.5).unproject(camera);
          const dir = ndc.sub(camera.position).normalize();
          const hit = camera.position.clone().add(dir.multiplyScalar((0.4 - camera.position.z) / dir.z));
          lookX = hit.x;
          lookY = hit.y;
        } else if (re.shrink) {
          lookX = -0.3 * reaction.side; // looks away, embarrassed
          lookY = headY - 0.15;
        } else if (reaction.region === "head") lookY = headY + 0.3; // looks up at the hand on her head
      }
      gaze.position.x = lerp(gaze.position.x, lookX, dt * 4);
      gaze.position.y = lerp(gaze.position.y, lookY, dt * 4);
      const head = vrm.humanoid.getNormalizedBoneNode("head");
      if (head) {
        const energy = p.motion?.energy ?? 1;
        const nod = p.speaking ? Math.sin(t * 3.2 * (p.motion?.tempo ?? 1)) * 0.025 * energy : 0;
        const k = re && reaction ? env : 0;
        const side = reaction?.side ?? 0;
        // VRM 0.x normalized bones are mirrored (see the arm pose), so the roll towards the hand flips with it.
        const mirror = vrm.meta.metaVersion === "0" ? -1 : 1;
        const devPose = POSES[(import.meta.env.DEV ? (window as unknown as { __bodyEmotion?: Emotion }).__bodyEmotion : undefined) ?? p.emotion];
        const chinUp = (devPose?.chinUp ?? 0) * mirror; // VRM 0.x flips the pitch axis
        head.rotation.x = lerp(head.rotation.x, Math.sin(t * 0.9) * 0.02 + nod + (p.listening ? 0.03 : 0) + (re?.pitch ?? 0) * k - chinUp, dt * 5);
        head.rotation.y = lerp(head.rotation.y, Math.sin(t * 0.55) * 0.05 + (devPose?.yaw ?? 0) + (re?.shrink ? 0.3 * side * mirror * k : 0), dt * 3);
        head.rotation.z = lerp(head.rotation.z, pose.tilt + (p.listening ? 0.03 : 0) - (re?.tiltToward ?? 0) * side * mirror * k, dt * 3);
      }
      const spine = vrm.humanoid.getNormalizedBoneNode("spine");
      // Body language: arms and legs follow her mood, her breathing and her voice (see bodyMotion.ts).
      // VRM 0.x normalized bones are mirrored (x and z flip); poses are written in VRM 1.0 convention.
      const armK = vrm.meta.metaVersion === "0" ? -1 : 1;
      const devBody = import.meta.env.DEV ? (window as unknown as { __bodyEmotion?: Emotion; __bodySpeaking?: boolean }) : undefined;
      const bodyEmotion = devBody?.__bodyEmotion ?? p.emotion;
      const body = bodyPose({ t, emotion: bodyEmotion, speaking: devBody?.__bodySpeaking ?? p.speaking, level: voiceLevel, listening: p.listening, arms: armPoses, style: (import.meta.env.DEV ? (window as unknown as { __bodyStyle?: MotionStyle }).__bodyStyle : undefined) ?? p.motion });
      const follow = Math.min(1, dt * 4.5); // ~0.3 s to settle into a new pose
      // Turning away when shy: the whole body turns, from the hips up (hips, waist and chest share it), as a
      // person does. All of it on the spine would wring her waist, and a long skirt or coat hanging from the
      // hips would stay facing forward while the rest turned.
      const turnAway = re?.shrink && reaction ? 0.32 * reaction.side * env : 0;
      for (const name of BODY_BONES) {
        const e = body[name];
        const b = vrm.humanoid.getNormalizedBoneNode(name as never);
        if (!e || !b || name === "spine" || name === "chest") continue;
        // Smoothly towards the target, and never faster than a relaxed human joint (no vibration, whatever
        // the source: a lively style, a jumpy voice level, a pose change).
        // The smoothed pose is kept apart from the bone, so later corrections (torso guard, wave) never feed
        // back into it frame after frame.
        const maxStep = dt * 2.2;
        const step = (cur: number, to: number) => cur + Math.max(-maxStep, Math.min(maxStep, (to - cur) * follow));
        const st = poseState.get(name) ?? [b.rotation.x, b.rotation.y, b.rotation.z];
        const open = clearance[bodyEmotion];
        const extra =
          name === "leftUpperArm" ? (open?.left ?? 0) * armK + armLift.left : name === "rightUpperArm" ? -(open?.right ?? 0) * armK + armLift.right : 0;
        st[0] = step(st[0], e[0] * armK);
        st[1] = step(st[1], e[1] + (name === "hips" ? 0.4 * turnAway : 0));
        st[2] = step(st[2], e[2] * armK + extra);
        poseState.set(name, st);
        b.rotation.set(st[0], st[1], st[2]);
      }
      // Skeletons made by the app (rig_*): the collarbone goes with the arm a little, as a person's does, so the
      // skin of the shoulder is not stretched by the whole arm turning about one point. Part of the arm's turn
      // (down / forward) moves to the shoulder bone; the arm ends up pointing the same way.
      if (autoRigged) {
        for (const side of ["left", "right"] as const) {
          const ua = vrm.humanoid.getNormalizedBoneNode(`${side}UpperArm` as never);
          const sh = vrm.humanoid.getNormalizedBoneNode(`${side}Shoulder` as never);
          if (!ua || !sh) continue;
          const share = (v: number, max: number) => Math.max(-max, Math.min(max, v * 0.3));
          const sz = share(ua.rotation.z, 0.18);
          const sx = share(ua.rotation.x, 0.12);
          sh.rotation.z += sz;
          sh.rotation.x += sx;
          ua.rotation.z -= sz;
          ua.rotation.x -= sx;
        }
      }
      // Fingers: curled by mood, bending towards the palm (normalized bones: about z, opposite sign per hand).
      {
        const curl = fingerCurl({ t, emotion: bodyEmotion, speaking: p.speaking, level: voiceLevelSmooth, waving: t - waveStart < 2.4 });
        for (const side of ["left", "right"] as const) {
          const dir = (side === "left" ? -1 : 1) * armK;
          for (const f of FINGER_NAMES) {
            const segs = f === "Thumb" ? (["Metacarpal", "Proximal", "Distal"] as const) : (["Proximal", "Intermediate", "Distal"] as const);
            for (const g of segs) {
              const b = vrm.humanoid.getNormalizedBoneNode(`${side}${f}${g}` as never);
              if (!b) continue;
              const to = curl[f] * FINGER_SEGMENT_BEND[g] * (f === "Thumb" ? 0.45 : 1);
              const key = `${side}${f}${g}`;
              const cur = fingerState.get(key) ?? 0;
              const next = cur + (to - cur) * Math.min(1, dt * 6);
              fingerState.set(key, next);
              // the thumb folds across the palm (about y), the others towards it (about z)
              if (f === "Thumb") b.rotation.set(0, -dir * next * 0.6, dir * next * 0.5);
              else b.rotation.set(0, 0, dir * next);
            }
          }
        }
      }
      // Waving back: right arm up, forearm swinging, for ~2.4 s (blended over her current pose).
      const wk = envelope(t, waveStart, waveStart + 1.6, 0.35, 0, 0.5);
      const rUp = vrm.humanoid.getNormalizedBoneNode("rightUpperArm");
      const rLow = vrm.humanoid.getNormalizedBoneNode("rightLowerArm");
      if (rUp && rLow && wk > 0) {
        rUp.rotation.z = lerp(rUp.rotation.z, -0.25 * armK + armLift.right, wk);
        rUp.rotation.x = lerp(rUp.rotation.x, 0, wk);
        rLow.rotation.y = lerp(rLow.rotation.y, 0, wk);
        rLow.rotation.z = lerp(rLow.rotation.z, -(0.9 + 0.35 * Math.sin(t * 9)) * armK, wk);
      }
      const shrinkK = re?.shrink && reaction ? env : 0;
      if (spine) {
        // steps back when shy; leans in a little while listening
        spine.rotation.x = lerp(spine.rotation.x, Math.sin(t * 1.5) * 0.012 - 0.16 * shrinkK + (body.spine?.[0] ?? 0) * armK, dt * 6);
        spine.rotation.y = lerp(spine.rotation.y, 0.35 * turnAway + (body.spine?.[1] ?? 0), dt * 5); // turns away (with the hips and chest) / twists
        spine.rotation.z = lerp(spine.rotation.z, (body.spine?.[2] ?? 0) * armK, follow); // stays upright over the shifting hips
      }
      const chest = vrm.humanoid.getNormalizedBoneNode("chest");
      if (chest) {
        chest.rotation.x = lerp(chest.rotation.x, Math.sin(t * 1.5 + 0.4) * 0.01 + (body.chest?.[0] ?? 0) * armK, follow);
        chest.rotation.y = lerp(chest.rotation.y, 0.25 * turnAway + (body.chest?.[1] ?? 0), follow);
        chest.rotation.z = lerp(chest.rotation.z, (body.chest?.[2] ?? 0) * armK, follow);
      }

      vrm.update(dt);
      // Arms never pass through her body: corrected after the pose is applied (see torsoGuard.ts).
      const guardOff = import.meta.env.DEV && (window as unknown as { __guardOff?: boolean }).__guardOff;
      const fixes = torso && !guardOff ? torso.apply(dt, { left: armK, right: -armK }) : 0;
      if (import.meta.env.DEV) Object.assign(window, { __guardFixes: fixes, __armMinDepth: torso?.minDepth() });
      // (her tail, stroked, swishes)
      tailFlick(springs, reaction?.region === "tail" ? env : 0, t, reaction?.side ?? 1);
      springs?.update(dt);
      renderer.render(scene, camera);

      // Petting: only while the cursor moves over HER (opaque pixel), never on the background.
      strokes.decay(dt);
      if (live.current.edit) canvas.style.cursor = pointer.inside ? "crosshair" : "";
      else if (touchMap && pointer.inside && !CAPTURE_FACE && pointer.moved > 0) {
        const gl = renderer.getContext();
        const px = new Uint8Array(4);
        const dpr = renderer.getPixelRatio();
        gl.readPixels(Math.floor(pointer.x * dpr), Math.floor(canvas.height - pointer.y * dpr), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
        const onHer = px[3] > 20;
        canvas.style.cursor = onHer ? "grab" : "";
        const region = onHer ? touchMap.classify(pointer.x, pointer.y, camera, canvas.clientWidth, canvas.clientHeight) : undefined;
        if (import.meta.env.DEV) Object.assign(window, { __pet: { alpha: px[3], region, x: pointer.x, y: pointer.y } });
        if (region) {
          const headPx = new THREE.Vector3();
          vrm.humanoid.getRawBoneNode("head" as never)?.getWorldPosition(headPx);
          headPx.project(camera);
          const side = (pointer.x / canvas.clientWidth) * 2 - 1 > headPx.x ? 1 : -1; // hand on her left/right
          const fired = strokes.add(region, pointer.moved, t);
          if (fired) {
            reaction = { region, start: reaction?.region === region && envelope(t, reaction.start, reaction.lastActive) > 0 ? reaction.start : t, lastActive: t, side };
            live.current.onTouch?.(region);
          } else if (reaction?.region === region && strokes.active(region)) reaction.lastActive = t;
          if (reaction?.region === region && t - pointer.lastFx > 0.35) {
            pointer.lastFx = t;
            const fx = REACTIONS[region].fx;
            el.dispatchEvent(new CustomEvent<TouchFx>("waifu:touch-fx", { bubbles: true, detail: { x: pointer.x, y: pointer.y, glyph: fx.glyph, color: fx.color } }));
          }
        }
        pointer.moved = 0;
      }
    };
    tick();

    // "Capturar": a PNG of her over the app background.
    const onCapture = (e: Event) => {
      renderer.render(scene, camera); // the WebGL buffer is only valid right after a render
      const src = renderer.domElement;
      const out = document.createElement("canvas");
      out.width = src.width;
      out.height = src.height;
      const ctx = out.getContext("2d")!;
      const g = ctx.createRadialGradient(out.width / 2, out.height * 0.35, 0, out.width / 2, out.height * 0.35, out.height * 0.9);
      g.addColorStop(0, "#3b3a8f");
      g.addColorStop(1, "#0d0b1d");
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, out.width, out.height);
      ctx.drawImage(src, 0, 0);
      const name = String((e as CustomEvent<{ name?: string }>).detail?.name ?? "avatar").replace(/\s+/g, "-");
      const a = document.createElement("a");
      a.download = `${name}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.png`;
      a.href = out.toDataURL("image/png");
      a.click();
    };
    window.addEventListener("waifu:capture", onCapture);

    return () => {
      window.removeEventListener("waifu:capture", onCapture);
      window.removeEventListener("waifu:avatar-wave", onWave);
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("pointerleave", onPointerLeave);
      canvas.removeEventListener("pointerdown", onPointerDown);
      canvas.removeEventListener("pointerup", onPointerUp);
      canvas.removeEventListener("pointercancel", onPointerUp);
      canvas.removeEventListener("pointermove", onEditMove);
      disposed = true;
      cancelAnimationFrame(raf);
      ro.disconnect();
      if (vrm) {
        scene.remove(vrm.scene);
        VRMUtils.deepDispose(vrm.scene);
      }
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, [data]);

  return <div ref={host} className="vrm" role="img" aria-label={`Avatar, emocion ${props.emotion}`} />;
}
