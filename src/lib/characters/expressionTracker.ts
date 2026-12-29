import { FaceLandmarker, FilesetResolver, type FaceLandmarkerResult } from "@mediapipe/tasks-vision";
import { headBoxFromLandmarks, type HeadBox } from "../face-tracking/headBox";
import { emptyFrame, N_SHAPES, S, SHAPES, type FaceFrame, type ShapeName } from "./faceShapes";
import { lidGaps, LidReader } from "./lidReader";
import { TongueReader } from "./tongueReader";

/**
 * Reads this iPad's own face for the animated characters: MediaPipe's face
 * model with its 52 expression values (Apple's ARKit set) and the head's
 * turn. Separate from the sticker tracker, which looks at both tiles
 * without expressions; this one follows one camera, so it runs in video
 * mode (steadier, and cheaper per frame).
 */
const ASSET_BASE = `${(import.meta.env.BASE_URL || "/").replace(/\/?$/, "/")}mediapipe`;

let instance: Promise<FaceLandmarker | null> | null = null;
function preferCpu(): boolean {
  const ua = typeof navigator === "undefined" ? "" : navigator.userAgent;
  return /AppleWebKit/.test(ua) && !/Chrome|Chromium|CriOS|Edg|FxiOS|Android/.test(ua);
}
export function getExpressionTracker(): Promise<FaceLandmarker | null> {
  if (!instance) {
    instance = (async () => {
      try {
        const fileset = await FilesetResolver.forVisionTasks(`${ASSET_BASE}/tasks-vision`);
        const make = (delegate: "CPU" | "GPU") => FaceLandmarker.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: `${ASSET_BASE}/face_landmarker.task`, delegate },
          runningMode: "VIDEO",
          numFaces: 1,
          outputFaceBlendshapes: true,
          outputFacialTransformationMatrixes: true,
          minFaceDetectionConfidence: 0.3,
          minFacePresenceConfidence: 0.3,
          minTrackingConfidence: 0.3,
        });
        const first = preferCpu() ? "CPU" : "GPU";
        try { return await make(first); } catch { return await make(first === "CPU" ? "GPU" : "CPU"); }
      } catch {
        instance = null;
        return null;
      }
    })();
  }
  return instance;
}

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/**
 * How far each movement goes on MediaPipe's scale once the person's
 * resting face is taken away: [starts to count, counts as fully done].
 * MediaPipe reads some movements weakly (wide eyes, puffed cheeks,
 * sneers), so those reach "full" sooner.
 */
const RANGE: Partial<Record<ShapeName, [number, number]>> = {
  jawOpen: [0.03, 0.55],
  mouthClose: [0.03, 0.3],
  mouthSmileLeft: [0.04, 0.6], mouthSmileRight: [0.04, 0.6],
  // MediaPipe reads a frown weakly: a real one moves it about 0.1 above
  // rest, so a small range (Rick's Build 52 review: "smiles but doesn't frown").
  mouthFrownLeft: [0.01, 0.12], mouthFrownRight: [0.01, 0.12],
  mouthStretchLeft: [0.02, 0.3], mouthStretchRight: [0.02, 0.3],
  mouthDimpleLeft: [0.02, 0.3], mouthDimpleRight: [0.02, 0.3],
  mouthPressLeft: [0.03, 0.35], mouthPressRight: [0.03, 0.35],
  mouthRollLower: [0.03, 0.4], mouthRollUpper: [0.03, 0.35],
  mouthShrugLower: [0.04, 0.45], mouthShrugUpper: [0.03, 0.35],
  mouthUpperUpLeft: [0.03, 0.4], mouthUpperUpRight: [0.03, 0.4],
  mouthLowerDownLeft: [0.03, 0.4], mouthLowerDownRight: [0.03, 0.4],
  mouthLeft: [0.02, 0.3], mouthRight: [0.02, 0.3],
  mouthPucker: [0.05, 0.7], mouthFunnel: [0.03, 0.4],
  jawLeft: [0.02, 0.2], jawRight: [0.02, 0.2], jawForward: [0.03, 0.3],
  cheekPuff: [0.02, 0.25],
  cheekSquintLeft: [0.02, 0.4], cheekSquintRight: [0.02, 0.4],
  noseSneerLeft: [0.02, 0.3], noseSneerRight: [0.02, 0.3],
  eyeSquintLeft: [0.04, 0.5], eyeSquintRight: [0.04, 0.5],
  eyeWideLeft: [0.02, 0.25], eyeWideRight: [0.02, 0.25],
  browDownLeft: [0.03, 0.4], browDownRight: [0.03, 0.4],
  browInnerUp: [0.04, 0.5],
  browOuterUpLeft: [0.03, 0.4], browOuterUpRight: [0.03, 0.4],
};
/** Where the eyes look is a direction, not a movement away from rest. */
const GAZE = new Set<ShapeName>(["eyeLookDownLeft", "eyeLookDownRight", "eyeLookInLeft", "eyeLookInRight", "eyeLookOutLeft", "eyeLookOutRight", "eyeLookUpLeft", "eyeLookUpRight"]);
const GAZE_RANGE: [number, number] = [0.06, 0.6];
/** Seconds for the resting face to catch up with a held expression. */
const REST_DRIFT_S = 40;
/** A resting value higher than this is treated as an expression, not rest. */
const REST_CAP = 0.4;

/**
 * MediaPipe names Left/Right from the person's own point of view, like
 * ARKit and FaceFrame. Checked on photos (Dec 8 2026): with the eye on the
 * picture's right (the person's own left) painted shut, eyeBlinkLeft rose
 * from 0.25 to 0.51 and eyeBlinkRight stayed at 0.23; a head turned to the
 * person's right read eyeLookOutLeft and eyeLookInRight (eyes back toward
 * the camera, to their left).
 */
export const MEDIAPIPE_SWAPS_SIDES = false;
const FROM_MP: number[] = SHAPES.map((n) => {
  if (!MEDIAPIPE_SWAPS_SIDES) return S[n];
  const other = n.endsWith("Left") ? n.replace(/Left$/, "Right") : n.endsWith("Right") ? n.replace(/Right$/, "Left") : n;
  return S[other as ShapeName];
});

/** Reads one person's face over time, learning their resting face as it goes. */
export class FaceReader {
  private rest = new Float32Array(N_SHAPES).fill(-1);
  private restX = NaN;
  private restY = NaN;
  private restZ = NaN;
  private lastTs = 0;
  private lastRead = 0;
  /** MediaPipe's own scores in the last reading, before any of the work here. */
  private raw = new Float32Array(N_SHAPES);
  /** Where the head was in the last reading (camera pixels), for drawing
   *  the character over it on the live video. */
  head: HeadBox | null = null;
  private tongue = new TongueReader();
  private lids = new LidReader();
  private gapRest = -1;

  /** One reading of the face in `video`, or null when no face is in view. */
  read(lm: FaceLandmarker, video: HTMLVideoElement): FaceFrame | null {
    this.head = null;
    if (video.readyState < 2 || !video.videoWidth) return null;
    let ts = performance.now();
    if (ts <= this.lastTs) ts = this.lastTs + 1;
    this.lastTs = ts;
    let r: FaceLandmarkerResult;
    try { r = lm.detectForVideo(video, ts); } catch { return null; }
    return this.readPicture(r, video, video.videoWidth, video.videoHeight, ts);
  }

  /** Everything read from one picture and MediaPipe's answer for it (public so tests can feed pictures). */
  readPicture(r: FaceLandmarkerResult, src: CanvasImageSource, w: number, h: number, ts: number): FaceFrame | null {
    const dt = this.lastRead ? Math.min(0.5, Math.max(0, (ts - this.lastRead) / 1000)) : 0;
    const f = this.fromResult(r, ts);
    const lmk = r.faceLandmarks?.[0];
    if (!f || !lmk) return f;
    this.head = headBoxFromLandmarks(lmk, w, h);
    const raw = (n: ShapeName) => this.raw[S[n]];

    // Eyes: each one against itself when open.
    const eyeWidths: [number, number] = [0, 0];
    const gaps = lidGaps(lmk, w, h, eyeWidths);
    if (gaps) {
      const [l, rt] = this.lids.read(gaps, [raw("eyeBlinkLeft"), raw("eyeBlinkRight")], f.yaw, dt, eyeWidths);
      f.w[S.eyeBlinkLeft] = l;
      f.w[S.eyeBlinkRight] = rt;
      // In a wink the open eye stays bright: no squint from the pulled cheek.
      if (l === 1 && rt < 1) f.w[S.eyeSquintRight] *= 0.3;
      if (rt === 1 && l < 1) f.w[S.eyeSquintLeft] *= 0.3;
    }

    // MediaPipe has no tongue reading: look for one in the picture, when the
    // mouth is open (the jaw's score, or a gap between the lips that this
    // face doesn't have at rest).
    const d = (a: number, b: number) => Math.hypot((lmk[a].x - lmk[b].x) * w, (lmk[a].y - lmk[b].y) * h);
    const gap = d(13, 14) / Math.max(1, d(234, 454));
    if (this.gapRest < 0 || gap < this.gapRest) this.gapRest = gap;
    else this.gapRest += (Math.min(gap, 0.04) - this.gapRest) * Math.min(1, dt / REST_DRIFT_S);
    const open = Math.max(f.w[S.jawOpen], clamp((gap - this.gapRest - 0.012) * 2.4, 0, 1));
    f.w[S.tongueOut] = this.tongue.read(src, w, h, lmk, ts, open, Math.max(Math.abs(f.yaw), Math.abs(f.pitch)));
    return f;
  }

  /** Turns MediaPipe's answer into a FaceFrame (public so tests can feed photos). */
  fromResult(r: FaceLandmarkerResult, now: number): FaceFrame | null {
    const cats = r.faceBlendshapes?.[0]?.categories;
    if (!cats?.length) return null;
    const dt = this.lastRead ? Math.min(1, Math.max(0, (now - this.lastRead) / 1000)) : 0;
    this.lastRead = now;
    const raw = this.raw;
    const byName = new Map<string, number>();
    for (const c of cats) byName.set(c.categoryName, c.score);
    for (let i = 0; i < N_SHAPES; i++) raw[i] = byName.get(SHAPES[FROM_MP[i]]) ?? 0;

    const f = emptyFrame();
    f.seen = 1;
    const drift = dt / REST_DRIFT_S;
    for (let i = 0; i < N_SHAPES; i++) {
      const name = SHAPES[i];
      const v = raw[i];
      if (GAZE.has(name)) {
        f.w[i] = clamp((v - GAZE_RANGE[0]) / (GAZE_RANGE[1] - GAZE_RANGE[0]), 0, 1);
        continue;
      }
      // The resting face: jumps down at once, creeps up slowly.
      let rest = this.rest[i];
      if (rest < 0 || v < rest) rest = v;
      else rest = Math.min(REST_CAP, rest + (v - rest) * drift);
      this.rest[i] = rest;
      const range = RANGE[name];
      if (!range) { f.w[i] = clamp(v - rest, 0, 1); continue; }
      f.w[i] = clamp((v - rest - range[0]) / (range[1] - range[0]), 0, 1);
    }

    const m = r.facialTransformationMatrixes?.[0]?.data;
    if (m && m.length >= 16) {
      // Column-major 4x4 in camera space (x to the picture's right, y up,
      // z toward the camera; checked on photos Dec 8 2026). The rotation
      // part gives the head's turn, the last column where the head is.
      const r00 = m[0], r10 = m[1], r20 = m[2], r21 = m[6], r22 = m[10];
      f.pitch = clamp(-Math.atan2(r21, r22), -0.8, 0.8);
      f.yaw = clamp(Math.atan2(-r20, Math.hypot(r21, r22)), -0.9, 0.9);
      // A picture turned counter-clockwise (head toward the person's right shoulder) gives atan2 > 0.
      f.roll = clamp(-Math.atan2(r10, r00), -0.7, 0.7);
      const tx = m[12], ty = m[13], tz = m[14];
      // Where the head usually sits: only moving away from it moves the character.
      if (!Number.isFinite(this.restZ)) { this.restX = tx; this.restY = ty; this.restZ = tz; }
      const k = Math.min(1, dt / 8);
      this.restX += (tx - this.restX) * k;
      this.restY += (ty - this.restY) * k;
      this.restZ += (tz - this.restZ) * k;
      f.x = clamp((tx - this.restX) / 10, -1, 1);
      f.y = clamp((ty - this.restY) / 10, -1, 1);
      f.z = clamp((tz - this.restZ) / 15, -1, 1);
    }
    return f;
  }
}
