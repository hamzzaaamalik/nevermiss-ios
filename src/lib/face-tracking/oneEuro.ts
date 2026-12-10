/**
 * The "one euro" smoothing filter (Casiez, Roussel and Vogel, 2012): steady
 * while a value barely moves, quick to follow when it moves fast. Used to
 * keep a character on a moving face without shaking.
 */
export class OneEuro {
  private x: number | null = null;
  private dx = 0;
  private t = 0;
  constructor(public minCutoff = 1.5, public beta = 0.02, public dCutoff = 1) {}

  reset(): void { this.x = null; this.dx = 0; }

  /** The smoothed value of `v`, measured at `tMs` milliseconds. */
  filter(v: number, tMs: number): number {
    if (this.x === null) { this.x = v; this.t = tMs; this.dx = 0; return v; }
    const dt = Math.max(0.001, (tMs - this.t) / 1000);
    this.t = tMs;
    const alpha = (fc: number) => { const r = 2 * Math.PI * fc * dt; return r / (r + 1); };
    this.dx += alpha(this.dCutoff) * ((v - this.x) / dt - this.dx);
    this.x += alpha(this.minCutoff + this.beta * Math.abs(this.dx)) * (v - this.x);
    return this.x;
  }

  /** How fast the value is moving (per second). */
  get speed(): number { return this.dx; }
}
