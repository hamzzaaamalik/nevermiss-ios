import * as THREE from "three";

/**
 * A rounded body part: a superellipsoid (exp 2 is a plain ellipsoid,
 * higher is boxier) with an optional extra bend. Meshes and every point
 * placed on them come from the same formula, so eyes, mouth and nose sit
 * exactly on the skin.
 */
export interface Surf {
  c: THREE.Vector3;
  r: THREE.Vector3;
  e: number;
  /** Extra change of shape, applied to every point of the part (must be smooth). */
  shape?: (p: THREE.Vector3) => void;
}

const sgnPow = (v: number, k: number) => Math.sign(v) * Math.pow(Math.abs(v), k);

/** The point of `s` in direction `d` (a unit vector) from its middle, before any bend. */
export function onSurfDir(s: Surf, d: THREE.Vector3, out = new THREE.Vector3()): THREE.Vector3 {
  const k = 2 / s.e;
  out.set(sgnPow(d.x, k) * s.r.x, sgnPow(d.y, k) * s.r.y, sgnPow(d.z, k) * s.r.z);
  out.add(s.c);
  s.shape?.(out);
  return out;
}

/** The front of `s` at (x, y) (the side facing the camera), after its bend. */
export function frontPoint(s: Surf, x: number, y: number, out = new THREE.Vector3()): THREE.Vector3 {
  const X = (x - s.c.x) / s.r.x, Y = (y - s.c.y) / s.r.y;
  let a = Math.pow(Math.abs(X), s.e) + Math.pow(Math.abs(Y), s.e);
  if (a > 0.995) a = 0.995;
  const Z = Math.pow(1 - a, 1 / s.e);
  out.set(x, y, s.c.z + Z * s.r.z);
  s.shape?.(out);
  return out;
}

/** Whether (x, y) is inside the outline of `s` seen from the front. */
export function covers(s: Surf, x: number, y: number): boolean {
  const X = (x - s.c.x) / s.r.x, Y = (y - s.c.y) / s.r.y;
  return Math.pow(Math.abs(X), s.e) + Math.pow(Math.abs(Y), s.e) < 0.97;
}

const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3(), _d = new THREE.Vector3();
/** The outward direction of the front of `s` at (x, y). */
export function frontNormal(s: Surf, x: number, y: number, out = new THREE.Vector3()): THREE.Vector3 {
  const h = 0.01;
  frontPoint(s, x + h, y, _a); frontPoint(s, x - h, y, _b);
  frontPoint(s, x, y + h, _c); frontPoint(s, x, y - h, _d);
  _a.sub(_b); _c.sub(_d);
  out.crossVectors(_a, _c).normalize();
  if (out.z < 0) out.negate();
  return out;
}

/** A sphere mesh bent into `s` (rest positions kept for moving it later). */
export function surfGeometry(s: Surf, wSeg: number, hSeg: number): THREE.BufferGeometry {
  const g = new THREE.SphereGeometry(1, wSeg, hSeg);
  const pos = g.attributes.position as THREE.BufferAttribute;
  const d = new THREE.Vector3(), p = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    d.fromBufferAttribute(pos, i).normalize();
    onSurfDir(s, d, p);
    pos.setXYZ(i, p.x, p.y, p.z);
  }
  g.computeVertexNormals();
  return g;
}

export const smoothstep = (a: number, b: number, v: number) => {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
export const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
