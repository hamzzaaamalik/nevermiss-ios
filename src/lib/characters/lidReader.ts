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
/** The blink score has to agree this much before an eye can count as shut
 *  (Build 53: glasses glare or a frame over the lids made the gap alone
 *  look shut; Diane's panda kept one eye closed, a child's bunny both). */
const SCORE_AGREES = 0.15;
/** And the lids' gap has to agree this much (Build 53: looking down at the
 *  book raises the blink score on both eyes while the lids stay apart, so a
 *  grandparent's character slept through the story). */
const GAP_AGREES = 0.6;
/** With no agreement from the blink score for this long (seconds), a shut
 *  eye is taken as open after all and its open size is learned again. */
const LONE_SHUT_S = 2;
const BOTH_SHUT_S = 4;
/** Below this much agreement a shut-looking eye is in doubt: it is learned
 *  again over a few seconds, and let go after LONE_SHUT_S / BOTH_SHUT_S. */
const DOUBT = 0.5;
/** Eyes smaller than this (pixels across) are judged by the blink score alone. */
const SMALL_EYE_PX = 20;
/** Shut at this much evidence, open again below this much (so it doesn't flicker). */
const SHUT_AT = 0.62;
const OPEN_AT = 0.42;
/** Lids move this far, at most, until the eye counts as shut. */
const HALF_WAY = 0.5;
/** Turned further than this (radians) the far eye can't be seen well: it follows the near one. */
const TURN_FROM = 0.42;
const TURN_FULL = 0.6;

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** The gap between the lids over the eye's width, for both eyes [left,
 *  right]; `widths` (optional) receives each eye's width in pixels. */
export function lidGaps(lm: Pt[], w: number, h: number, widths?: [number, number]): [number, number] | null {
  if (lm.length < 455) return null;
  const d = (a: number, b: number) => Math.hypot((lm[a].x - lm[b].x) * w, (lm[a].y - lm[b].y) * h, ((lm[a].z ?? 0) - (lm[b].z ?? 0)) * w);
  const one = (e: (typeof EYES)[number], i: 0 | 1) => {
    const wide = d(e.corners[0], e.corners[1]);
    if (widths) widths[i] = wide;
    return wide > 2 ? e.lids.reduce((s, [u, l]) => s + d(u, l), 0) / 3 / wide : 0;
  };
  return [one(EYES[0], 0), one(EYES[1], 1)];
}

export class LidReader {
  /** This person's open eyes: the gap, and the blink score, per eye. */
  private gap: [number, number] = [-1, -1];
  private score: [number, number] = [-1, -1];
  private shut: [boolean, boolean] = [false, false];
  /** Readings in a row that were wider than the known open gap. */
  private wider: [number, number] = [0, 0];
  /** Seconds each eye has looked shut without the blink score agreeing. */
  private lone: [number, number] = [0, 0];

  /**
   * `gaps` from lidGaps(), `scores` MediaPipe's raw blink scores [left,
   * right], `yaw` the head's turn (radians, + toward the person's left),
   * `dt` seconds since the last reading, `widths` each eye's width in
   * pixels when known. Returns 0 (open) to 1 (shut) per eye.
   */
  read(gaps: [number, number], scores: [number, number], yaw: number, dt: number, widths?: [number, number]): [number, number] {
    const ev: [number, number] = [0, 0];
    const agree: [number, number] = [0, 0];
    for (const i of [0, 1] as const) {
      const g = gaps[i], s = scores[i];
      if (this.gap[i] < 0) { this.gap[i] = Math.max(g, 0.14); this.score[i] = Math.min(s, 0.5); }
      // Open wider than known: that is this eye's open size. Only after two
      // readings in a row, and a step at a time, so one odd reading (glare
      // on glasses, a frame across the lids) can't make an open eye look shut.
      if (g > this.gap[i]) {
        this.wider[i] += 1;
        if (this.wider[i] >= 2) this.gap[i] += Math.min((g - this.gap[i]) * clamp01(dt / 0.25), this.gap[i] * 0.15);
      } else this.wider[i] = 0;
      if (s < this.score[i]) this.score[i] += (s - this.score[i]) * clamp01(dt / 0.25);
      const byGap = clamp01((GAP_FROM - g / this.gap[i]) / (GAP_FROM - GAP_FULL));
      const span = Math.max(0.2, HARD_BLINK - this.score[i]);
      const byScore = clamp01((s - this.score[i] - SCORE_FROM * span) / ((SCORE_FULL - SCORE_FROM) * span));
      // A small eye's lids are only a few pixels apart: too noisy to trust.
      const small = !!widths && widths[i] > 0 && widths[i] < SMALL_EYE_PX;
      ev[i] = small ? byScore : (byGap + byScore) / 2;
      // Shut needs both to say so: without either one's word an eye is
      // never more than half shut.
      if (byScore < SCORE_AGREES || (!small && byGap < GAP_AGREES)) ev[i] = Math.min(ev[i], SHUT_AT - 0.05);
      // How much the two agree that it is shut (the weaker one's word).
      agree[i] = small ? byScore : Math.min(byScore, byGap);
      // Still open but smaller (looking down at the book, smiling eyes, new
      // light): slowly becomes the usual. A closing eye never does, unless
      // one of the two clearly says it is open: then the other one is wrong
      // and is learned again, in a few seconds.
      if (ev[i] < 0.5) {
        const k = clamp01(dt / 15);
        this.gap[i] += (g - this.gap[i]) * k;
        this.score[i] += (Math.min(s, 0.55) - this.score[i]) * k;
      } else if (byScore < 0.05) {
        this.gap[i] += (g - this.gap[i]) * clamp01(dt / 3);
      } else if (!small && byGap < 0.15) {
        this.score[i] += (Math.min(s, 0.6) - this.score[i]) * clamp01(dt / 3);
      } else if (agree[i] < DOUBT) {
        // Half closing by both, for a while: a new usual (eyes down at the
        // book, sleepy light), not a shut eye. Learned in a few seconds.
        const k = clamp01(dt / 5);
        this.gap[i] += (g - this.gap[i]) * k;
        this.score[i] += (Math.min(s, 0.6) - this.score[i]) * k;
      }
    }
    // A wink pulls the cheek, so the other eye narrows too: the more shut
    // one takes the wink and the other stays open. Only when the blink
    // scores really differ: otherwise it is one eye's gap misreading.
    const diff = ev[0] - ev[1];
    if (Math.abs(diff) > 0.3) {
      const more = diff > 0 ? 0 : 1, less = diff > 0 ? 1 : 0;
      if (ev[more] > 0.45 && scores[more] - scores[less] > 0.08 && agree[more] >= SCORE_AGREES) {
        ev[more] = clamp01(ev[more] * 1.3); ev[less] *= 0.6;
      }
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
      // Shut for a long time without the gap and the blink score agreeing:
      // the eye is open and was learned wrong. Start that eye over.
      // (Not while the head is turned: the far eye looks narrow then.)
      this.lone[i] = this.shut[i] && agree[i] < DOUBT && far < 0.3 ? this.lone[i] + dt : 0;
      const limit = this.shut[0] && this.shut[1] ? BOTH_SHUT_S : LONE_SHUT_S;
      if (this.lone[i] > limit) {
        this.gap[i] = Math.max(gaps[i] / 0.9, 0.05);
        this.score[i] = Math.min(scores[i], 0.6);
        this.shut[i] = false;
        this.lone[i] = 0;
        ev[i] = 0;
      }
      out[i] = this.shut[i] ? 1 : clamp01((ev[i] - 0.2) / (SHUT_AT - 0.2)) * HALF_WAY;
    }
    return out;
  }
}
