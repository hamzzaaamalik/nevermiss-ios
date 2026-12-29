import { parseObjectPosition, type HeadBox } from "./headBox";

/**
 * Keeps a face in the same place in a cropped ("cover") video tile, on every
 * iPad: across the middle, and this far down. Tiles have different shapes on
 * different iPads, so each cut the picture differently and a person sat
 * lower on one than on the other (Rick's Build 52 review: "Josh sits lower
 * in the frame on Nana's iPad than on his own mini"). Only the crop moves,
 * never the zoom, and slowly, so the picture doesn't swim.
 * Uses head positions that are already being found (a character's or a
 * sticker's); with neither, the tile keeps its last framing.
 */
const FACE_AT_Y = 0.42;
/** How fast the crop follows (per second). */
const RATE = 1.6;
/** Moves smaller than this (share of the crop's travel) are ignored. */
const DEADBAND = 0.025;

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

export class TileFramer {
  private pos: [number, number] | null = null;
  private goal: [number, number] | null = null;
  private video: HTMLVideoElement | null = null;
  private fitCheckedAt = -1e9;
  private cover = false;

  /** `head` in the video's own pixels (null when no face right now); `dt` seconds since the last call. */
  update(video: HTMLVideoElement, head: HeadBox | null, dt: number, now = performance.now()): void {
    const vw = video.videoWidth, vh = video.videoHeight, cw = video.clientWidth, ch = video.clientHeight;
    if (!vw || !vh || !cw || !ch) return;
    if (video !== this.video || now - this.fitCheckedAt > 1000) {
      // A new video element starts from its own framing.
      if (video !== this.video) { this.video = video; this.pos = null; this.goal = null; }
      this.fitCheckedAt = now;
      const cs = window.getComputedStyle(video);
      this.cover = cs.objectFit === "cover";
      if (!this.pos) this.pos = parseObjectPosition(cs.objectPosition || "50% 50%");
    }
    if (!this.cover || !this.pos) return;
    const scale = Math.max(cw / vw, ch / vh);
    const ox = vw * scale - cw, oy = vh * scale - ch;
    if (head) {
      const gx = ox > 1 ? clamp01((head.x * scale - cw / 2) / ox) : this.pos[0];
      const gy = oy > 1 ? clamp01((head.y * scale - FACE_AT_Y * ch) / oy) : this.pos[1];
      if (!this.goal || Math.abs(gx - this.goal[0]) > DEADBAND || Math.abs(gy - this.goal[1]) > DEADBAND) this.goal = [gx, gy];
    }
    if (!this.goal) return;
    const k = 1 - Math.exp(-RATE * Math.min(0.2, dt));
    const nx = this.pos[0] + (this.goal[0] - this.pos[0]) * k;
    const ny = this.pos[1] + (this.goal[1] - this.pos[1]) * k;
    if (Math.abs(nx - this.pos[0]) * ox < 0.2 && Math.abs(ny - this.pos[1]) * oy < 0.2) return; // under a pixel
    this.pos = [nx, ny];
    video.style.objectPosition = `${(nx * 100).toFixed(2)}% ${(ny * 100).toFixed(2)}%`;
  }
}
