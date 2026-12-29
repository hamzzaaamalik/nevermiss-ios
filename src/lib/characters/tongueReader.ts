/**
 * Sees a tongue stuck out (Rick's Dec 10 ask). MediaPipe's face model has
 * no tongue reading, so this looks at the picture itself.
 *
 * A tongue is the colour of lips, so colour alone can't tell them apart;
 * size and shape can. Two things are measured from the upper lip down
 * toward the chin: how much of the area is lip-coloured, and how far it
 * runs down the middle without a break. With the tongue in, that is the
 * two lips, split by teeth or a dark mouth when it opens; with the tongue
 * out one long lip-coloured strip hangs over the lower lip.
 *
 * The tongue shows only when the mouth is open and both of these are well
 * above this person's usual (Rick's Build 51 review: it popped out by
 * itself). Their usual is learned only while the mouth is closed, so
 * talking, smiling and opening or closing the mouth never shift it, and a
 * reddish chin, a beard or lipstick just raises it.
 *
 * Colours are compared with this person's own lips and skin in the same
 * picture, so skin tone and lighting don't matter. Only the colour's hue
 * counts, not its brightness, and dark (shadow, inside the mouth) or very
 * bright (teeth, shine) spots never count as lip.
 */

interface Pt { x: number; y: number }
type Col = [number, number, number];

// MediaPipe's 478-point face.
const NOSE_BOTTOM = 2;
/** Skin a tongue never covers: cheeks beside the mouth, and under the nose. These move with a smile. */
const SKIN = [207, 427, 214, 434, 212, 432, 205, 425, 167, 393];
/** The upper lip, which a tongue never covers: (outer edge, inner edge) pairs. */
const UPPER_LIP = [[0, 13], [37, 82], [267, 312], [39, 81], [269, 311]] as const;
const CHIN = 152;
const CORNER_R = 61;
const CORNER_L = 291;
const SIDE_R = 234;
const SIDE_L = 454;

const SIDE = 128;
/** How far from skin toward lip colour a spot must be to count as lip. */
const LIPLIKE = 0.4;
/** The area looked at: from this far down the nose-to-chin line to this far, and this wide (share of the face). */
const FROM = 0.3;
const TO = 0.9;
const HALF_WIDE = 0.15;
const ROWS = 10;
const COLS = 7;
/** The strip down the middle: from here to here on the nose-to-chin line, in this many steps. */
const RUN_FROM = 0.2;
const RUN_TO = 1;
const RUN_STEPS = 32;
/** Extra lip-coloured area, and extra length of the strip, over the person's
 *  usual: where a tongue could be, and where it is fully out. */
const AREA_FROM = 0.07, AREA_FULL = 0.2;
const RUN_EXTRA_FROM = 0.015, RUN_EXTRA_FULL = 0.11;
/** Out at this much of both, in again below this much (so it doesn't flicker). */
const OUT_AT = 0.28, IN_AT = 0.1;
/** How open the mouth must be (0..1, see FaceReader): nothing below the first, no limit above the second. */
const OPEN_FROM = 0.05, OPEN_FULL = 0.14;
/** Below this the mouth is closed, so their usual can be learned: at first quickly, then slowly. */
const CLOSED = 0.03;
const LEARN_FIRST_S = 0.4;
const LEARN_S = 6;
/** Seconds it must last before the tongue comes out (talking flashes the tongue briefly). */
const HOLD_S = 0.16;
/** It stays out this long after the last sight of it, while the mouth is open. */
const LINGER_S = 0.25;
/** Out for longer than this is more likely a change of light: it goes in until the mouth closes. */
const STUCK_S = 8;
/** Head turned or nodded further than this (radians): the area looked at shifts, so don't read. */
const TURN_MAX = 0.5;

export interface TongueScores {
  /** Share of the area that is lip-coloured, 0..1. */
  area: number;
  /** Longest unbroken lip-coloured strip down the middle, as a share of the nose-to-chin line. */
  run: number;
}

export class TongueReader {
  private canvas: HTMLCanvasElement | OffscreenCanvas | null = null;
  private ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null = null;
  private value = 0;
  private upFor = 0;
  private lastT = 0;
  private stuck = false;
  private out = false;
  private last = 0;
  private linger = 0;
  private learned = 0;
  /** Closed-mouth readings skipped since the last look, and their time
   *  (Build 53: looking at every reading cost older iPads their speed). */
  private skipped = 0;
  private skippedDt = 0;
  /** This person's usual with the mouth closed (null until it has been seen). */
  rest: TongueScores | null = null;

  private context(): CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null {
    if (this.ctx) return this.ctx;
    try {
      this.canvas = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(SIDE, SIDE) : Object.assign(document.createElement("canvas"), { width: SIDE, height: SIDE });
      this.ctx = this.canvas.getContext("2d", { willReadFrequently: true }) as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
    } catch {
      this.ctx = null;
    }
    return this.ctx;
  }

  /**
   * How much of the mouth-and-chin area is lip-coloured in one picture
   * (`w` x `h` pixels, `lm` MediaPipe's landmarks as 0..1 shares).
   * Null when it can't tell (face too small, lips the colour of the skin).
   */
  measure(src: CanvasImageSource, w: number, h: number, lm: Pt[], debug?: Array<{ x: number; y: number; kind: string }>): TongueScores | null {
    if (lm.length < 455 || !w || !h) return null;
    const ctx = this.context();
    if (!ctx) return null;
    const P = (i: number): Pt => ({ x: lm[i].x * w, y: lm[i].y * h });
    const nose = P(NOSE_BOTTOM), chin = P(CHIN), cr = P(CORNER_R), cl = P(CORNER_L);
    // The face's own down and across, so a tilted head still works.
    const down = { x: chin.x - nose.x, y: chin.y - nose.y };
    const len = Math.hypot(down.x, down.y);
    if (len < 10) return null;
    const across = { x: -down.y / len, y: down.x / len };
    const mw = Math.hypot(cl.x - cr.x, cl.y - cr.y);
    // Sized by the face, not the mouth: an "oo" makes the mouth narrow.
    const faceW = Math.hypot((lm[SIDE_L].x - lm[SIDE_R].x) * w, (lm[SIDE_L].y - lm[SIDE_R].y) * h);
    const halfW = Math.max(mw, faceW * 0.36) * 2.6 * HALF_WIDE;
    const at0 = (t: number, a: number): Pt => ({ x: nose.x + down.x * t + across.x * a, y: nose.y + down.y * t + across.y * a });

    // Just the mouth, chin and the cheeks beside them, sharp enough to see a thin upper lip.
    const corners = [at0(0, -halfW), at0(0, halfW), at0(1, -halfW), at0(1, halfW), ...SKIN.map(P)];
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of corners) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); }
    const edge = faceW * 0.03;
    x0 = Math.max(0, x0 - edge); y0 = Math.max(0, y0 - edge);
    x1 = Math.min(w, x1 + edge); y1 = Math.min(h, y1 + edge);
    const cw = x1 - x0, ch = y1 - y0;
    if (cw < 16 || ch < 16 || mw < 10) return null;
    let px: Uint8ClampedArray;
    try {
      ctx.drawImage(src, x0, y0, cw, ch, 0, 0, SIDE, SIDE);
      px = ctx.getImageData(0, 0, SIDE, SIDE).data;
    } catch {
      return null;
    }
    // Colour at a picture point (3 x 3 average): share of red, share of green, brightness.
    const at = (p: Pt): Col | null => {
      const u = Math.round(((p.x - x0) / cw) * (SIDE - 1)), v = Math.round(((p.y - y0) / ch) * (SIDE - 1));
      if (u < 1 || v < 1 || u >= SIDE - 1 || v >= SIDE - 1) return null;
      let r = 0, g = 0, b = 0;
      for (let dv = -1; dv <= 1; dv++) for (let du = -1; du <= 1; du++) {
        const i = ((v + dv) * SIDE + u + du) * 4;
        r += px[i]; g += px[i + 1]; b += px[i + 2];
      }
      const sum = r + g + b;
      if (sum < 270) return null;
      return [r / sum, g / sum, sum / (765 * 9)];
    };
    const median = (vals: Col[]): Col | null => {
      if (vals.length < 3) return null;
      const m = (k: 0 | 1 | 2) => vals.map(v => v[k]).sort((a, b) => a - b)[vals.length >> 1];
      return [m(0), m(1), m(2)];
    };

    const skinVals: Col[] = [];
    for (const i of SKIN) {
      const p = P(i);
      const s = at(p);
      if (s) skinVals.push(s);
      debug?.push({ ...p, kind: "skin" });
    }
    const skin = median(skinVals);
    if (!skin) return null;
    // Teeth and shine (bright and colourless) and spots no redder than skin are left out.
    const lipVals: Col[] = [];
    for (const [o, i] of UPPER_LIP) for (const t of [0.35, 0.55, 0.75]) {
      const a = P(o), b = P(i);
      const p = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
      const s = at(p);
      debug?.push({ ...p, kind: "lip" });
      if (s && s[0] > skin[0] + 0.01 && s[2] > skin[2] * 0.35) lipVals.push(s);
    }
    const lip = median(lipVals);
    if (!lip) return null;
    const dr = lip[0] - skin[0], dg = lip[1] - skin[1];
    const span = dr * dr + dg * dg;
    // Lips that look like the skin (very pale lips, odd light): no way to tell.
    if (span < 0.0003) return null;

    const lipLike = (s: Col | null): boolean => {
      if (!s || s[2] <= skin[2] * 0.4 || s[2] >= Math.min(0.97, skin[2] * 1.6)) return false;
      const k = ((s[0] - skin[0]) * dr + (s[1] - skin[1]) * dg) / span;
      return k > LIPLIKE && k < 2.5;
    };
    let n = 0, hits = 0;
    for (let i = 0; i < ROWS; i++) {
      const t = FROM + ((TO - FROM) * (i + 0.5)) / ROWS;
      for (let j = 0; j < COLS; j++) {
        const a = (((j + 0.5) / COLS) * 2 - 1) * halfW;
        const p = at0(t, a);
        n++;
        const hit = lipLike(at(p));
        if (hit) hits++;
        debug?.push({ ...p, kind: hit ? "hit" : "miss" });
      }
    }
    // The strip down the middle: two of three spots side by side must be lip-coloured; the thin line between closed lips doesn't break it.
    let best = 0, from = -1, missed = 0;
    const step = (RUN_TO - RUN_FROM) / RUN_STEPS;
    for (let i = 0; i <= RUN_STEPS; i++) {
      const t = RUN_FROM + step * i;
      let on = 0;
      for (const a of [-0.28, 0, 0.28]) if (lipLike(at(at0(t, a * halfW)))) on++;
      if (on >= 2) {
        if (from < 0) from = t;
        missed = 0;
        best = Math.max(best, t - from + step);
      } else if (from >= 0 && ++missed > 1) from = -1;
    }
    return { area: hits / n, run: best };
  }

  /**
   * How far the tongue is out (0..1) in this picture, eased over time.
   * `tMs` is the time of the reading, `open` how far the mouth is open
   * (0..1), `turn` the head's largest turn or nod (radians).
   */
  read(src: CanvasImageSource, w: number, h: number, lm: Pt[] | undefined, tMs: number, open = 0, turn = 0): number {
    const dt = this.lastT ? Math.min(0.3, Math.max(0, (tMs - this.lastT) / 1000)) : 0;
    this.lastT = tMs;
    if (open < OPEN_FROM) this.stuck = false;
    // Nothing to look for while the mouth is closed, except their usual.
    const closed = open < CLOSED;
    // With the mouth closed only every third reading is looked at (once
    // their usual is known): learning it is slow anyway.
    let restDt = dt;
    if (closed && this.rest && this.learned >= 1 && ++this.skipped < 3) { this.skippedDt += dt; restDt = -1; }
    else if (closed) { restDt = dt + this.skippedDt; this.skipped = 0; this.skippedDt = 0; }
    const look = restDt >= 0 && (closed || open > OPEN_FROM);
    const m = lm && Math.abs(turn) < TURN_MAX && look ? this.measure(src, w, h, lm) : null;
    let raw = 0;
    if (m && closed) {
      if (!this.rest) this.rest = { ...m };
      else {
        const k = Math.min(1, restDt / (this.learned < 1 ? LEARN_FIRST_S : LEARN_S));
        this.rest.area += (m.area - this.rest.area) * k;
        this.rest.run += (m.run - this.rest.run) * k;
      }
      this.learned += restDt;
    } else if (m && this.rest && !this.stuck) {
      // A wide-open mouth can show the tongue lying inside: ask for more.
      const inside = Math.max(0, open - 0.4) * 0.18;
      const byArea = (m.area - this.rest.area - inside - AREA_FROM) / (AREA_FULL - AREA_FROM);
      const byRun = (m.run - this.rest.run - inside * 0.5 - RUN_EXTRA_FROM) / (RUN_EXTRA_FULL - RUN_EXTRA_FROM);
      const byOpen = (open - OPEN_FROM) / (OPEN_FULL - OPEN_FROM);
      raw = Math.max(0, Math.min(1, byArea, byRun, byOpen));
    }
    // A tongue is in or out: no half-showing tip.
    this.out = raw > (this.out ? IN_AT : OUT_AT);
    if (this.out) { raw = this.last = 0.5 + raw * 0.5; this.linger = LINGER_S; }
    else {
      // A missed reading or two with the mouth still open doesn't pull it in.
      this.linger = closed || this.stuck ? 0 : Math.max(0, this.linger - dt);
      raw = this.linger > 0 && this.value > 0.3 ? this.last : 0;
    }
    this.upFor = raw > 0 ? this.upFor + dt : 0;
    if (this.upFor > STUCK_S) { this.stuck = true; raw = 0; }
    const goal = this.upFor >= HOLD_S ? raw : 0;
    // Out fairly quickly, back in quicker, and at once when the mouth shuts.
    const rate = goal > this.value ? 12 : closed ? 40 : 16;
    this.value += (goal - this.value) * (1 - Math.exp(-rate * dt));
    return this.value < 0.02 ? 0 : this.value;
  }
}
