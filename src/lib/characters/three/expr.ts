import { S, type FaceFrame } from "../faceShapes";

/**
 * The face, ready for drawing. "P" is the character's own left, which is
 * +x (the right of the screen, since the character faces us); "N" is its
 * right (-x). FaceFrame's Left/Right are the person's own sides, so on the
 * other person's tile Left lands on P; the mirror view swaps the frame
 * before it gets here.
 */
export interface Expr {
  open: number;
  close: number;
  smileP: number; smileN: number;
  frownP: number; frownN: number;
  stretchP: number; stretchN: number;
  dimpleP: number; dimpleN: number;
  pressP: number; pressN: number;
  upperUpP: number; upperUpN: number;
  lowerDownP: number; lowerDownN: number;
  pucker: number; funnel: number;
  rollUpper: number; rollLower: number;
  shrugUpper: number; shrugLower: number;
  /** Mouth and jaw sideways, toward +x. */
  mouthShift: number; jawShift: number; jawForward: number;
  puff: number;
  cheekP: number; cheekN: number;
  sneerP: number; sneerN: number;
  blinkP: number; blinkN: number;
  squintP: number; squintN: number;
  wideP: number; wideN: number;
  /** Where the eyes look: +x and up. */
  gazeX: number; gazeY: number;
  browInner: number;
  browOuterP: number; browOuterN: number;
  browDownP: number; browDownN: number;
  tongue: number;
  yaw: number; pitch: number; roll: number;
  x: number; y: number; z: number;
  seen: number;
}

export function emptyExpr(): Expr {
  return {
    open: 0, close: 0, smileP: 0, smileN: 0, frownP: 0, frownN: 0, stretchP: 0, stretchN: 0,
    dimpleP: 0, dimpleN: 0, pressP: 0, pressN: 0, upperUpP: 0, upperUpN: 0, lowerDownP: 0, lowerDownN: 0,
    pucker: 0, funnel: 0, rollUpper: 0, rollLower: 0, shrugUpper: 0, shrugLower: 0,
    mouthShift: 0, jawShift: 0, jawForward: 0, puff: 0, cheekP: 0, cheekN: 0, sneerP: 0, sneerN: 0,
    blinkP: 0, blinkN: 0, squintP: 0, squintN: 0, wideP: 0, wideN: 0, gazeX: 0, gazeY: 0,
    browInner: 0, browOuterP: 0, browOuterN: 0, browDownP: 0, browDownN: 0, tongue: 0,
    yaw: 0, pitch: 0, roll: 0, x: 0, y: 0, z: 0, seen: 0,
  };
}

export function exprFromFrame(f: FaceFrame, e: Expr = emptyExpr()): Expr {
  const w = f.w;
  e.open = w[S.jawOpen];
  e.close = w[S.mouthClose];
  e.smileP = w[S.mouthSmileLeft]; e.smileN = w[S.mouthSmileRight];
  e.frownP = w[S.mouthFrownLeft]; e.frownN = w[S.mouthFrownRight];
  e.stretchP = w[S.mouthStretchLeft]; e.stretchN = w[S.mouthStretchRight];
  e.dimpleP = w[S.mouthDimpleLeft]; e.dimpleN = w[S.mouthDimpleRight];
  e.pressP = w[S.mouthPressLeft]; e.pressN = w[S.mouthPressRight];
  e.upperUpP = w[S.mouthUpperUpLeft]; e.upperUpN = w[S.mouthUpperUpRight];
  e.lowerDownP = w[S.mouthLowerDownLeft]; e.lowerDownN = w[S.mouthLowerDownRight];
  e.pucker = w[S.mouthPucker]; e.funnel = w[S.mouthFunnel];
  e.rollUpper = w[S.mouthRollUpper]; e.rollLower = w[S.mouthRollLower];
  e.shrugUpper = w[S.mouthShrugUpper]; e.shrugLower = w[S.mouthShrugLower];
  // A pushed-up chin is half of a sad face: it counts toward the frown
  // unless the person is smiling.
  const chinSad = 0.5 * e.shrugLower * (1 - Math.min(1, (e.smileP + e.smileN) / 2));
  e.frownP = Math.max(e.frownP, chinSad); e.frownN = Math.max(e.frownN, chinSad);
  e.mouthShift = w[S.mouthLeft] - w[S.mouthRight];
  e.jawShift = w[S.jawLeft] - w[S.jawRight];
  e.jawForward = w[S.jawForward];
  e.puff = w[S.cheekPuff];
  e.cheekP = w[S.cheekSquintLeft]; e.cheekN = w[S.cheekSquintRight];
  e.sneerP = w[S.noseSneerLeft]; e.sneerN = w[S.noseSneerRight];
  e.blinkP = w[S.eyeBlinkLeft]; e.blinkN = w[S.eyeBlinkRight];
  e.squintP = w[S.eyeSquintLeft]; e.squintN = w[S.eyeSquintRight];
  e.wideP = w[S.eyeWideLeft]; e.wideN = w[S.eyeWideRight];
  // The left eye looks "out" toward +x, the right eye "in" toward +x.
  e.gazeX = ((w[S.eyeLookOutLeft] - w[S.eyeLookInLeft]) + (w[S.eyeLookInRight] - w[S.eyeLookOutRight])) / 2;
  e.gazeY = ((w[S.eyeLookUpLeft] - w[S.eyeLookDownLeft]) + (w[S.eyeLookUpRight] - w[S.eyeLookDownRight])) / 2;
  e.browInner = w[S.browInnerUp];
  e.browOuterP = w[S.browOuterUpLeft]; e.browOuterN = w[S.browOuterUpRight];
  e.browDownP = w[S.browDownLeft]; e.browDownN = w[S.browDownRight];
  // The face joins in when an eye shuts: its brow comes down and its cheek
  // up; in a wink the other eye opens a little wider (Rick's Build 51 review).
  const wink = Math.max(0, Math.abs(e.blinkP - e.blinkN) - 0.5) * 2;
  const p = e.blinkP > e.blinkN;
  const shutP = Math.max(0, e.blinkP - 0.5) * 2, shutN = Math.max(0, e.blinkN - 0.5) * 2;
  e.browDownP = Math.min(1, e.browDownP + shutP * (0.2 + wink * 0.3));
  e.browDownN = Math.min(1, e.browDownN + shutN * (0.2 + wink * 0.3));
  if (wink > 0) {
    if (p) { e.cheekP = Math.max(e.cheekP, wink * 0.7); e.smileP = Math.max(e.smileP, wink * 0.4); e.wideN = Math.max(e.wideN, wink * 0.35); e.browOuterN = Math.max(e.browOuterN, wink * 0.5); }
    else { e.cheekN = Math.max(e.cheekN, wink * 0.7); e.smileN = Math.max(e.smileN, wink * 0.4); e.wideP = Math.max(e.wideP, wink * 0.35); e.browOuterP = Math.max(e.browOuterP, wink * 0.5); }
  }
  e.tongue = w[S.tongueOut];
  e.yaw = f.yaw; e.pitch = f.pitch; e.roll = f.roll;
  e.x = f.x; e.y = f.y; e.z = f.z;
  e.seen = f.seen;
  return e;
}
