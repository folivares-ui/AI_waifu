/**
 * Touch-ups the user painted on a character's model (Ajustes > Editar apariencia), as saved on disk: which
 * triangles of which mesh get which colour and finish. Only well-formed data is kept; nothing in it is run.
 */
/** ("original": back to how the model draws it, e.g. to undo part of an earlier touch-up) */
export const FINISHES = ["normal", "metal", "cloth", "leather", "matte", "original"] as const;
export type Finish = (typeof FINISHES)[number];
export interface AppearanceEdit {
  /** The mesh, as the app numbers them when the model loads ("<n>:<name>"). */
  mesh: string;
  /** Triangles, as [first, last] ranges flattened: [0, 9, 20, 20] = 0..9 and 20. */
  tris: number[];
  color: string;
  finish: Finish;
}
export interface Appearance {
  /** Which version of the model these were made on (meshes and triangle counts). */
  sig: string | null;
  edits: AppearanceEdit[];
  /** The mouth drawn on models with no mouth of their own, placed by hand (head bone space, metres); "off": none. */
  mouth?: MouthPlace | "off";
}
export interface MouthPlace {
  at: [number, number, number];
  width: number;
}

export const MAX_APPEARANCE_BYTES = 4 * 1024 * 1024;
const MAX_EDITS = 400;
const MAX_RANGE_NUMBERS = 400_000;

export function validAppearance(body: unknown): Appearance {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("datos no validos");
  const { sig, edits, mouth } = body as { sig?: unknown; edits?: unknown; mouth?: unknown };
  if (sig !== null && sig !== undefined && (typeof sig !== "string" || sig.length > 4000)) throw new Error("firma no valida");
  if (!Array.isArray(edits) || edits.length > MAX_EDITS) throw new Error("lista de retoques no valida");
  let numbers = 0;
  const out = edits.map((e): AppearanceEdit => {
    if (!e || typeof e !== "object") throw new Error("retoque no valido");
    const { mesh, tris, color, finish } = e as Record<string, unknown>;
    if (typeof mesh !== "string" || mesh.length === 0 || mesh.length > 200) throw new Error("pieza no valida");
    if (typeof color !== "string" || !/^#[0-9a-f]{6}$/i.test(color)) throw new Error("color no valido");
    if (typeof finish !== "string" || !(FINISHES as readonly string[]).includes(finish)) throw new Error("material no valido");
    if (!Array.isArray(tris) || tris.length === 0 || tris.length % 2 !== 0) throw new Error("triangulos no validos");
    numbers += tris.length;
    if (numbers > MAX_RANGE_NUMBERS) throw new Error("demasiados triangulos");
    for (let i = 0; i < tris.length; i += 2) {
      const a = tris[i], b = tris[i + 1];
      if (!Number.isInteger(a) || !Number.isInteger(b) || (a as number) < 0 || (b as number) < (a as number) || (b as number) > 50_000_000) throw new Error("triangulos no validos");
    }
    return { mesh, tris: tris as number[], color: color.toLowerCase(), finish: finish as Finish };
  });
  return { sig: typeof sig === "string" ? sig : null, edits: out, ...(mouth === undefined || mouth === null ? {} : { mouth: validMouth(mouth) }) };
}

function validMouth(m: unknown): MouthPlace | "off" {
  if (m === "off") return "off";
  const { at, width } = (m && typeof m === "object" ? m : {}) as Record<string, unknown>;
  const num = (x: unknown, lim: number) => typeof x === "number" && Number.isFinite(x) && Math.abs(x) <= lim;
  if (!Array.isArray(at) || at.length !== 3 || !at.every((x) => num(x, 10)) || !num(width, 1) || (width as number) <= 0) throw new Error("boca no valida");
  return { at: [at[0], at[1], at[2]], width: width as number };
}
