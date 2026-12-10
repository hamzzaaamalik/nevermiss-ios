/**
 * Sees a tongue stuck out (Rick's Dec 10 ask). MediaPipe's face model has
 * no tongue reading, so this looks at the picture itself.
 *
 * A tongue is the colour of lips, so colour alone can't tell them apart;
 * size can. This measures how much of the area from the upper lip down
 * toward the chin is lip-coloured. With the tongue in, that is the two
 * lips (and some teeth or dark mouth when it opens); with the tongue out
 * a big lip-coloured patch fills the middle. Each person's usual amount is
 * learned as they go (like their resting face), so a reddish chin, a beard
 * or lipstick just raises their usual amount and doesn't set it off.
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
const UPPER_LIP_TOP = 0;
const UPPER_INNER = 13;
const CHIN = 152;
const CORNER_R = 61;
const CORNER_L = 291;

const SIDE = 128;
/** How far from skin toward lip colour a spot must be to count as lip. */
const LIPLIKE = 0.4;
/** The area looked at: from this far down the nose-to-chin line to this far, and this wide (share of the face). */
const FROM = 0.3;
const TO = 0.9;
const HALF_WIDE = 0.15;
const ROWS = 10;
const COLS = 7;
/** Extra lip-coloured share over the person's usual where the tongue starts to show, and is fully out. */
const ON_FROM = 0.16;
const ON_FULL = 0.32;
/** Seconds the extra must last before the tongue comes out (talking flashes the tongue briefly). */
const HOLD_S = 0.12;
/** Seconds for the usual amount to catch up with a held face. */
const REST_DRIFT_S = 30;
/** A tongue "out" for longer than this is more likely a change of light:
 *  the usual amount then catches up within about STUCK_DRIFT_S. */
const STUCK_S = 4;
const STUCK_DRIFT_S = 1.5;
/** Head turned or nodded further than this (radians): the area looked at shifts, so don't read. */
const TURN_MAX = 0.5;

export interface TongueScores {
  /** Share of the area that is lip-coloured, 0..1. */
  area: number;
}

export class TongueReader {
  private canvas: HTMLCanvasElement | OffscreenCanvas | null = null;
  private ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null = null;
  private value = 0;
  private upFor = 0;
  private lastT = 0;
  /** This person's usual lip-coloured share (negative until the first reading). */
  rest = -1;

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
    const halfW = mw * 2.6 * HALF_WIDE;
    const at0 = (t: number, a: number): Pt => ({ x: nose.x + down.x * t + across.x * a, y: nose.y + down.y * t + across.y * a });

    // Just the mouth and chin, sharp enough to see a thin upper lip.
    const corners = [at0(0, -mw * 1.25), at0(0, mw * 1.25), at0(1, -mw * 1.25), at0(1, mw * 1.25)];
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of corners) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); }
    x0 = Math.max(0, x0); y0 = Math.max(0, y0);
    x1 = Math.min(w, x1); y1 = Math.min(h, y1);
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

    // Skin: beside the mouth and between the nose and the upper lip.
    const skinVals: Col[] = [];
    const upIn = P(UPPER_INNER);
    const mouthT = ((upIn.x - nose.x) * down.x + (upIn.y - nose.y) * down.y) / (len * len);
    for (const side of [-1, 1]) for (const out of [0.85, 1.1]) for (const t of [mouthT - 0.08, mouthT + 0.08, mouthT + 0.25]) {
      const p = at0(t, side * mw * out);
      const s = at(p);
      if (s) skinVals.push(s);
      debug?.push({ ...p, kind: "skin" });
    }
    const top = P(UPPER_LIP_TOP);
    for (const a of [-0.25, 0.25]) {
      const p = { x: (nose.x + top.x) / 2 + across.x * mw * a, y: (nose.y + top.y) / 2 + across.y * mw * a };
      const s = at(p);
      if (s) skinVals.push(s);
      debug?.push({ ...p, kind: "skin" });
    }
    const skin = median(skinVals);
    if (!skin) return null;
    // Lips: the upper lip, which a tongue never covers. Teeth and shine
    // (bright and colourless) and spots no redder than skin are left out.
    const lipVals: Col[] = [];
    for (const t of [0.35, 0.5, 0.65, 0.8]) for (const a of [-0.3, -0.15, 0, 0.15, 0.3]) {
      const p = { x: top.x + (upIn.x - top.x) * t + across.x * mw * a, y: top.y + (upIn.y - top.y) * t + across.y * mw * a };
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

    let n = 0, hits = 0;
    for (let i = 0; i < ROWS; i++) {
      const t = FROM + ((TO - FROM) * (i + 0.5)) / ROWS;
      for (let j = 0; j < COLS; j++) {
        const a = (((j + 0.5) / COLS) * 2 - 1) * halfW;
        const p = at0(t, a);
        const s = at(p);
        n++;
        let hit = false;
        if (s && s[2] > skin[2] * 0.4 && s[2] < Math.min(0.97, skin[2] * 1.6)) {
          const k = ((s[0] - skin[0]) * dr + (s[1] - skin[1]) * dg) / span;
          hit = k > LIPLIKE && k < 2.5;
        }
        if (hit) hits++;
        debug?.push({ ...p, kind: hit ? "hit" : "miss" });
      }
    }
    return { area: hits / n };
  }

  /**
   * How far the tongue is out (0..1) in this picture, eased over time.
   * `tMs` is the time of the reading, `open` how far the mouth is open
   * (0..1), `turn` the head's largest turn or nod (radians).
   */
  read(src: CanvasImageSource, w: number, h: number, lm: Pt[] | undefined, tMs: number, open = 0, turn = 0): number {
    const dt = this.lastT ? Math.min(0.3, Math.max(0, (tMs - this.lastT) / 1000)) : 0;
    this.lastT = tMs;
    const m = lm && Math.abs(turn) < TURN_MAX ? this.measure(src, w, h, lm) : null;
    let raw = 0;
    if (m) {
      // The usual share: drops at once, creeps up slowly (quickly once "out" lasts too long).
      const drift = this.upFor > STUCK_S ? STUCK_DRIFT_S : REST_DRIFT_S;
      if (this.rest < 0 || m.area < this.rest) this.rest = m.area;
      else this.rest += (m.area - this.rest) * Math.min(1, dt / drift);
      // A wide-open mouth can show the tongue lying inside: ask for more.
      const extra = m.area - this.rest - Math.max(0, open - 0.4) * 0.25;
      raw = Math.max(0, Math.min(1, (extra - ON_FROM) / (ON_FULL - ON_FROM)));
    }
    this.upFor = raw > 0 ? this.upFor + dt : 0;
    const goal = this.upFor >= HOLD_S ? raw : 0;
    // Out fairly quickly, back in a little quicker.
    const rate = goal > this.value ? 10 : 14;
    this.value += (goal - this.value) * (1 - Math.exp(-rate * dt));
    return this.value < 0.02 ? 0 : this.value;
  }
}
