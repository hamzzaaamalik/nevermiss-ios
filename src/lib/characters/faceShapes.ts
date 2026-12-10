/**
 * One reading of a face for the animated characters (Build 45).
 *
 * The 52 face movements Apple's ARKit names. MediaPipe gives the same set
 * except tongueOut, which tongueReader.ts works out from the picture.
 * "Left" and "Right" are the person's OWN left and right (their left eye
 * is the one on the right of an unmirrored camera picture).
 */
export const SHAPES = [
  "browDownLeft", "browDownRight", "browInnerUp", "browOuterUpLeft", "browOuterUpRight",
  "cheekPuff", "cheekSquintLeft", "cheekSquintRight",
  "eyeBlinkLeft", "eyeBlinkRight",
  "eyeLookDownLeft", "eyeLookDownRight", "eyeLookInLeft", "eyeLookInRight",
  "eyeLookOutLeft", "eyeLookOutRight", "eyeLookUpLeft", "eyeLookUpRight",
  "eyeSquintLeft", "eyeSquintRight", "eyeWideLeft", "eyeWideRight",
  "jawForward", "jawLeft", "jawOpen", "jawRight",
  "mouthClose", "mouthDimpleLeft", "mouthDimpleRight", "mouthFrownLeft", "mouthFrownRight",
  "mouthFunnel", "mouthLeft", "mouthLowerDownLeft", "mouthLowerDownRight",
  "mouthPressLeft", "mouthPressRight", "mouthPucker", "mouthRight",
  "mouthRollLower", "mouthRollUpper", "mouthShrugLower", "mouthShrugUpper",
  "mouthSmileLeft", "mouthSmileRight", "mouthStretchLeft", "mouthStretchRight",
  "mouthUpperUpLeft", "mouthUpperUpRight", "noseSneerLeft", "noseSneerRight", "tongueOut",
] as const;
export type ShapeName = typeof SHAPES[number];
export const N_SHAPES = SHAPES.length;
export const S = Object.fromEntries(SHAPES.map((n, i) => [n, i])) as Record<ShapeName, number>;

/** For each shape, the index of its other-side twin (itself when it has none). */
const TWIN: number[] = SHAPES.map((n) => {
  const other = n.endsWith("Left") ? n.replace(/Left$/, "Right") : n.endsWith("Right") ? n.replace(/Right$/, "Left") : n;
  return S[other as ShapeName];
});

export interface FaceFrame {
  /** 0..1 for each of SHAPES, already tuned to this person's resting face. */
  w: Float32Array;
  /** Head turn in radians: yaw > 0 turned to the person's own left, pitch > 0 looking up, roll > 0 tilted toward the left shoulder. */
  yaw: number;
  pitch: number;
  roll: number;
  /** Head position, about -1..1: x > 0 moved to the person's own left, y > 0 up, z > 0 leaning in. */
  x: number;
  y: number;
  z: number;
  /** 1 when a face is in view, 0 when not (the character idles). */
  seen: number;
}

export function emptyFrame(): FaceFrame {
  return { w: new Float32Array(N_SHAPES), yaw: 0, pitch: 0, roll: 0, x: 0, y: 0, z: 0, seen: 0 };
}

export function copyFrame(dst: FaceFrame, src: FaceFrame): FaceFrame {
  dst.w.set(src.w);
  dst.yaw = src.yaw; dst.pitch = src.pitch; dst.roll = src.roll;
  dst.x = src.x; dst.y = src.y; dst.z = src.z; dst.seen = src.seen;
  return dst;
}

/** The same face seen in a mirror: left and right swap. */
export function mirrorFrame(src: FaceFrame, dst: FaceFrame = emptyFrame()): FaceFrame {
  for (let i = 0; i < N_SHAPES; i++) dst.w[i] = src.w[TWIN[i]];
  dst.yaw = -src.yaw; dst.pitch = src.pitch; dst.roll = -src.roll;
  dst.x = -src.x; dst.y = src.y; dst.z = src.z; dst.seen = src.seen;
  return dst;
}

// ── Sending a frame to the other iPad ─────────────────────────────────
// One letter per value (64 steps), so a whole face is about 60 letters.
const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const B64_INDEX: Record<string, number> = Object.fromEntries([...B64].map((c, i) => [c, i]));
const VERSION = "a";
const ANGLE = 1.2;
const PACKED_LENGTH = 1 + N_SHAPES + 7;
const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const enc01 = (v: number) => B64[Math.round(clamp01(v) * 63)];
const encSigned = (v: number, range: number) => enc01(v / range * 0.5 + 0.5);

export function packFrame(f: FaceFrame): string {
  let s = VERSION;
  for (let i = 0; i < N_SHAPES; i++) s += enc01(f.w[i]);
  s += encSigned(f.yaw, ANGLE) + encSigned(f.pitch, ANGLE) + encSigned(f.roll, ANGLE);
  s += encSigned(f.x, 1) + encSigned(f.y, 1) + encSigned(f.z, 1) + enc01(f.seen);
  return s;
}

export function unpackFrame(s: unknown): FaceFrame | null {
  if (typeof s !== "string" || s.length !== PACKED_LENGTH || s[0] !== VERSION) return null;
  const f = emptyFrame();
  const at = (i: number) => {
    const v = B64_INDEX[s[i]];
    return v === undefined ? NaN : v / 63;
  };
  for (let i = 0; i < N_SHAPES; i++) f.w[i] = at(1 + i);
  const o = 1 + N_SHAPES;
  f.yaw = (at(o) - 0.5) * 2 * ANGLE;
  f.pitch = (at(o + 1) - 0.5) * 2 * ANGLE;
  f.roll = (at(o + 2) - 0.5) * 2 * ANGLE;
  f.x = (at(o + 3) - 0.5) * 2;
  f.y = (at(o + 4) - 0.5) * 2;
  f.z = (at(o + 5) - 0.5) * 2;
  f.seen = at(o + 6);
  if (!f.w.every(Number.isFinite) || ![f.yaw, f.pitch, f.roll, f.x, f.y, f.z, f.seen].every(Number.isFinite)) return null;
  return f;
}
