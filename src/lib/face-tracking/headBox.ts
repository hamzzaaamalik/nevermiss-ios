/**
 * Where a head is in a video picture, so a character can be drawn over it
 * (Rick's Dec 10 ask: the live video stays, the character covers the face).
 */
export interface HeadBox {
  /** The middle of the head, in the video's own pixels (never mirrored). */
  x: number;
  y: number;
  /** Forehead to chin in pixels, about the same whichever way the head turns. */
  size: number;
}

interface Pt { x: number; y: number; z?: number }

// MediaPipe's 478-point face: top of the forehead, chin, and the two sides
// of the face at the cheekbones (by the ears).
const FOREHEAD = 10;
const CHIN = 152;
const SIDE_R = 234;
const SIDE_L = 454;
/** Forehead-to-chin over side-to-side on a face (1.06 to 1.22 on five
 *  photos, Dec 10 2026). Lets a turned face keep its size. */
const HEIGHT_PER_WIDTH = 1.15;
/** The middle of a head (with its hair) sits a little above the line
 *  between the cheekbones: this share of the face's height. */
const LIFT = 0.1;

/** The head in a face found by MediaPipe (landmarks are 0..1 of the picture). */
export function headBoxFromLandmarks(lm: Pt[] | undefined, w: number, h: number): HeadBox | null {
  if (!lm || lm.length < 455 || !w || !h) return null;
  const a = lm[FOREHEAD], b = lm[CHIN], r = lm[SIDE_R], l = lm[SIDE_L];
  // MediaPipe's z uses about the same scale as x, so these distances hold
  // up when the head turns or nods.
  const d3 = (p: Pt, q: Pt) => Math.hypot((p.x - q.x) * w, (p.y - q.y) * h, ((p.z ?? 0) - (q.z ?? 0)) * w);
  const tall = d3(a, b);
  const wide = d3(r, l) * HEIGHT_PER_WIDTH;
  const size = (tall + wide) / 2;
  if (!(size > 8)) return null;
  // "Up" along the face, so a tilted head lifts along its own tilt.
  const ux = (a.x - b.x) * w, uy = (a.y - b.y) * h;
  const un = Math.hypot(ux, uy) || 1;
  return {
    x: ((r.x + l.x) / 2) * w + (ux / un) * LIFT * size,
    y: ((r.y + l.y) / 2) * h + (uy / un) * LIFT * size,
    size,
  };
}

/** Reads a CSS object-position ("center 35%", "50% 50%", "left top") as 0..1 shares. */
export function parseObjectPosition(s: string): [number, number] {
  const parts = s.trim().split(/\s+/);
  const one = (p: string | undefined): number => {
    if (!p || p === "center") return 0.5;
    if (p === "left" || p === "top") return 0;
    if (p === "right" || p === "bottom") return 1;
    if (p.endsWith("%")) return parseFloat(p) / 100;
    return 0.5;
  };
  return [one(parts[0]), one(parts[1])];
}

/** How the video's own pixels land on its element: the scale and offset of
 *  object-fit and object-position, and whether it is shown mirrored. */
export interface VideoFit { scale: number; offX: number; offY: number; width: number; height: number; mirrored: boolean }

export function videoFit(video: HTMLVideoElement): VideoFit | null {
  const vw = video.videoWidth, vh = video.videoHeight;
  const cw = video.clientWidth, ch = video.clientHeight;
  if (!vw || !vh || !cw || !ch) return null;
  const cs = window.getComputedStyle(video);
  const scale = cs.objectFit === "contain" ? Math.min(cw / vw, ch / vh) : Math.max(cw / vw, ch / vh);
  const [px, py] = parseObjectPosition(cs.objectPosition || "50% 50%");
  // Daily marks a mirrored picture; otherwise look at the transform itself.
  const mirrored = video.dataset.mirrored === "true" || /^matrix\(\s*-/.test(cs.transform || "");
  return { scale, offX: (cw - vw * scale) * px, offY: (ch - vh * scale) * py, width: cw, height: ch, mirrored };
}

/** A head in the video's pixels, as seen on the element (mirror included). */
export function headOnElement(box: HeadBox, fit: VideoFit): { x: number; y: number; size: number } {
  const x = box.x * fit.scale + fit.offX;
  return { x: fit.mirrored ? fit.width - x : x, y: box.y * fit.scale + fit.offY, size: box.size * fit.scale };
}
