import * as THREE from "three";
import { onSurfDir, smoothstep, type Surf } from "./surface";

/** Blend `hex` over the colour so far, by `amount` (0..1). */
export type Mix = (hex: number, amount: number) => void;
/** Paints markings by place: `p` is the point on the part (head coordinates), `d` its direction from the part's middle. */
export type PaintFn = (p: THREE.Vector3, mix: Mix, d: THREE.Vector3) => void;

// ── Smooth noise, for gentle mottling and spots ────────────────────────
function hash3(x: number, y: number, z: number): number {
  let h = (x * 374761393 + y * 668265263 + z * 1274126177) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967295;
}
export function noise3(x: number, y: number, z: number): number {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const xf = x - xi, yf = y - yi, zf = z - zi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf), w = zf * zf * (3 - 2 * zf);
  const l = (a: number, b: number, t: number) => a + (b - a) * t;
  const c = (dx: number, dy: number, dz: number) => hash3(xi + dx, yi + dy, zi + dz);
  return l(
    l(l(c(0, 0, 0), c(1, 0, 0), u), l(c(0, 1, 0), c(1, 1, 0), u), v),
    l(l(c(0, 0, 1), c(1, 0, 1), u), l(c(0, 1, 1), c(1, 1, 1), u), v),
    w,
  );
}

/** A soft edge: 1 inside (d < 0), 0 outside, blended over `soft`. */
export const inside = (d: number, soft = 0.03) => 1 - smoothstep(-soft, soft, d);
/** Distance-like value of a point from an ellipse centred (cx, cy) with half sizes (rx, ry), tilted by `a`. Negative inside. */
export function ellipseD(x: number, y: number, cx: number, cy: number, rx: number, ry: number, a = 0): number {
  const dx = x - cx, dy = y - cy;
  const ca = Math.cos(a), sa = Math.sin(a);
  const u = (dx * ca + dy * sa) / rx, v = (-dx * sa + dy * ca) / ry;
  return (Math.sqrt(u * u + v * v) - 1) * Math.min(rx, ry);
}

/**
 * The colour texture of a part made by `surfGeometry` (same layout as
 * three's SphereGeometry): base colour, gentle mottling, then markings.
 */
export function paintTexture(s: Surf, base: number, paint?: PaintFn, mottle = 0.05, W = 512, H = 256): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext("2d")!;
  const img = ctx.createImageData(W, H);
  const data = img.data;
  const d = new THREE.Vector3(), p = new THREE.Vector3();
  let r = 0, g = 0, b = 0;
  const mix: Mix = (hex, a) => {
    if (a <= 0) return;
    if (a > 1) a = 1;
    r += (((hex >> 16) & 255) - r) * a;
    g += (((hex >> 8) & 255) - g) * a;
    b += ((hex & 255) - b) * a;
  };
  const br = (base >> 16) & 255, bg = (base >> 8) & 255, bb = base & 255;
  for (let j = 0; j < H; j++) {
    const theta = ((j + 0.5) / H) * Math.PI;
    const st = Math.sin(theta), ct = Math.cos(theta);
    for (let i = 0; i < W; i++) {
      const phi = ((i + 0.5) / W) * Math.PI * 2;
      d.set(-Math.cos(phi) * st, ct, Math.sin(phi) * st);
      onSurfDir(s, d, p);
      r = br; g = bg; b = bb;
      paint?.(p, mix, d);
      if (mottle) {
        const n = (noise3(p.x * 5, p.y * 5, p.z * 5) - 0.5) * 2 * mottle + (noise3(p.x * 23, p.y * 23, p.z * 23) - 0.5) * mottle * 0.6;
        r *= 1 + n; g *= 1 + n; b *= 1 + n;
      }
      const o = (j * W + i) * 4;
      data[o] = r < 0 ? 0 : r > 255 ? 255 : r;
      data[o + 1] = g < 0 ? 0 : g > 255 ? 255 : g;
      data[o + 2] = b < 0 ? 0 : b > 255 ? 255 : b;
      data[o + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

let furBump: THREE.CanvasTexture | null = null;
/** Fine grain that makes fur and felt catch the light. */
export function furGrain(): THREE.CanvasTexture {
  if (furBump) return furBump;
  const N = 256;
  const canvas = document.createElement("canvas");
  canvas.width = N; canvas.height = N;
  const ctx = canvas.getContext("2d")!;
  const img = ctx.createImageData(N, N);
  // Short vertical strokes: each texel averages a few random values above it.
  const rnd = new Float32Array(N * N).map(() => Math.random());
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      let v = 0;
      for (let k = 0; k < 4; k++) v += rnd[((y + k) % N) * N + x];
      v = (v / 4) * 255;
      const o = (y * N + x) * 4;
      img.data[o] = img.data[o + 1] = img.data[o + 2] = v;
      img.data[o + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  furBump = new THREE.CanvasTexture(canvas);
  furBump.wrapS = furBump.wrapT = THREE.RepeatWrapping;
  furBump.repeat.set(10, 5);
  return furBump;
}
/** Forget the shared grain (its GL copy belongs to a renderer that is gone). */
export function dropFurGrain(): void { furBump?.dispose(); furBump = null; }

/** A vertical gradient strip, for things like eyes (rows from the middle out). */
export function rampColors(stops: Array<[number, number]>, t: number, out: THREE.Color): THREE.Color {
  if (t <= stops[0][0]) return out.setHex(stops[0][1]);
  for (let i = 1; i < stops.length; i++) {
    if (t <= stops[i][0]) {
      const [t0, c0] = stops[i - 1], [t1, c1] = stops[i];
      const k = (t - t0) / (t1 - t0);
      const a = new THREE.Color(c0), b = new THREE.Color(c1);
      return out.copy(a).lerp(b, k);
    }
  }
  return out.setHex(stops[stops.length - 1][1]);
}
