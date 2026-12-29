import * as THREE from "three";
import type { CharacterId } from "../characterBus";
import type { Expr } from "./expr";
import { furGrain, paintTexture, rampColors, type PaintFn } from "./paint";
import { clamp, frontNormal, frontPoint, lerp, onSurfDir, smoothstep, surfGeometry, type Surf } from "./surface";

/**
 * One character, built in code from a short description (see species.ts).
 *
 * The head and snout are soft: every frame their skin is moved by the
 * face (the jaw drops, lips purse forward, cheeks puff and lift, the brow
 * and nose wrinkle). The mouth is a dark opening laid on that same skin,
 * with teeth and tongue showing only inside it. Eyes have real lids that
 * blink, squint and widen; eyeballs look where the person looks. Ears,
 * manes and antennas swing with the head on springs.
 *
 * Coordinates: the head is about 1 unit across its radius, the character
 * faces +z (toward the camera), +x is the character's own left (the right
 * of the screen).
 */

const LIGHT_LASH = new THREE.Color(0xb9b4ae);
export type Mat = "fur" | "skin" | "plastic" | "metal" | "bone" | "glow" | "feather" | "ghost";

export interface PartSpec {
  color: number;
  center: [number, number, number];
  size: [number, number, number];
  /** 2 = round, higher = boxier. */
  exp?: number;
  /** Reshape the unit surface. On a muzzle, only push points in/out (z): moving them up/down or sideways
   *  puts the lips off the line the jaw opens from. Use `exp` for a pointier snout. */
  shape?: (p: THREE.Vector3) => void;
  paint?: PaintFn;
  mat?: Mat;
  /** Material settings on top of the kind's (e.g. less sheen so dark patches stay dark). */
  matParams?: Partial<THREE.MeshPhysicalMaterialParameters>;
  mottle?: number;
}
export interface EyeSpec {
  x: number;
  y: number;
  size: number;
  /** How far the eyeball sinks into the head, as a share of its size. */
  depth?: number;
  iris: number;
  /** 0..1: how much of the eye's front the iris covers. */
  irisSize?: number;
  pupil?: number;
  /** Share of the iris that is pupil. */
  pupilSize?: number;
  sclera?: number;
  lid: number;
  /** Lid colour of the +x eye when it differs (an eye patch). */
  lidP?: number;
  lidMat?: Mat;
  /** Lash line colour (null for none). */
  lash?: number | null;
  /** How open the eyes rest, 0.3..0.98. */
  open?: number;
  /** How high the lower lid rests (0.4 = high, 0.95 = out of sight). */
  lower?: number;
  tilt?: number;
  scale?: [number, number, number];
  /** The iris glows (robots, ghosts). */
  glow?: boolean;
  catchlight?: boolean;
}
export interface BrowSpec { color: number; x: number; y: number; w: number; h: number; tilt?: number; mat?: Mat }
export interface NoseSpec {
  kind: "button" | "snout" | "nostrils" | "bead";
  color: number;
  y: number;
  size: number;
  /** For snouts: the nostrils' colour. */
  hole?: number;
  mat?: Mat;
  on?: "muzzle" | "head";
}
export interface MouthSpec {
  y: number;
  /** Half the width of the mouth. */
  width: number;
  x?: number;
  on?: "muzzle" | "head";
  /** How far the jaw drops when wide open. */
  drop?: number;
  /** How much the mouth smiles at rest. */
  smile?: number;
  inside?: number;
  tongue?: number | null;
  teeth?: "none" | "top" | "both" | "sharp" | "buck" | "grille";
  teethColor?: number;
  beak?: { color: number; length: number; width: number };
}
export interface EarSpec {
  kind: "round" | "pointy" | "floppy" | "long" | "side";
  color: number;
  inner?: number;
  tip?: number;
  /** Where on the head (direction from its middle, for the +x ear). */
  dir: [number, number, number];
  size: number;
  /** Lean outward (radians). */
  spread?: number;
  /** Lean back (radians). */
  lean?: number;
  /** Turn toward the front (radians). */
  turn?: number;
  mat?: Mat;
  /** Spring stiffness: lower swings more. */
  stiff?: number;
  inset?: number;
}
export interface WhiskerSpec { color: number; x: number; y: number; length: number; count?: number }
export interface Spec {
  id: CharacterId;
  head: PartSpec;
  muzzle?: PartSpec;
  eyes: EyeSpec;
  brows?: BrowSpec;
  nose?: NoseSpec;
  mouth: MouthSpec;
  ears?: EarSpec;
  whiskers?: WhiskerSpec;
  extras?: Array<(rig: Rig) => void>;
}

export interface Tick {
  t: number;
  dt: number;
  e: Expr;
  /** How fast the head turns (rad/s): x = nod, y = turn, z = tilt. */
  spin: THREE.Vector3;
}

const surfOf = (p: PartSpec): Surf => ({
  c: new THREE.Vector3(...p.center),
  r: new THREE.Vector3(...p.size),
  e: p.exp ?? 2,
  shape: p.shape,
});

function lighten(hex: number, k: number): THREE.Color {
  return new THREE.Color(hex).lerp(new THREE.Color(0xffffff), k);
}

/** Damped spring on one number (for ears, manes, antennas). */
export class Spring {
  v = 0;
  x = 0;
  constructor(public k = 140, public damp = 0.32) {}
  step(target: number, dt: number): number {
    const c = 2 * Math.sqrt(this.k) * this.damp;
    // Small sub-steps keep it steady when a frame is slow.
    let left = Math.min(dt, 0.1);
    while (left > 0) {
      const h = Math.min(left, 1 / 120);
      const a = this.k * (target - this.x) - c * this.v;
      this.v += a * h;
      this.x += this.v * h;
      left -= h;
    }
    return this.x;
  }
}

export class Rig {
  /** The neck: turns with the person's head. */
  readonly root = new THREE.Group();
  readonly head = new THREE.Group();
  readonly spec: Spec;
  readonly headSurf: Surf;
  readonly muzzleSurf: Surf | null;
  readonly mouthSurf: Surf;
  readonly materials: THREE.Material[] = [];

  private deformables: Array<{ geo: THREE.BufferGeometry; rest: Float32Array }> = [];
  private anchors: Array<{ obj: THREE.Object3D; rest: THREE.Vector3; base: THREE.Vector3 }> = [];
  private updaters: Array<(k: Tick) => void> = [];
  private disposables: Array<{ dispose(): void }> = [];

  // Mouth, worked out each frame.
  private readonly NU = 25;
  private mx = new Float32Array(25);
  private uy = new Float32Array(25);
  private ly = new Float32Array(25);
  private cx = 0;
  private cy = 0;
  private halfW = 0.2;
  private th = 0.01;
  private drop = 0;
  private jawHalf = 0.3;
  private jawShiftX = 0;
  private jawFwd = 0;
  private jawAngle = 0;
  private hingeY = 0;
  private hingeZ = 0;
  private mouthZ = 0.9;
  // Soft-skin bumps, worked out each frame.
  private pucker = 0;
  private puff = 0;
  private smileP = 0;
  private smileN = 0;
  private sneerP = 0;
  private sneerN = 0;
  private liftP = 0;
  private liftN = 0;
  private cheekX = 0.45;
  private cheekY = -0.2;
  private browX = 0.35;
  private browY = 0.35;
  private noseY = -0.1;

  private interior: THREE.Mesh | null = null;
  private rings = 5;
  private tongue: THREE.Object3D | null = null;
  /** Teeth and tongue: hidden while the lips are together. */
  private showWhenOpen: THREE.Object3D[] = [];
  private tongueRest = new THREE.Vector3();

  constructor(spec: Spec) {
    this.spec = spec;
    this.root.add(this.head);
    this.root.position.set(0, -0.85, 0);
    this.head.position.set(0, 0.85, 0);

    this.headSurf = surfOf(spec.head);
    this.muzzleSurf = spec.muzzle ? surfOf(spec.muzzle) : null;
    this.mouthSurf = spec.mouth.on === "head" || !this.muzzleSurf ? this.headSurf : this.muzzleSurf;

    this.cheekX = Math.max(spec.eyes.x * 0.95, spec.mouth.width + 0.14);
    // Between eyes and mouth, but never on the eyes (birds and the octopus have high mouths).
    this.cheekY = Math.min((spec.eyes.y + spec.mouth.y) / 2 - 0.04, spec.eyes.y - 1.5 * spec.eyes.size);
    this.browX = spec.eyes.x;
    this.browY = spec.eyes.y + spec.eyes.size * 1.5;
    this.noseY = spec.nose?.y ?? spec.mouth.y + 0.15;
    this.mouthZ = frontPoint(this.mouthSurf, spec.mouth.x ?? 0, spec.mouth.y).z;
    this.hingeY = spec.mouth.y + 0.12;
    this.hingeZ = this.mouthZ - 1.0;

    this.addSoftPart(spec.head, this.headSurf, 80, 60);
    if (spec.muzzle && this.muzzleSurf) this.addSoftPart(spec.muzzle, this.muzzleSurf, 56, 40, 256, 128);
    this.buildEyes();
    if (spec.brows) this.buildBrows(spec.brows);
    if (spec.nose) this.buildNose(spec.nose);
    if (spec.mouth.beak) this.buildBeak(spec.mouth);
    else this.buildMouth(spec.mouth);
    if (spec.ears) this.buildEars(spec.ears);
    if (spec.whiskers) this.buildWhiskers(spec.whiskers);
    for (const extra of spec.extras ?? []) extra(this);
  }

  // ── Helpers for building (also used by species extras) ────────────────
  mat(kind: Mat, color: number, map?: THREE.Texture | null, extra: Partial<THREE.MeshPhysicalMaterialParameters> = {}): THREE.MeshPhysicalMaterial {
    const base: THREE.MeshPhysicalMaterialParameters = { color: map ? 0xffffff : color, map: map ?? null };
    let m: THREE.MeshPhysicalMaterial;
    switch (kind) {
      case "fur":
        m = new THREE.MeshPhysicalMaterial({ ...base, roughness: 0.8, sheen: 1, sheenRoughness: 0.42, sheenColor: lighten(color, 0.45), bumpMap: furGrain(), bumpScale: 0.6 });
        break;
      case "feather":
        m = new THREE.MeshPhysicalMaterial({ ...base, roughness: 0.7, sheen: 0.6, sheenRoughness: 0.5, sheenColor: lighten(color, 0.5), bumpMap: furGrain(), bumpScale: 0.3 });
        break;
      case "skin":
        m = new THREE.MeshPhysicalMaterial({ ...base, roughness: 0.48, clearcoat: 0.25, clearcoatRoughness: 0.4, sheen: 0.35, sheenRoughness: 0.6, sheenColor: lighten(color, 0.5) });
        break;
      case "plastic":
        m = new THREE.MeshPhysicalMaterial({ ...base, roughness: 0.3, clearcoat: 0.8, clearcoatRoughness: 0.15 });
        break;
      case "metal":
        m = new THREE.MeshPhysicalMaterial({ ...base, metalness: 0.65, roughness: 0.3, clearcoat: 0.5, clearcoatRoughness: 0.2 });
        break;
      case "bone":
        m = new THREE.MeshPhysicalMaterial({ ...base, roughness: 0.6, clearcoat: 0.15, sheen: 0.2, sheenColor: new THREE.Color(0xffffff) });
        break;
      case "glow":
        m = new THREE.MeshPhysicalMaterial({ ...base, emissive: new THREE.Color(color), emissiveIntensity: 0.9, roughness: 0.35 });
        break;
      case "ghost":
        m = new THREE.MeshPhysicalMaterial({ ...base, roughness: 0.35, clearcoat: 0.6, clearcoatRoughness: 0.3, emissive: new THREE.Color(color).multiplyScalar(0.22), sheen: 0.6, sheenColor: new THREE.Color(0xdfe9ff) });
        break;
    }
    m.setValues(extra);
    this.materials.push(m);
    return m;
  }

  /** Keep `obj` fixed to the skin at `rest` (head coordinates): it follows jaw drops, puffs and so on. */
  anchor(obj: THREE.Object3D, rest: THREE.Vector3): void {
    this.anchors.push({ obj, rest: rest.clone(), base: obj.position.clone() });
  }
  onTick(fn: (k: Tick) => void): void { this.updaters.push(fn); }
  track<T extends { dispose(): void }>(d: T): T { this.disposables.push(d); return d; }
  /** The front of the head (or snout, where it sticks out further) at (x, y). */
  frontAt(x: number, y: number, out = new THREE.Vector3()): THREE.Vector3 {
    frontPoint(this.headSurf, x, y, out);
    if (this.muzzleSurf) {
      const m = frontPoint(this.muzzleSurf, x, y, new THREE.Vector3());
      const X = (x - this.muzzleSurf.c.x) / this.muzzleSurf.r.x, Y = (y - this.muzzleSurf.c.y) / this.muzzleSurf.r.y;
      if (X * X + Y * Y < 0.95 && m.z > out.z) out.copy(m);
    }
    return out;
  }
  /** A point of the head's skin in direction `d` from its middle. */
  headDir(d: THREE.Vector3, out = new THREE.Vector3()): THREE.Vector3 {
    return onSurfDir(this.headSurf, d.clone().normalize(), out);
  }
  /** Another soft part (moves with the face like the head and snout), e.g. a beak base or a chin. */
  softPart(p: PartSpec, wSeg = 48, hSeg = 32): THREE.Mesh {
    return this.addSoftPart(p, surfOf(p), wSeg, hSeg, 256, 128);
  }
  /** A soft part (moves with the face) from a description. */
  addSoftPart(p: PartSpec, s: Surf, wSeg: number, hSeg: number, texW = 512, texH = 256): THREE.Mesh {
    const geo = surfGeometry(s, wSeg, hSeg);
    const tex = this.track(paintTexture(s, p.color, p.paint, p.mottle ?? 0.05, texW, texH));
    const mesh = new THREE.Mesh(geo, this.mat(p.mat ?? "fur", p.color, tex, p.matParams));
    this.head.add(mesh);
    this.deformables.push({ geo, rest: Float32Array.from((geo.attributes.position as THREE.BufferAttribute).array as Float32Array) });
    this.track(geo);
    return mesh;
  }

  // ── The face moving the skin ──────────────────────────────────────────
  /** Where the upper lip is at x (the line the jaw opens from). */
  private lineY(x: number): number {
    const u = (x - this.cx) / this.halfW;
    if (u <= -1) return this.uy[0];
    if (u >= 1) return this.uy[this.NU - 1];
    const f = (u + 1) / 2 * (this.NU - 1);
    const i = Math.floor(f), k = f - i;
    return this.uy[i] * (1 - k) + this.uy[Math.min(this.NU - 1, i + 1)] * k;
  }

  /** Moves a resting skin point to where the face puts it now. */
  deform(x: number, y: number, z: number, out: THREE.Vector3): THREE.Vector3 {
    let ox = x, oy = y, oz = z;
    const front = smoothstep(-0.15, 0.45, z);
    if (front > 0) {
      // The jaw: everything below the upper lip swings down on a hinge behind the mouth.
      if (this.drop > 0.0005 || this.jawShiftX !== 0 || this.jawFwd > 0) {
        const line = this.lineY(x);
        const below = line - y;
        if (below > 0) {
          const ax = Math.abs(x - this.cx);
          const band = this.th + Math.max(0, ax - this.halfW) * 1.4 + 0.004;
          const w = smoothstep(0, band, below) * (1 - smoothstep(this.jawHalf * 0.6, this.jawHalf * 1.5, ax))
            * smoothstep(this.hingeZ - 0.05, this.hingeZ + 0.4, z);
          if (w > 0) {
            const a = this.jawAngle * w;
            const dy = y - this.hingeY, dz = z - this.hingeZ;
            const ca = Math.cos(a), sa = Math.sin(a);
            oy = this.hingeY + dy * ca - dz * sa;
            oz = this.hingeZ + dy * sa + dz * ca;
            ox += this.jawShiftX * w;
            oz += this.jawFwd * w;
          }
        }
      }
      // Lips pushed forward (kiss, "oo").
      if (this.pucker > 0.001) {
        const dx = x - this.cx, dy = y - this.cy;
        const g = Math.exp(-(dx * dx + dy * dy) / 0.045) * front;
        oz += this.pucker * 0.13 * g;
        ox -= dx * this.pucker * 0.35 * g;
      }
      // Cheeks: puff out, lift with a smile.
      for (let s = -1; s <= 1; s += 2) {
        const dx = x - s * this.cheekX, dy = y - this.cheekY;
        const g = Math.exp(-(dx * dx + dy * dy) / 0.09) * front;
        if (g < 0.002) continue;
        if (this.puff > 0.001) {
          const len = Math.hypot(x, y - this.cheekY, z) || 1;
          const k = this.puff * 0.2 * g;
          ox += (x / len) * k; oy += ((y - this.cheekY) / len) * k * 0.4; oz += (z / len) * k;
        }
        const smile = s > 0 ? this.smileP : this.smileN;
        if (smile > 0.001) { oy += smile * 0.05 * g; oz += smile * 0.025 * g; }
      }
      // Nose wrinkle and brow lift.
      for (let s = -1; s <= 1; s += 2) {
        const sneer = s > 0 ? this.sneerP : this.sneerN;
        if (sneer > 0.001) {
          const dx = x - s * 0.1, dy = y - this.noseY;
          oy += sneer * 0.045 * Math.exp(-(dx * dx + dy * dy) / 0.03) * front;
        }
        const lift = s > 0 ? this.liftP : this.liftN;
        if (lift !== 0) {
          const dx = x - s * this.browX, dy = y - this.browY;
          oy += lift * 0.07 * Math.exp(-(dx * dx + dy * dy) / 0.05) * front;
        }
      }
    }
    return out.set(ox, oy, oz);
  }

  private prepare(e: Expr): void {
    const m = this.spec.mouth;
    const hw0 = m.width;
    const smile = (e.smileP + e.smileN) / 2;
    const stretch = (e.stretchP + e.stretchN) / 2;
    const press = (e.pressP + e.pressN) / 2;
    const roll = (e.rollUpper + e.rollLower) / 2;
    const round = clamp(e.funnel * 1.1 + e.pucker * 0.55, 0, 1);
    this.halfW = hw0 * clamp(1 + 0.25 * stretch + 0.14 * smile - 0.42 * e.pucker - 0.32 * e.funnel, 0.4, 1.5);
    this.cx = (m.x ?? 0) + e.mouthShift * 0.25 * hw0;
    this.cy = m.y;
    // Each character's own resting smile gives way as a frown grows, so a
    // frown turns the corners down on every face (Rick's Build 52 review:
    // "the mouth smiles but doesn't frown").
    const rest = (m.smile ?? 0.2) * 0.28;
    const cornerP = hw0 * (rest * (1 - e.frownP) + 0.5 * e.smileP - 0.62 * e.frownP - 0.1 * e.stretchP + 0.05 * e.dimpleP - 0.08 * e.shrugLower);
    const cornerN = hw0 * (rest * (1 - e.frownN) + 0.5 * e.smileN - 0.62 * e.frownN - 0.1 * e.stretchN + 0.05 * e.dimpleN - 0.08 * e.shrugLower);
    this.th = hw0 * 0.07 * (1 - 0.5 * press - 0.4 * roll);
    const liftP = hw0 * (0.32 * e.upperUpP + 0.12 * e.sneerP + 0.08 * e.shrugUpper - 0.06 * e.rollUpper);
    const liftN = hw0 * (0.32 * e.upperUpN + 0.12 * e.sneerN + 0.08 * e.shrugUpper - 0.06 * e.rollUpper);
    const lowP = hw0 * (0.34 * e.lowerDownP - 0.14 * e.shrugLower);
    const lowN = hw0 * (0.34 * e.lowerDownN - 0.14 * e.shrugLower);
    const oH = hw0 * (0.1 + 0.32 * e.funnel + 0.08 * e.pucker);
    for (let k = 0; k < this.NU; k++) {
      const u = -1 + (2 * k) / (this.NU - 1);
      const t = (u + 1) / 2;
      const c = (u < 0 ? cornerN : cornerP) * u * u;
      const bell = 1 - u * u;
      const lift = lerp(liftN, liftP, t);
      const low = lerp(lowN, lowP, t);
      const baseU = this.cy + c + lift * bell;
      const baseL = this.cy + c - this.th * Math.pow(bell, 0.6) - low * bell;
      const sq = Math.sqrt(Math.max(0, bell));
      const oU = this.cy + oH * sq;
      const oL = this.cy - oH * 0.75 * sq;
      this.mx[k] = this.cx + u * this.halfW;
      this.uy[k] = lerp(baseU, oU, round);
      this.ly[k] = Math.min(lerp(baseL, oL, round), this.uy[k] - 0.0005);
    }
    this.drop = (m.drop ?? 0.3) * e.open * (1 - 0.85 * e.close) + (m.drop ?? 0.3) * 0.25 * e.funnel;
    this.jawHalf = Math.max(this.halfW, hw0) * 1.2;
    this.jawAngle = this.drop / (this.mouthZ - this.hingeZ);
    this.jawShiftX = e.jawShift * 0.08;
    this.jawFwd = e.jawForward * 0.05;
    this.pucker = Math.max(e.pucker, e.funnel * 0.6);
    this.puff = e.puff;
    this.smileP = Math.max(e.smileP, e.cheekP * 0.8);
    this.smileN = Math.max(e.smileN, e.cheekN * 0.8);
    this.sneerP = e.sneerP;
    this.sneerN = e.sneerN;
    this.liftP = e.browInner * 0.6 + e.browOuterP * 0.6 - e.browDownP * 0.8;
    this.liftN = e.browInner * 0.6 + e.browOuterN * 0.6 - e.browDownN * 0.8;
  }

  private moveSkin(): void {
    const v = new THREE.Vector3();
    for (const d of this.deformables) {
      const pos = d.geo.attributes.position as THREE.BufferAttribute;
      const arr = pos.array as Float32Array;
      const rest = d.rest;
      for (let i = 0; i < rest.length; i += 3) {
        this.deform(rest[i], rest[i + 1], rest[i + 2], v);
        arr[i] = v.x; arr[i + 1] = v.y; arr[i + 2] = v.z;
      }
      pos.needsUpdate = true;
      d.geo.computeVertexNormals();
    }
    for (const a of this.anchors) {
      this.deform(a.rest.x, a.rest.y, a.rest.z, v);
      a.obj.position.set(a.base.x + v.x - a.rest.x, a.base.y + v.y - a.rest.y, a.base.z + v.z - a.rest.z);
    }
  }

  // ── Eyes ──────────────────────────────────────────────────────────────
  private eyes: Array<{
    side: number; ball: THREE.Group; upper: THREE.Mesh; lower: THREE.Mesh; open: number; lower0: number;
    flat: THREE.Group; shines: THREE.Mesh[]; lash: THREE.Mesh | null; lightLash: boolean; lashColor: THREE.Color; depth: number;
  }> = [];

  private buildEyes(): void {
    const es = this.spec.eyes;
    const R = es.size;
    const sclera = this.mat("plastic", es.sclera ?? 0xffffff, null, { roughness: 0.12, clearcoat: 1, clearcoatRoughness: 0.04 });
    let irisMat: THREE.Material;
    if (es.glow) {
      irisMat = new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false });
      this.materials.push(irisMat);
    } else irisMat = this.mat("plastic", 0xffffff, null, { vertexColors: true, roughness: 0.15, clearcoat: 1, clearcoatRoughness: 0.03 });
    // Lids carry their colour in vertex colours, so tint the sheen by hand: a white sheen made shut lids look like glass.
    const lidMatFor = (color: number) => this.mat(es.lidMat ?? "fur", 0xffffff, null, {
      vertexColors: true, sheen: 0.5, sheenColor: lighten(color, 0.25), roughness: 0.85, clearcoat: 0,
    });
    const lidMatN = lidMatFor(es.lid);
    const lidMatP = es.lidP !== undefined ? lidMatFor(es.lidP) : lidMatN;
    const shine = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false });
    this.materials.push(shine);

    const irisSize = clamp(es.irisSize ?? 0.6, 0, 0.98);
    const irisAngle = Math.asin(irisSize) * 1.05;
    const pupilT = es.pupilSize ?? 0.5;
    const ball = this.track(new THREE.SphereGeometry(R, 40, 28));
    const iris = this.track(new THREE.SphereGeometry(R * 1.004, 48, 24, 0, Math.PI * 2, 0, irisAngle));
    iris.rotateX(Math.PI / 2);
    {
      const col = new THREE.Color();
      const pos = iris.attributes.position as THREE.BufferAttribute;
      const colors = new Float32Array(pos.count * 3);
      const irisHex = es.iris, pupilHex = es.pupil ?? 0x0b0b12;
      const dark = new THREE.Color(irisHex).multiplyScalar(0.45).getHex();
      const light = lighten(irisHex, 0.25).getHex();
      for (let i = 0; i < pos.count; i++) {
        const z = pos.getZ(i) / (R * 1.004);
        const t = Math.acos(clamp(z, -1, 1)) / irisAngle;
        rampColors([[0, pupilHex], [pupilT * 0.92, pupilHex], [pupilT * 1.05, dark], [pupilT + (1 - pupilT) * 0.45, light], [0.86, irisHex], [1, dark]], t, col);
        colors[i * 3] = col.r; colors[i * 3 + 1] = col.g; colors[i * 3 + 2] = col.b;
      }
      iris.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    }
    const lidGeo = (top: boolean, color: number) => {
      const g = new THREE.SphereGeometry(R * 1.06, 40, 14, 0, Math.PI * 2, top ? 0 : Math.PI / 2, Math.PI / 2);
      const pos = g.attributes.position as THREE.BufferAttribute;
      const colors = new Float32Array(pos.count * 3);
      const lid = new THREE.Color(color), rim = new THREE.Color(color).multiplyScalar(0.12);
      const col = new THREE.Color();
      for (let i = 0; i < pos.count; i++) {
        const y = Math.abs(pos.getY(i)) / (R * 1.06);
        col.copy(rim).lerp(lid, smoothstep(0.03, 0.2, y));
        colors[i * 3] = col.r; colors[i * 3 + 1] = col.g; colors[i * 3 + 2] = col.b;
      }
      g.setAttribute("color", new THREE.BufferAttribute(colors, 3));
      return this.track(g);
    };
    const lidGeos = (color: number) => ({ upper: lidGeo(true, color), lower: lidGeo(false, color) });
    const lidsN = lidGeos(es.lid);
    const lidsP = es.lidP !== undefined ? lidGeos(es.lidP) : lidsN;
    // A lash line along the upper lid's edge: eyeliner when open, a curve when shut.
    const lashGeo = es.lash === null ? null : this.track(new THREE.TorusGeometry(R * 1.065, R * 0.05, 6, 32, Math.PI));
    lashGeo?.rotateX(Math.PI / 2);
    lashGeo?.scale(1, 0.6, 1);
    // On a dark lid (an eye patch) a dark lash vanishes, so there the line turns light as the eye shuts.
    const lashColor = new THREE.Color(es.lash ?? 0x24140e);
    const darkLid = (lid: number) => new THREE.Color(lid).getHSL({ h: 0, s: 0, l: 0 }).l < 0.18;
    const lashMatN = this.mat("plastic", lashColor.getHex(), null, { roughness: 0.5, clearcoat: 0.3 });
    // Separate per eye: a wink recolours one line only.
    const lashMatP = this.mat("plastic", lashColor.getHex(), null, { roughness: 0.5, clearcoat: 0.3 });
    const shineGeo = this.track(new THREE.SphereGeometry(R * 0.17, 16, 10));
    const shineGeo2 = this.track(new THREE.SphereGeometry(R * 0.08, 12, 8));
    const n = new THREE.Vector3(), p = new THREE.Vector3();
    const open = clamp(es.open ?? 0.82, 0.2, 0.98);
    const lower0 = clamp(es.lower ?? 0.78, 0.2, 0.98);
    for (const side of [1, -1]) {
      const socket = new THREE.Group();
      frontPoint(this.headSurf, side * es.x, es.y, p);
      frontNormal(this.headSurf, side * es.x, es.y, n);
      n.lerp(new THREE.Vector3(0, 0, 1), 0.55).normalize();
      socket.position.copy(p).addScaledVector(n, -R * (es.depth ?? 0.5));
      // Ride on the skin, so puffed cheeks push low-set eyes forward instead of swallowing them.
      this.anchor(socket, p);
      socket.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
      socket.rotateZ(side * -(es.tilt ?? 0));
      if (es.scale) socket.scale.set(...es.scale);
      const ballG = new THREE.Group();
      ballG.add(new THREE.Mesh(ball, sclera));
      if (irisSize > 0) ballG.add(new THREE.Mesh(iris, irisMat));
      // Look at the camera at rest, not along the head's curve.
      const toCam = new THREE.Vector3(0, 0, 8).sub(socket.position).applyQuaternion(socket.quaternion.clone().invert());
      toCam.divide(socket.scale);
      ballG.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), toCam.normalize());
      const rest = new THREE.Group();
      rest.quaternion.copy(ballG.quaternion);
      ballG.quaternion.identity();
      rest.add(ballG);
      // Everything in `flat` sinks toward the face as the eye shuts, so a closed eye is a soft lid, not a ball.
      const flat = new THREE.Group();
      socket.add(flat);
      flat.add(rest);
      const shines: THREE.Mesh[] = [];
      if (es.catchlight !== false) {
        const s1 = new THREE.Mesh(shineGeo, shine);
        s1.position.set(-0.34, 0.42, 0.84).normalize().multiplyScalar(R * 1.02);
        s1.scale.set(1, 1, 0.35);
        const s2 = new THREE.Mesh(shineGeo2, shine);
        s2.position.set(0.3, -0.28, 0.9).normalize().multiplyScalar(R * 1.02);
        s2.scale.set(1, 1, 0.35);
        flat.add(s1, s2);
        shines.push(s1, s2);
      }
      const lids = side > 0 ? lidsP : lidsN;
      const lidMat = side > 0 ? lidMatP : lidMatN;
      const upper = new THREE.Mesh(lids.upper, lidMat);
      const lower = new THREE.Mesh(lids.lower, lidMat);
      const lash = lashGeo ? new THREE.Mesh(lashGeo, side > 0 ? lashMatP : lashMatN) : null;
      if (lash) upper.add(lash);
      flat.add(upper, lower);
      this.head.add(socket);
      this.eyes.push({ side, ball: ballG, upper, lower, open, lower0, flat, shines, lash, lightLash: darkLid(side > 0 ? es.lidP ?? es.lid : es.lid), lashColor, depth: es.depth ?? 0.5 });
    }
  }

  private updateEyes(e: Expr): void {
    for (const eye of this.eyes) {
      const P = eye.side > 0;
      const blink = P ? e.blinkP : e.blinkN;
      const squint = P ? e.squintP : e.squintN;
      const wide = P ? e.wideP : e.wideN;
      const cheek = P ? e.cheekP : e.cheekN;
      const smile = P ? e.smileP : e.smileN;
      const down = P ? e.browDownP : e.browDownN;
      const outer = P ? e.browOuterP : e.browOuterN;
      // Lower lid: rises with a squint and a big smile, and in a blink, so shut lids meet near the middle of the eye.
      const raise = clamp(Math.max(squint * 0.5 + cheek * 0.35 + smile * 0.18, blink * 0.36), 0, 0.85);
      const beta = lerp(Math.asin(eye.lower0), -0.12, raise);
      // Upper lid: rests open, opens wider, follows the eyes down, and meets the lower lid in a blink.
      let alpha = -Math.asin(eye.open) - wide * 0.45 - Math.max(0, e.gazeY) * 0.12 + Math.max(0, -e.gazeY) * 0.3
        + down * 0.3 - (e.browInner + outer) * 0.06;
      alpha = Math.max(alpha, -1.45);
      alpha = lerp(alpha, beta + 0.05, clamp(squint * 0.22, 0, 1));
      alpha = lerp(alpha, beta + 0.05, clamp(blink * 1.08, 0, 1));
      if (alpha > beta + 0.05) alpha = beta + 0.05;
      eye.upper.rotation.x = alpha;
      eye.lower.rotation.x = beta;
      // Shut (lids meeting): press the eye toward the face until only a gentle lid bump is left.
      const shut = 1 - smoothstep(-0.05, 0.45, beta - alpha);
      const sinkTo = clamp(eye.depth + 0.22, 0.45, 0.9);
      eye.flat.scale.z = lerp(1, sinkTo / 1.06, shut);
      for (const s of eye.shines) s.visible = shut < 0.5;
      // A shut eye reads as a bold lash curve, clear from across the room.
      if (eye.lash) {
        eye.lash.scale.set(1 + shut * 0.06, 1 + shut * 4.4, 1 + shut * 0.14);
        if (eye.lightLash) (eye.lash.material as THREE.MeshPhysicalMaterial).color.copy(eye.lashColor).lerp(LIGHT_LASH, shut);
      }
      eye.ball.rotation.set(-e.gazeY * 0.42, e.gazeX * 0.5, 0);
    }
  }

  // ── Brows ─────────────────────────────────────────────────────────────
  private brows: Array<{ side: number; mesh: THREE.Mesh }> = [];
  private buildBrows(b: BrowSpec): void {
    const geo = this.track(new THREE.CapsuleGeometry(b.h / 2, Math.max(0.001, b.w - b.h), 6, 16));
    geo.rotateZ(Math.PI / 2);
    geo.scale(1, 1, 0.5);
    const m = this.mat(b.mat ?? "fur", b.color);
    for (const side of [1, -1]) {
      const mesh = new THREE.Mesh(geo, m);
      this.head.add(mesh);
      this.brows.push({ side, mesh });
    }
  }
  private updateBrows(e: Expr): void {
    const b = this.spec.brows;
    if (!b) return;
    const n = new THREE.Vector3(), p = new THREE.Vector3();
    for (const br of this.brows) {
      const P = br.side > 0;
      const outer = P ? e.browOuterP : e.browOuterN;
      const down = P ? e.browDownP : e.browDownN;
      const lift = e.browInner * 0.55 + outer * 0.5 - down * 0.65;
      const x = br.side * b.x, y = b.y + lift * 0.12;
      frontPoint(this.headSurf, x, y, p);
      frontNormal(this.headSurf, x, y, n);
      br.mesh.position.copy(p).addScaledVector(n, b.h * 0.1);
      br.mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
      // Inner end up when worried, down when cross.
      const tilt = (b.tilt ?? 0) + 0.42 * e.browInner - 0.32 * outer - 0.5 * down;
      br.mesh.rotateZ(-br.side * tilt);
    }
  }

  // ── Nose ──────────────────────────────────────────────────────────────
  private buildNose(ns: NoseSpec): void {
    const surf = ns.on === "head" || !this.muzzleSurf ? this.headSurf : this.muzzleSurf;
    const p = frontPoint(surf, 0, ns.y), n = frontNormal(surf, 0, ns.y);
    const s = ns.size;
    const group = new THREE.Group();
    const dark = this.mat("plastic", ns.hole ?? 0x2a1515, null, { roughness: 0.5, clearcoat: 0.2 });
    if (ns.kind === "button" || ns.kind === "bead") {
      const g = this.track(new THREE.SphereGeometry(1, 32, 20));
      if (ns.kind === "button") {
        // A soft rounded triangle, wider at the top.
        const pos = g.attributes.position as THREE.BufferAttribute;
        for (let i = 0; i < pos.count; i++) {
          const y = pos.getY(i);
          pos.setX(i, pos.getX(i) * (1 + 0.32 * y));
        }
        g.scale(s * 1.25, s * 0.82, s * 0.72);
      } else g.scale(s, s, s * 0.85);
      g.computeVertexNormals();
      const nm = this.mat(ns.mat ?? "plastic", ns.color, null, { roughness: 0.25, clearcoat: 1, clearcoatRoughness: 0.1 });
      group.add(new THREE.Mesh(g, nm));
      group.position.copy(p).addScaledVector(n, s * 0.25);
    } else if (ns.kind === "snout") {
      const g = this.track(new THREE.CylinderGeometry(s, s * 1.05, s * 0.7, 40, 1));
      g.rotateX(Math.PI / 2);
      const pos = g.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < pos.count; i++) pos.setY(i, pos.getY(i) * 0.78);
      g.computeVertexNormals();
      const cap = this.track(new THREE.SphereGeometry(1, 32, 16, 0, Math.PI * 2, 0, Math.PI / 2));
      cap.rotateX(Math.PI / 2);
      cap.scale(s, s * 0.78, s * 0.22);
      cap.translate(0, 0, s * 0.35);
      const nm = this.mat(ns.mat ?? "skin", ns.color);
      group.add(new THREE.Mesh(g, nm), new THREE.Mesh(cap, nm));
      const hole = this.track(new THREE.SphereGeometry(1, 16, 12));
      hole.scale(s * 0.17, s * 0.27, s * 0.08);
      for (const side of [1, -1]) {
        const h = new THREE.Mesh(hole, dark);
        h.position.set(side * s * 0.36, 0, s * 0.56);
        group.add(h);
      }
      group.position.copy(p).addScaledVector(n, s * 0.12);
    } else {
      const hole = this.track(new THREE.SphereGeometry(1, 16, 12));
      hole.scale(s * 0.55, s * 0.32, s * 0.25);
      for (const side of [1, -1]) {
        const h = new THREE.Mesh(hole, dark);
        const q = frontPoint(surf, side * s * 1.3, ns.y);
        h.position.copy(q).sub(p);
        h.rotation.z = side * 0.5;
        group.add(h);
      }
      group.position.copy(p);
    }
    if (ns.kind !== "nostrils") group.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n.clone().lerp(new THREE.Vector3(0, 0, 1), 0.5).normalize());
    this.head.add(group);
    this.anchor(group, p);
    // A sneer lifts and widens it a little.
    const base = group.scale.clone();
    this.onTick(({ e }) => {
      const sneer = (e.sneerP + e.sneerN) / 2;
      group.scale.set(base.x * (1 + sneer * 0.12), base.y * (1 - sneer * 0.06), base.z);
    });
  }

  // ── Mouth ─────────────────────────────────────────────────────────────
  private buildMouth(m: MouthSpec): void {
    const N = this.NU * 2 - 2;
    const K = this.rings;
    const count = 1 + N * K;
    const geo = this.track(new THREE.BufferGeometry());
    geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(count * 3), 3));
    const colors = new Float32Array(count * 3);
    const deep = new THREE.Color(m.inside ?? 0x3a0d14).multiplyScalar(0.35), edge = new THREE.Color(m.inside ?? 0x3a0d14);
    const col = new THREE.Color();
    for (let i = 0; i < count; i++) {
      const ring = i === 0 ? 0 : Math.floor((i - 1) / N) + 1;
      col.copy(deep).lerp(edge, Math.pow(ring / K, 2));
      colors[i * 3] = col.r; colors[i * 3 + 1] = col.g; colors[i * 3 + 2] = col.b;
    }
    geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    const idx: number[] = [];
    for (let j = 0; j < N; j++) idx.push(0, 1 + j, 1 + ((j + 1) % N));
    for (let k = 1; k < K; k++) {
      for (let j = 0; j < N; j++) {
        const a = 1 + (k - 1) * N + j, b = 1 + (k - 1) * N + ((j + 1) % N);
        const c = 1 + k * N + j, d = 1 + k * N + ((j + 1) % N);
        idx.push(a, c, d, a, d, b);
      }
    }
    geo.setIndex(idx);
    const inner = new THREE.MeshBasicMaterial({
      vertexColors: true, side: THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4,
      stencilWrite: true, stencilRef: 1, stencilFunc: THREE.AlwaysStencilFunc, stencilZPass: THREE.ReplaceStencilOp,
    });
    this.materials.push(inner);
    const mesh = new THREE.Mesh(geo, inner);
    mesh.renderOrder = 1;
    mesh.frustumCulled = false;
    this.head.add(mesh);
    this.interior = mesh;

    // Teeth and tongue: drawn only inside the opening, whatever is in front.
    const clip: Partial<THREE.MeshPhysicalMaterialParameters> = {
      stencilWrite: true, stencilRef: 1, stencilFunc: THREE.EqualStencilFunc,
      stencilFail: THREE.KeepStencilOp, stencilZFail: THREE.KeepStencilOp, stencilZPass: THREE.KeepStencilOp,
      depthTest: false, depthWrite: false,
    };
    const hw = m.width;
    const at = (x: number, y: number, inset: number) => {
      const p = frontPoint(this.mouthSurf, x, y);
      const n = frontNormal(this.mouthSurf, x, y);
      return { p, pos: p.clone().addScaledVector(n, -inset), n };
    };
    if (m.tongue !== null) {
      const g = this.track(new THREE.SphereGeometry(1, 32, 18));
      g.scale(hw * 0.72, hw * 0.2, hw * 0.55);
      const t = new THREE.Mesh(g, this.mat("skin", m.tongue ?? 0xe0607a, null, { ...clip, clearcoat: 0.6, roughness: 0.35 }));
      t.renderOrder = 2;
      const a = at(m.x ?? 0, m.y - hw * 0.12, hw * 0.3);
      t.position.copy(a.pos);
      this.head.add(t);
      this.anchor(t, frontPoint(this.mouthSurf, m.x ?? 0, m.y - hw * 0.16));
      this.tongue = t;
      this.showWhenOpen.push(t);
      this.tongueRest.copy(t.position);
      this.buildTongueOut(m);
    }
    const teethMat = this.mat("plastic", m.teethColor ?? 0xfbf7ef, null, { ...clip, roughness: 0.25 });
    const glowTeeth = m.teeth === "grille";
    if (m.teeth === "top" || m.teeth === "both" || glowTeeth) {
      const g = this.track(new THREE.CapsuleGeometry(hw * 0.12, hw * 1.25, 6, 16));
      g.rotateZ(Math.PI / 2);
      g.scale(1, 1, 0.5);
      const mat = glowTeeth ? this.mat("glow", m.teethColor ?? 0x7cf5ff, null, clip) : teethMat;
      const top = new THREE.Mesh(g, mat);
      top.renderOrder = 3;
      this.showWhenOpen.push(top);
      const a = at(m.x ?? 0, m.y + hw * 0.06, hw * 0.08);
      top.position.copy(a.pos);
      this.head.add(top);
      this.anchor(top, a.p.clone().setY(m.y + hw * 0.08));
      if (m.teeth === "both" || glowTeeth) {
        const bottom = new THREE.Mesh(g, mat);
        bottom.renderOrder = 3;
        this.showWhenOpen.push(bottom);
        const b = at(m.x ?? 0, m.y - hw * 0.12, hw * 0.08);
        bottom.position.copy(b.pos);
        this.head.add(bottom);
        this.anchor(bottom, b.p.clone().setY(m.y - hw * 0.2));
      }
    } else if (m.teeth === "sharp") {
      const cone = this.track(new THREE.ConeGeometry(hw * 0.1, hw * 0.26, 12));
      const coneUp = this.track(cone.clone());
      cone.rotateX(Math.PI); // points down
      for (let i = -3; i <= 3; i++) {
        const u = i / 3.6;
        const x = (m.x ?? 0) + u * hw * 0.92;
        const up = new THREE.Mesh(cone, teethMat);
        up.renderOrder = 3;
        this.showWhenOpen.push(up);
        const a = at(x, m.y + hw * 0.02 + Math.abs(u) * hw * 0.1, hw * 0.05);
        up.position.copy(a.pos).add(new THREE.Vector3(0, -hw * 0.1, 0));
        this.head.add(up);
        this.anchor(up, a.p.clone().setY(m.y + hw * 0.1));
        if (Math.abs(i) <= 2) {
          const dn = new THREE.Mesh(coneUp, teethMat);
          dn.renderOrder = 3;
          this.showWhenOpen.push(dn);
          const b = at(x + hw * 0.12, m.y - hw * 0.1, hw * 0.05);
          dn.position.copy(b.pos).add(new THREE.Vector3(0, hw * 0.06, 0));
          this.head.add(dn);
          this.anchor(dn, b.p.clone().setY(m.y - hw * 0.22));
        }
      }
    } else if (m.teeth === "buck") {
      // Two front teeth that always peek out under the lip.
      const g = this.track(new THREE.BoxGeometry(hw * 0.34, hw * 0.42, hw * 0.12, 2, 2, 1));
      for (const side of [1, -1]) {
        const tooth = new THREE.Mesh(g, this.mat("plastic", m.teethColor ?? 0xfffdf6, null, { roughness: 0.2 }));
        const a = at((m.x ?? 0) + side * hw * 0.19, m.y - hw * 0.1, hw * 0.03);
        tooth.position.copy(a.pos);
        tooth.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), a.n);
        this.head.add(tooth);
        this.anchor(tooth, a.p.clone().setY(m.y + hw * 0.05));
      }
    }
  }

  /**
   * A tongue stuck out (Rick's Dec 10 ask): it slides out between the lips,
   * over the lower lip and down, and rides with the jaw. Unlike the tongue
   * inside the mouth it is not cut to the opening; its root sits inside the
   * head, so the skin hides it and it seems to come out of the mouth.
   */
  private buildTongueOut(m: MouthSpec): void {
    const hw = m.width;
    const halfW = hw * 0.6, thick = hw * 0.15, out = hw * 1.3, inside = hw * 0.9;
    const r = 1;
    const g = this.track(new THREE.CapsuleGeometry(r, 2, 8, 24));
    g.rotateX(Math.PI / 2); // along +z, tip forward
    const pos = g.attributes.position as THREE.BufferAttribute;
    const len = (out + inside) / 2;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
      // Long and flat, with a soft groove down the middle of the top.
      const X = x * halfW, Z = (z / (1 + r)) * len + (out - inside) / 2;
      let Y = y * thick;
      if (y > 0) Y -= thick * 0.45 * y * Math.exp(-(x * x) / 0.08);
      pos.setXYZ(i, X, Y, Z);
    }
    g.computeVertexNormals();
    const mesh = new THREE.Mesh(g, this.mat("skin", m.tongue ?? 0xe0607a, null, { clearcoat: 0.6, roughness: 0.35 }));
    // Where it leaves the mouth: on the lower lip, so it rides with the jaw.
    const at = frontPoint(this.mouthSurf, m.x ?? 0, m.y - hw * 0.1);
    const n = frontNormal(this.mouthSurf, m.x ?? 0, m.y - hw * 0.1);
    const jaw = new THREE.Group();
    jaw.position.copy(at);
    const tilt = new THREE.Group();
    const slide = new THREE.Group();
    slide.add(mesh);
    tilt.add(slide);
    jaw.add(tilt);
    this.head.add(jaw);
    this.anchor(jaw, at);
    const down = new THREE.Vector3(0, -1, 0);
    const dir = new THREE.Vector3();
    jaw.visible = false;
    this.onTick(({ e, t }) => {
      const p = smoothstep(0.08, 0.85, e.tongue);
      jaw.visible = p > 0.01;
      if (!jaw.visible) return;
      // Out along the face, drooping more the further it comes.
      dir.copy(n).multiplyScalar(Math.cos(0.45 + 0.35 * p)).addScaledVector(down, Math.sin(0.45 + 0.35 * p)).normalize();
      tilt.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), dir);
      jaw.rotation.x = this.jawAngle;
      slide.position.z = -out * (1 - p) - hw * 0.05;
      // A little wag from side to side.
      slide.rotation.y = Math.sin(t * 3.1) * 0.12 * p;
      mesh.scale.set(1 + 0.08 * p, 1, 1);
    });
  }

  private updateMouth(e: Expr): void {
    if (this.interior) {
      const N = this.NU * 2 - 2, K = this.rings;
      const pos = this.interior.geometry.attributes.position as THREE.BufferAttribute;
      const arr = pos.array as Float32Array;
      const ux = this.mx, uu = this.uy, ll = this.ly;
      const mid = Math.floor(this.NU / 2);
      const ccx = this.cx, ccy = (uu[mid] + ll[mid]) / 2;
      const p = new THREE.Vector3(), q = new THREE.Vector3();
      const put = (i: number, x: number, y: number) => {
        frontPoint(this.mouthSurf, x, y, p);
        this.deform(p.x, p.y, p.z, q);
        arr[i * 3] = q.x; arr[i * 3 + 1] = q.y; arr[i * 3 + 2] = q.z + 0.006;
      };
      put(0, ccx, ccy);
      for (let j = 0; j < N; j++) {
        // Upper lip left to right, then the lower lip back.
        let x: number, y: number;
        if (j < this.NU) { x = ux[j]; y = uu[j]; }
        else { const k = this.NU - 2 - (j - this.NU); x = ux[k]; y = ll[k]; }
        for (let r = 1; r <= K; r++) {
          const f = r / K;
          put(1 + (r - 1) * N + j, ccx + (x - ccx) * f, ccy + (y - ccy) * f);
        }
      }
      pos.needsUpdate = true;
    }
    let gap = this.drop;
    for (let k = 0; k < this.NU; k++) gap = Math.max(gap, this.uy[k] - this.ly[k] - this.th);
    const open = gap > 0.012;
    for (const o of this.showWhenOpen) o.visible = open;
    if (this.tongue) this.tongue.scale.setScalar(1 + e.tongue * 0.3);
  }

  // ── Beaks ─────────────────────────────────────────────────────────────
  private buildBeak(m: MouthSpec): void {
    const b = m.beak!;
    const p = frontPoint(this.headSurf, m.x ?? 0, m.y);
    const n = frontNormal(this.headSurf, m.x ?? 0, m.y);
    const mat = this.mat("plastic", b.color, null, { roughness: 0.35, clearcoat: 0.5 });
    const upperG = this.track(new THREE.ConeGeometry(b.width, b.length, 32, 4));
    upperG.rotateX(Math.PI / 2);
    upperG.translate(0, 0, b.length / 2);
    upperG.scale(1, 0.62, 1);
    // Flatten the bottom of the upper beak and the top of the lower one.
    const flat = (g: THREE.BufferGeometry, keepTop: boolean) => {
      const pos = g.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < pos.count; i++) {
        const y = pos.getY(i);
        if (keepTop ? y < 0 : y > 0) pos.setY(i, y * 0.25);
      }
      g.computeVertexNormals();
    };
    flat(upperG, true);
    const lowerG = this.track(upperG.clone());
    lowerG.scale(0.86, 1, 0.72);
    const lowerPos = lowerG.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < lowerPos.count; i++) lowerPos.setY(i, -lowerPos.getY(i));
    lowerG.computeVertexNormals();
    const upper = new THREE.Mesh(upperG, mat);
    const hinge = new THREE.Group();
    const lower = new THREE.Mesh(lowerG, mat);
    hinge.add(lower);
    const throat = new THREE.Mesh(this.track(new THREE.SphereGeometry(b.width * 0.7, 20, 14)), this.mat("skin", m.inside ?? 0x6a1c22));
    throat.scale.set(1, 0.6, 0.6);
    const group = new THREE.Group();
    group.add(upper, hinge, throat);
    group.position.copy(p).addScaledVector(n, -b.width * 0.15);
    group.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n.clone().lerp(new THREE.Vector3(0, 0, 1), 0.6).normalize());
    group.rotateX(0.18);
    this.head.add(group);
    this.onTick(({ e }) => {
      const open = clamp(e.open * (1 - 0.8 * e.close) + e.funnel * 0.3, 0, 1);
      hinge.rotation.x = open * 0.75;
      hinge.position.y = -open * b.width * 0.1;
      upper.rotation.x = -open * 0.12;
      const smile = (e.smileP + e.smileN) / 2 - (e.frownP + e.frownN) / 2;
      group.scale.set(1 + smile * 0.06 - e.pucker * 0.1, 1, 1 + e.pucker * 0.15);
    });
  }

  // ── Ears ──────────────────────────────────────────────────────────────
  private ears: Array<{ side: number; pivot: THREE.Group; rx: Spring; rz: Spring; floppy: number }> = [];
  private buildEars(es: EarSpec): void {
    const s = es.size;
    const shape = (g: THREE.BufferGeometry, kind: EarSpec["kind"], k: number) => {
      const pos = g.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < pos.count; i++) {
        let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        if (kind === "round") { x *= 1; y *= 0.95; z *= 0.38; y += 0.6; }
        else if (kind === "pointy" || kind === "side") {
          const t = clamp((y + 1) / 2, 0, 1);
          x *= 0.78 * (1 - 0.82 * Math.pow(t, 1.25)); y *= 1.3; z *= 0.32 * (1 - 0.5 * t); y += 1.0;
        } else if (kind === "long") {
          const t = clamp((y + 1) / 2, 0, 1);
          x *= 0.45 * (1 - 0.25 * t * t); y *= 1.8; z *= 0.24; y += 1.55;
        } else if (kind === "floppy") {
          const t = clamp((1 - y) / 2, 0, 1);
          x *= 0.6 * (1 + 0.15 * t); y *= 1.15; z *= 0.22; y -= 0.9;
        }
        pos.setXYZ(i, x * s * k, y * s * k, z * s * k);
      }
      g.computeVertexNormals();
      return g;
    };
    const outerG = this.track(shape(new THREE.SphereGeometry(1, 32, 24), es.kind, 1));
    if (es.tip !== undefined) {
      const pos = outerG.attributes.position as THREE.BufferAttribute;
      const colors = new Float32Array(pos.count * 3);
      const base = new THREE.Color(es.color), tip = new THREE.Color(es.tip), c = new THREE.Color();
      let ymax = -Infinity, ymin = Infinity;
      for (let i = 0; i < pos.count; i++) { ymax = Math.max(ymax, pos.getY(i)); ymin = Math.min(ymin, pos.getY(i)); }
      for (let i = 0; i < pos.count; i++) {
        const t = (pos.getY(i) - ymin) / (ymax - ymin);
        c.copy(base).lerp(tip, smoothstep(0.6, 0.72, es.kind === "floppy" ? 1 - t : t));
        colors[i * 3] = c.r; colors[i * 3 + 1] = c.g; colors[i * 3 + 2] = c.b;
      }
      outerG.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    }
    const innerG = es.inner !== undefined ? this.track(shape(new THREE.SphereGeometry(1, 28, 20), es.kind, 0.66)) : null;
    const outerM = this.mat(es.mat ?? "fur", es.tip !== undefined ? 0xffffff : es.color, null, es.tip !== undefined ? { vertexColors: true } : {});
    const innerM = es.inner !== undefined ? this.mat("fur", es.inner, null, { sheen: 0.4 }) : null;
    const floppy = es.kind === "floppy" ? 1 : es.kind === "long" ? 0.55 : 0.18;
    for (const side of [1, -1]) {
      const d = new THREE.Vector3(side * es.dir[0], es.dir[1], es.dir[2]).normalize();
      const at = this.headDir(d);
      const pivot = new THREE.Group();
      pivot.position.copy(at).addScaledVector(d, -(es.inset ?? 0.08));
      // Upright, facing front, then leaning as described.
      const base = new THREE.Group();
      if (es.kind === "side") base.rotation.z = -side * Math.PI / 2 + side * (es.spread ?? 0.35);
      else if (es.kind === "floppy") { base.rotation.z = side * (es.spread ?? 0.5); base.rotation.y = side * 0.5; }
      else base.rotation.z = -side * (es.spread ?? 0.3);
      base.rotation.x = -(es.lean ?? 0.1);
      base.rotation.y = side * -(es.turn ?? 0);
      const swing = new THREE.Group();
      swing.add(new THREE.Mesh(outerG, outerM));
      if (innerG && innerM) {
        const inner = new THREE.Mesh(innerG, innerM);
        inner.position.z = s * (es.kind === "round" ? 0.16 : 0.1);
        inner.position.y = es.kind === "round" ? s * 0.06 : es.kind === "floppy" ? -s * 0.05 : s * 0.05;
        swing.add(inner);
      }
      base.add(swing);
      pivot.add(base);
      this.head.add(pivot);
      const stiff = es.stiff ?? (es.kind === "floppy" ? 0.35 : es.kind === "long" ? 0.55 : 1);
      this.ears.push({ side, pivot: swing, rx: new Spring(160 * stiff, 0.22), rz: new Spring(160 * stiff, 0.22), floppy });
    }
  }
  /** Each ear's swinging group (outer ear first, then the inner), for species extras. */
  earSwings(): THREE.Object3D[] {
    return this.ears.map(ear => ear.pivot);
  }
  private updateEars(k: Tick): void {
    const e = k.e;
    for (const ear of this.ears) {
      const P = ear.side > 0;
      const outer = P ? e.browOuterP : e.browOuterN;
      const wide = P ? e.wideP : e.wideN;
      const down = P ? e.browDownP : e.browDownN;
      const frown = P ? e.frownP : e.frownN;
      // Alert ears stand up and turn forward; cross or sad ones drop back.
      const perk = clamp(wide * 0.7 + e.browInner * 0.45 + outer * 0.45 - frown * 0.6 - down * 0.5, -1, 1);
      const f = ear.floppy;
      let tz = -ear.side * (-perk * 0.2) * (1 - f * 0.5);
      let tx = -perk * 0.16;
      // Swing behind the head's movement; floppy ears hang with gravity.
      tz += -k.spin.z * 0.05 * (0.3 + f) - k.spin.y * 0.03 * ear.side * (0.3 + f);
      tx += k.spin.x * 0.05 * (0.3 + f);
      tz += e.roll * 0.75 * f;
      ear.pivot.rotation.z = ear.rz.step(tz, k.dt);
      ear.pivot.rotation.x = ear.rx.step(tx, k.dt);
    }
  }

  // ── Whiskers ──────────────────────────────────────────────────────────
  private buildWhiskers(w: WhiskerSpec): void {
    const mat = this.mat("plastic", w.color, null, { roughness: 0.5, clearcoat: 0 });
    const n = w.count ?? 3;
    for (const side of [1, -1]) {
      const p = this.frontAt(side * w.x, w.y);
      const group = new THREE.Group();
      group.position.copy(p);
      for (let i = 0; i < n; i++) {
        const a = (i - (n - 1) / 2) * 0.22;
        const curve = new THREE.QuadraticBezierCurve3(
          new THREE.Vector3(0, 0, 0),
          new THREE.Vector3(side * w.length * 0.5, Math.sin(a) * w.length * 0.5 + 0.01, -0.02),
          new THREE.Vector3(side * w.length, Math.sin(a) * w.length - 0.03, -0.08),
        );
        const g = this.track(new THREE.TubeGeometry(curve, 10, 0.006, 5, false));
        group.add(new THREE.Mesh(g, mat));
      }
      this.head.add(group);
      this.anchor(group, p);
      this.onTick(({ e }) => {
        const smile = side > 0 ? e.smileP : e.smileN;
        const frown = side > 0 ? e.frownP : e.frownN;
        group.rotation.z = side * (smile * 0.25 - frown * 0.2);
      });
    }
  }

  // ── Every frame ───────────────────────────────────────────────────────
  update(k: Tick): void {
    const e = k.e;
    this.prepare(e);
    this.moveSkin();
    this.updateMouth(e);
    this.updateEyes(e);
    this.updateBrows(e);
    this.updateEars(k);
    for (const fn of this.updaters) fn(k);
    // Head turn about the neck, and a little lean.
    this.root.rotation.set(-e.pitch, e.yaw, -e.roll, "YXZ");
    this.root.position.set(e.x * 0.22, -0.85 + e.y * 0.16, e.z * 0.3);
    const breathe = 1 + Math.sin(k.t * 2.1) * 0.008;
    const open = this.drop / Math.max(0.01, this.spec.mouth.drop ?? 0.3);
    this.head.scale.set(breathe * (1 - open * 0.015), breathe * (1 + open * 0.035), breathe);
  }

  dispose(): void {
    for (const d of this.disposables) d.dispose();
    for (const m of this.materials) m.dispose();
    this.disposables = [];
  }
}
