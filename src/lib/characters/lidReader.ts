/**
 * How far each eye is shut (Rick's Build 51 review: one eye or both closing
 * wasn't dramatic enough).
 *
 * MediaPipe's own blink score is weak on many people: a grandparent's
 * smiling, crinkled eyes read half shut while wide open, so really closing
 * them added little. So each eye is compared with the same eye when open,
 * in two ways: the gap between its lids in the picture, and the blink score.
 * Together they decide "shut", and shut means all the way, right away.
 */

interface Pt { x: number; y: number; z?: number }

/** MediaPipe's numbering: outer and inner corner, then three lid pairs (upper, lower). Left is the person's own left. */
const EYES = [
  { corners: [263, 362], lids: [[385, 380], [386, 374], [387, 373]] },
  { corners: [33, 133], lids: [[160, 144], [159, 145], [158, 153]] },
] as const;

/** Share of the open gap where a lid starts to count as closing, and is closed. */
const GAP_FROM = 0.78;
const GAP_FULL = 0.48;
/** The same for the blink score, as shares of the way from this eye's open score to a hard blink. */
const HARD_BLINK = 0.85;
const SCORE_FROM = 0.12;
const SCORE_FULL = 0.45;
/** Shut at this much evidence, open again below this much (so it doesn't flicker). */
const SHUT_AT = 0.62;
const OPEN_AT = 0.42;
/** Lids move this far, at most, until the eye counts as shut. */
const HALF_WAY = 0.5;
/** Turned further than this (radians) the far eye can't be seen well: it follows the near one. */
const TURN_FROM = 0.42;
const TURN_FULL = 0.6;

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** The gap between the lids over the eye's width, for both eyes [left, right]. */
export function lidGaps(lm: Pt[], w: number, h: number): [number, number] | null {
  if (lm.length < 455) return null;
  const d = (a: number, b: number) => Math.hypot((lm[a].x - lm[b].x) * w, (lm[a].y - lm[b].y) * h, ((lm[a].z ?? 0) - (lm[b].z ?? 0)) * w);
  const one = (e: (typeof EYES)[number]) => {
    const wide = d(e.corners[0], e.corners[1]);
    return wide > 2 ? e.lids.reduce((s, [u, l]) => s + d(u, l), 0) / 3 / wide : 0;
  };
  return [one(EYES[0]), one(EYES[1])];
}

export class LidReader {
  /** This person's open eyes: the gap, and the blink score, per eye. */
  private gap: [number, number] = [-1, -1];
  private score: [number, number] = [-1, -1];
  private shut: [boolean, boolean] = [false, false];

  /**
   * `gaps` from lidGaps(), `scores` MediaPipe's raw blink scores [left,
   * right], `yaw` the head's turn (radians, + toward the person's left),
   * `dt` seconds since the last reading. Returns 0 (open) to 1 (shut) per eye.
   */
  read(gaps: [number, number], scores: [number, number], yaw: number, dt: number): [number, number] {
    const ev: [number, number] = [0, 0];
    for (const i of [0, 1] as const) {
      const g = gaps[i], s = scores[i];
      if (this.gap[i] < 0) { this.gap[i] = Math.max(g, 0.14); this.score[i] = Math.min(s, 0.5); }
      // Open wider than known: that is this eye's open size (quickly).
      if (g > this.gap[i]) this.gap[i] += (g - this.gap[i]) * clamp01(dt / 0.25);
      if (s < this.score[i]) this.score[i] += (s - this.score[i]) * clamp01(dt / 0.25);
      const byGap = clamp01((GAP_FROM - g / this.gap[i]) / (GAP_FROM - GAP_FULL));
      const span = Math.max(0.2, HARD_BLINK - this.score[i]);
      const byScore = clamp01((s - this.score[i] - SCORE_FROM * span) / ((SCORE_FULL - SCORE_FROM) * span));
      ev[i] = (byGap + byScore) / 2;
      // Still open but smaller (looking down at the book, smiling eyes, new
      // light): slowly becomes the usual. A shut eye never does.
      if (ev[i] < 0.5) {
        const k = clamp01(dt / 15);
        this.gap[i] += (g - this.gap[i]) * k;
        this.score[i] += (Math.min(s, 0.55) - this.score[i]) * k;
      }
    }
    // A wink pulls the cheek, so the other eye narrows too: the more shut
    // one takes the wink and the other stays open.
    const diff = ev[0] - ev[1];
    if (Math.abs(diff) > 0.3) {
      const more = diff > 0 ? 0 : 1, less = diff > 0 ? 1 : 0;
      if (ev[more] > 0.45) { ev[more] = clamp01(ev[more] * 1.3); ev[less] *= 0.6; }
    }
    // Head turned: the far eye follows the one we can see.
    const far = clamp01((Math.abs(yaw) - TURN_FROM) / (TURN_FULL - TURN_FROM));
    if (far > 0) {
      const f = yaw > 0 ? 0 : 1, n = yaw > 0 ? 1 : 0;
      ev[f] += (ev[n] - ev[f]) * far;
    }
    const out: [number, number] = [0, 0];
    for (const i of [0, 1] as const) {
      this.shut[i] = ev[i] > (this.shut[i] ? OPEN_AT : SHUT_AT);
      out[i] = this.shut[i] ? 1 : clamp01((ev[i] - 0.2) / (SHUT_AT - 0.2)) * HALF_WAY;
    }
    return out;
  }
}
