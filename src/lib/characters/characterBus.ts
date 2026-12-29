import { emptyFrame, packFrame, S, unpackFrame, type FaceFrame } from "./faceShapes";

/**
 * Animated characters (Build 44 started it; Build 45 makes them 3D and
 * follows the whole face).
 *
 * Each iPad reads only its own face and sends numbers (the 52 face
 * movements and the head's turn) about 15 times a second over the live
 * call's message channel. The other iPad draws the character from them.
 * No picture of a face leaves the iPad and nothing is stored.
 */

export const CHARACTERS = [
  { id: "lion", label: "Lion", emoji: "🦁", bg: ["#FFE6AE", "#F0964A"] },
  { id: "panda", label: "Panda", emoji: "🐼", bg: ["#E7F7E7", "#8ECB9B"] },
  { id: "puppy", label: "Puppy", emoji: "🐶", bg: ["#FFF0D2", "#F3B566"] },
  { id: "kitty", label: "Kitty", emoji: "🐱", bg: ["#FFF1E0", "#F7A86B"] },
  { id: "bunny", label: "Bunny", emoji: "🐰", bg: ["#FCEFFF", "#C9A7EE"] },
  { id: "unicorn", label: "Unicorn", emoji: "🦄", bg: ["#FFF0FB", "#B9A6FF"] },
  { id: "monkey", label: "Monkey", emoji: "🐵", bg: ["#F4FBE3", "#9CCB6B"] },
  { id: "piggy", label: "Piggy", emoji: "🐷", bg: ["#FFF0F3", "#F59BB4"] },
  { id: "fox", label: "Fox", emoji: "🦊", bg: ["#FFF3E2", "#F08A4B"] },
  { id: "bear", label: "Bear", emoji: "🐻", bg: ["#F7EBDD", "#C49466"] },
  { id: "koala", label: "Koala", emoji: "🐨", bg: ["#EEF6FA", "#8FB8CF"] },
  { id: "tiger", label: "Tiger", emoji: "🐯", bg: ["#FFF4D9", "#F3A43B"] },
  { id: "mouse", label: "Mouse", emoji: "🐭", bg: ["#F3F1FF", "#A9A3D9"] },
  { id: "cow", label: "Cow", emoji: "🐮", bg: ["#EFFCEB", "#93D38A"] },
  { id: "chicken", label: "Chicken", emoji: "🐔", bg: ["#FFF8DA", "#F7C948"] },
  { id: "owl", label: "Owl", emoji: "🦉", bg: ["#F6EEE3", "#B99876"] },
  { id: "giraffe", label: "Giraffe", emoji: "🦒", bg: ["#FFF7DF", "#E9B95A"] },
  { id: "polarbear", label: "Polar bear", emoji: "🐻‍❄️", bg: ["#EEF8FF", "#8EC5EA"] },
  { id: "boar", label: "Boar", emoji: "🐗", bg: ["#F6EDE4", "#B98A62"] },
  { id: "dragon", label: "Dragon", emoji: "🐲", bg: ["#EAFBF1", "#55B98A"] },
  { id: "trex", label: "T. rex", emoji: "🦖", bg: ["#F0FAE6", "#7FBF55"] },
  { id: "shark", label: "Shark", emoji: "🦈", bg: ["#E6F4FF", "#4E9CD8"] },
  { id: "octopus", label: "Octopus", emoji: "🐙", bg: ["#FCEBFF", "#C477D6"] },
  { id: "robot", label: "Robot", emoji: "🤖", bg: ["#E8F3FF", "#7AA3D6"] },
  { id: "alien", label: "Alien", emoji: "👽", bg: ["#EFFFF1", "#5FCB86"] },
  { id: "ghost", label: "Ghost", emoji: "👻", bg: ["#EEF0FF", "#7C7FD6"] },
  { id: "skull", label: "Skull", emoji: "💀", bg: ["#F1EEFF", "#8B7FB8"] },
  { id: "poop", label: "Poop", emoji: "💩", bg: ["#FFF4E3", "#D7A15E"] },
] as const;
export type CharacterId = typeof CHARACTERS[number]["id"];
export const characterBg = (id: CharacterId): readonly [string, string] => CHARACTERS.find(c => c.id === id)?.bg ?? ["#ffffff", "#cccccc"];
const IDS = new Set<string>(CHARACTERS.map(c => c.id));
export const isCharacterId = (v: unknown): v is CharacterId => typeof v === "string" && IDS.has(v);

/** Build 44 only knows these two; it shows one of them for any newer character. */
export type LegacyCharacterId = "lion" | "panda";
export const legacyCharacter = (id: CharacterId): LegacyCharacterId => (id === "panda" || id === "polarbear" || id === "koala" ? "panda" : "lion");

// ── Build 44's expression (10 numbers), kept so both builds understand each other ──
/** Each 0..1, except yaw/pitch/roll in radians (head turn), in Build 44's own directions. */
export interface FaceExpr {
  jaw: number;
  smile: number;
  blinkL: number;
  blinkR: number;
  brow: number;
  pucker: number;
  yaw: number;
  pitch: number;
  roll: number;
  /** A face is in view. */
  seen: number;
}
export const NEUTRAL: FaceExpr = { jaw: 0, smile: 0.1, blinkL: 0, blinkR: 0, brow: 0, pucker: 0, yaw: 0, pitch: 0, roll: 0, seen: 0 };
const KEYS: Array<keyof FaceExpr> = ["jaw", "smile", "blinkL", "blinkR", "brow", "pucker", "yaw", "pitch", "roll", "seen"];
export const packExpr = (e: FaceExpr) => KEYS.map(k => Math.round(e[k] * 100) / 100);
export function unpackExpr(a: unknown): FaceExpr | null {
  if (!Array.isArray(a) || a.length !== KEYS.length || !a.every(n => typeof n === "number" && Number.isFinite(n))) return null;
  const out = { ...NEUTRAL };
  KEYS.forEach((k, i) => { out[k] = a[i] as number; });
  return out;
}

/**
 * Build 44 sends MediaPipe's raw angles: atan2(-r20, ...) for yaw (same as
 * FaceFrame), atan2(r21, r22) for pitch (FaceFrame's opposite) and
 * atan2(r10, r00) for roll (FaceFrame's opposite).
 */
export function frameToLegacy(f: FaceFrame): FaceExpr {
  const w = f.w;
  return {
    jaw: w[S.jawOpen],
    smile: Math.min(1, (w[S.mouthSmileLeft] + w[S.mouthSmileRight]) / 2),
    blinkL: w[S.eyeBlinkLeft],
    blinkR: w[S.eyeBlinkRight],
    brow: Math.max(w[S.browInnerUp], (w[S.browOuterUpLeft] + w[S.browOuterUpRight]) / 2),
    pucker: Math.max(w[S.mouthPucker], w[S.mouthFunnel]),
    yaw: f.yaw,
    pitch: -f.pitch,
    roll: -f.roll,
    seen: f.seen,
  };
}
export function legacyToFrame(e: FaceExpr): FaceFrame {
  const f = emptyFrame();
  const w = f.w;
  w[S.jawOpen] = e.jaw;
  w[S.mouthSmileLeft] = w[S.mouthSmileRight] = Math.max(0, e.smile - 0.1) / 0.9;
  w[S.cheekSquintLeft] = w[S.cheekSquintRight] = Math.max(0, e.smile - 0.4);
  w[S.eyeBlinkLeft] = e.blinkL;
  w[S.eyeBlinkRight] = e.blinkR;
  w[S.browInnerUp] = e.brow;
  w[S.browOuterUpLeft] = w[S.browOuterUpRight] = e.brow * 0.7;
  w[S.mouthPucker] = e.pucker;
  f.yaw = e.yaw; f.pitch = -e.pitch; f.roll = -e.roll; f.seen = e.seen;
  return f;
}

// ── The message ───────────────────────────────────────────────────────
export interface CharMsg {
  t: "chr";
  ts: number;
  /** Build 44's field: lion, panda, or null (back to the camera). */
  c: LegacyCharacterId | null;
  /** Build 44's expression (10 numbers). */
  e?: number[];
  /** Build 45: the real character. */
  k?: CharacterId;
  /** Build 45: the whole face, packed (see faceShapes.ts). */
  x?: string;
  /** Build 53: where the head is in the sender's camera picture: middle x
   *  and y, and its size, as shares of the picture's width, height and
   *  height. The other iPad places the character with it instead of
   *  looking for the face again (Rick's Build 52 videos: characters
   *  dropped off faces the far iPad couldn't find). Absent: no face. */
  h?: number[];
}

/** A head in shares of its picture ([x, y, size]; see CharMsg.h). */
export type SharedHead = [number, number, number];

export function makeCharMsg(id: CharacterId | null, frame: FaceFrame | null, head?: SharedHead | null): CharMsg {
  const ts = Date.now();
  if (!id) return { t: "chr", ts, c: null };
  const m: CharMsg = { t: "chr", ts, c: legacyCharacter(id), k: id };
  if (frame) { m.e = packExpr(frameToLegacy(frame)); m.x = packFrame(frame); }
  if (head) m.h = head.map(v => Math.round(v * 10000) / 10000);
  return m;
}

/** The sender's head, when the message has a sensible one. */
export function readSharedHead(m: CharMsg): SharedHead | null {
  const h = m.h;
  if (!Array.isArray(h) || h.length !== 3 || !h.every(v => typeof v === "number" && Number.isFinite(v))) return null;
  const [x, y, size] = h;
  if (x < -0.5 || x > 1.5 || y < -0.5 || y > 1.5 || !(size > 0.01 && size < 3)) return null;
  return [x, y, size];
}

export function isCharMsg(v: unknown): v is CharMsg {
  const m = v as CharMsg | null;
  return !!m && m.t === "chr" && typeof m.ts === "number" && (m.c === null || m.c === "lion" || m.c === "panda");
}

/** What a message asks the other tile to show: the character (or null) and the face, when it carries one. */
export function readCharMsg(m: CharMsg): { id: CharacterId | null; frame: FaceFrame | null } {
  if (m.c === null) return { id: null, frame: null };
  const id: CharacterId = isCharacterId(m.k) ? m.k : m.c;
  const packed = unpackFrame(m.x);
  if (packed) return { id, frame: packed };
  const legacy = unpackExpr(m.e);
  return { id, frame: legacy ? legacyToFrame(legacy) : null };
}

type Listener = (m: CharMsg) => void;
let dailySend: ((m: CharMsg) => boolean) | null = null;
const listeners = new Set<Listener>();
let lastTs = 0;

export const characterBus = {
  /** Registered by the video layer while a call is joined. */
  setDailySender(fn: ((m: CharMsg) => boolean) | null) { dailySend = fn; lastTs = 0; },
  send(m: CharMsg) { try { dailySend?.(m); } catch { /* not joined */ } },
  receive(m: CharMsg) {
    // Out-of-order messages are dropped, but a clock far behind the last
    // one heard is another iPad (or a corrected clock): start over, or that
    // iPad's character would freeze (Rick's Build 52 videos, Dec 29).
    if (m.ts < lastTs - 3_000) lastTs = 0;
    if (m.ts < lastTs) return;
    lastTs = m.ts;
    for (const l of listeners) l(m);
  },
  subscribe(fn: Listener) { listeners.add(fn); return () => { listeners.delete(fn); }; },
};
