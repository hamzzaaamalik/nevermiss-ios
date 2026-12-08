import * as THREE from "three";
import type { CharacterId } from "../../characterBus";
import { ellipseD, inside, noise3 } from "../paint";
import { Spring, type Rig, type Spec } from "../rig";
import { smoothstep } from "../surface";
import { blush, chubby } from "./common";

/** Bear, polar bear, monkey, piggy, boar, cow, giraffe. */

// ── Extras for this group ───────────────────────────────────────────────

/** A pair of horns (or giraffe ossicones) that grow from the top of the head. */
function horns(opts: {
  color: number;
  dir: [number, number, number];
  length: number;
  radius: number;
  /** Outward curve at the tip. */
  bend?: number;
  /** Lean outward (radians). */
  spread?: number;
  /** A ball on the tip (ossicones), its colour. */
  knob?: number;
  mat?: "bone" | "fur" | "skin";
}) {
  return (rig: Rig) => {
    const seg = 8;
    const g = rig.track(opts.knob !== undefined
      ? new THREE.CylinderGeometry(opts.radius * 0.8, opts.radius, opts.length, 20, seg)
      : new THREE.ConeGeometry(opts.radius, opts.length, 20, seg));
    g.translate(0, opts.length / 2, 0);
    const pos = g.attributes.position as THREE.BufferAttribute;
    const bend = opts.bend ?? 0;
    for (let i = 0; i < pos.count; i++) {
      const t = pos.getY(i) / opts.length;
      pos.setX(i, pos.getX(i) + bend * t * t * opts.length);
    }
    g.computeVertexNormals();
    const mat = rig.mat(opts.mat ?? "bone", opts.color, null, opts.mat === "fur" ? {} : { roughness: 0.4, clearcoat: 0.4 });
    const knobG = opts.knob !== undefined ? rig.track(new THREE.SphereGeometry(opts.radius * 1.35, 20, 14)) : null;
    const knobM = opts.knob !== undefined ? rig.mat("fur", opts.knob) : null;
    for (const side of [1, -1]) {
      const d = new THREE.Vector3(side * opts.dir[0], opts.dir[1], opts.dir[2]).normalize();
      const at = rig.headDir(d);
      const pivot = new THREE.Group();
      pivot.position.copy(at).addScaledVector(d, -0.04);
      pivot.rotation.z = -side * (opts.spread ?? 0.35);
      const mesh = new THREE.Mesh(g, mat);
      mesh.scale.x = side;
      pivot.add(mesh);
      if (knobG && knobM) {
        const k = new THREE.Mesh(knobG, knobM);
        k.position.set(side * bend * opts.length, opts.length, 0);
        pivot.add(k);
      }
      rig.head.add(pivot);
    }
  };
}

/** Two small friendly tusks that rise from the lower jaw's corners. */
function tusks(color: number, x: number, y: number, size: number) {
  return (rig: Rig) => {
    const g = rig.track(new THREE.ConeGeometry(size * 0.32, size, 16, 6));
    g.translate(0, size / 2, 0);
    const pos = g.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const t = pos.getY(i) / size;
      pos.setX(i, pos.getX(i) + 0.35 * t * t * size);
    }
    g.computeVertexNormals();
    const mat = rig.mat("bone", color, null, { roughness: 0.3, clearcoat: 0.6 });
    for (const side of [1, -1]) {
      const rest = rig.frontAt(side * x, y);
      const tusk = new THREE.Mesh(g, mat);
      tusk.position.copy(rest).add(new THREE.Vector3(0, 0, -0.02));
      tusk.rotation.set(0.35, 0, -side * 0.35);
      tusk.scale.x = side;
      rig.head.add(tusk);
      rig.anchor(tusk, rest);
    }
  };
}

/** A bristly tuft along the top of the head that sways. */
function tuft(color: number, count: number, length: number) {
  return (rig: Rig) => {
    const g = rig.track(new THREE.ConeGeometry(0.06, length, 8, 2));
    g.translate(0, length / 2, 0);
    const mesh = new THREE.InstancedMesh(g, rig.mat("fur", color), count);
    const roots: Array<{ p: THREE.Vector3; a: number; lean: number; s: Spring }> = [];
    for (let i = 0; i < count; i++) {
      const u = count === 1 ? 0 : i / (count - 1);
      const d = new THREE.Vector3(((i * 37) % 7 - 3) * 0.03, 1, 0.35 - u * 0.9).normalize();
      roots.push({ p: rig.headDir(d).addScaledVector(d, -0.03), a: ((i * 53) % 9 - 4) * 0.1, lean: 0.25 - u * 0.6, s: new Spring(70, 0.18) });
    }
    rig.head.add(mesh);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), eu = new THREE.Euler(), sc = new THREE.Vector3();
    rig.onTick(({ t, dt, spin, e }) => {
      roots.forEach((r, i) => {
        const sway = r.s.step(-spin.y * 0.05 - spin.z * 0.04, dt);
        const perk = (e.browInner + (e.wideP + e.wideN) / 2) * 0.15;
        eu.set(r.lean - perk + Math.sin(t * 1.7 + i) * 0.03, 0, r.a + sway);
        q.setFromEuler(eu);
        sc.setScalar(0.85 + ((i * 13) % 5) * 0.06);
        m.compose(r.p, q, sc);
        mesh.setMatrixAt(i, m);
      });
      mesh.instanceMatrix.needsUpdate = true;
    });
  };
}

/** Adjust the head's material (e.g. less sheen so dark patches stay dark). */
function headMat(params: Partial<THREE.MeshPhysicalMaterialParameters>) {
  return (rig: Rig) => {
    const head = rig.head.children.find((c): c is THREE.Mesh => (c as THREE.Mesh).isMesh);
    (head?.material as THREE.MeshPhysicalMaterial | undefined)?.setValues(params);
  };
}

// ── The characters ──────────────────────────────────────────────────────

const bear: Spec = {
  id: "bear",
  head: {
    color: 0x9A6236, center: [0, 0, 0], size: [0.95, 0.92, 0.9], shape: chubby(0.12),
    paint: (p, mix) => { blush(mix, p, 0.52, -0.16, 0xe07a6c, 0.22); },
  },
  muzzle: { color: 0xE6C39A, center: [0, -0.3, 0.5], size: [0.44, 0.33, 0.42] },
  eyes: { x: 0.33, y: 0.1, size: 0.15, iris: 0x3d2312, irisSize: 0.94, pupilSize: 0.58, lid: 0x925D33, open: 0.86 },
  brows: { color: 0x5E3819, x: 0.32, y: 0.33, w: 0.18, h: 0.06, tilt: 0.06 },
  nose: { kind: "button", color: 0x2a1a14, y: -0.12, size: 0.12 },
  mouth: { y: -0.41, width: 0.2, drop: 0.3, smile: 0.35, teeth: "top", tongue: 0xe8667c },
  ears: { kind: "round", color: 0x8A552B, inner: 0xE2B98C, dir: [0.62, 0.78, 0.04], size: 0.22, spread: 0.45 },
  extras: [headMat({ sheen: 0.7, sheenColor: new THREE.Color(0xc08a5c) })],
};

const polarbear: Spec = {
  id: "polarbear",
  head: {
    color: 0xF7F4EC, center: [0, 0, 0], size: [0.96, 0.9, 0.9], shape: chubby(0.12), mottle: 0.035,
    paint: (p, mix) => {
      // A faint cool shade toward the back and under the chin.
      mix(0xC9D8E6, smoothstep(0.2, -0.8, p.z) * 0.55);
      mix(0xD6E2EE, smoothstep(-0.45, -0.95, p.y) * 0.4);
      blush(mix, p, 0.52, -0.16, 0xf2a8b0, 0.22);
    },
  },
  muzzle: { color: 0xFFFDF7, center: [0, -0.3, 0.5], size: [0.43, 0.32, 0.43] },
  eyes: { x: 0.32, y: 0.1, size: 0.13, iris: 0x2b2420, irisSize: 0.95, pupilSize: 0.6, lid: 0xF2EEE5, open: 0.86 },
  brows: { color: 0xAEB9C6, x: 0.31, y: 0.31, w: 0.17, h: 0.055, tilt: 0.06 },
  nose: { kind: "button", color: 0x17171b, y: -0.11, size: 0.13 },
  mouth: { y: -0.41, width: 0.19, drop: 0.3, smile: 0.35, teeth: "top", tongue: 0xe8667c },
  ears: { kind: "round", color: 0xF1EDE4, inner: 0xD9DEE6, dir: [0.6, 0.78, 0.0], size: 0.16, spread: 0.5 },
};

const monkey: Spec = {
  id: "monkey",
  head: {
    color: 0x8A5A36, center: [0, 0, 0], size: [0.92, 0.92, 0.88], shape: chubby(0.06),
    paint: (p, mix) => {
      if (p.z < 0) return;
      // A heart-shaped face: two lobes round the eyes and a rounded lower part.
      const d = Math.min(
        ellipseD(p.x, p.y, 0.22, 0.1, 0.27, 0.26),
        ellipseD(p.x, p.y, -0.22, 0.1, 0.27, 0.26),
        ellipseD(p.x, p.y, 0, -0.22, 0.42, 0.42),
      );
      mix(0xF0CFA4, inside(d, 0.025));
      blush(mix, p, 0.4, -0.12, 0xf08f8a, 0.3);
    },
  },
  muzzle: { color: 0xF4D8B2, center: [0, -0.3, 0.48], size: [0.42, 0.32, 0.44] },
  eyes: { x: 0.24, y: 0.1, size: 0.15, iris: 0x3d2312, irisSize: 0.94, pupilSize: 0.58, lid: 0xEDC99C, open: 0.86 },
  brows: { color: 0x6A4022, x: 0.24, y: 0.34, w: 0.17, h: 0.06, tilt: 0.08 },
  nose: { kind: "nostrils", color: 0x3e2416, hole: 0x3e2416, y: -0.13, size: 0.055 },
  mouth: { y: -0.4, width: 0.24, drop: 0.32, smile: 0.45, teeth: "top", tongue: 0xe8667c },
  ears: { kind: "round", color: 0x8A5A36, inner: 0xF0CFA4, dir: [1, 0.12, 0.05], size: 0.23, spread: 1.32, turn: -0.2, inset: 0.05 },
};

const piggy: Spec = {
  id: "piggy",
  head: {
    color: 0xF7B3C2, center: [0, 0, 0], size: [0.96, 0.9, 0.9], shape: chubby(0.12), mat: "skin", mottle: 0.03,
    paint: (p, mix) => { blush(mix, p, 0.5, -0.2, 0xf27d97, 0.45); },
  },
  eyes: { x: 0.3, y: 0.14, size: 0.13, iris: 0x3a2a2a, irisSize: 0.95, pupilSize: 0.6, lid: 0xF2A6B7, lidMat: "skin", open: 0.86 },
  brows: { color: 0xD46F8A, x: 0.29, y: 0.35, w: 0.15, h: 0.05, tilt: 0.06, mat: "skin" },
  nose: { kind: "snout", color: 0xF28CA4, hole: 0x8a3a50, y: -0.13, size: 0.22, on: "head" },
  mouth: { y: -0.44, width: 0.2, drop: 0.28, smile: 0.45, on: "head", teeth: "top", tongue: 0xd9506c },
  ears: { kind: "pointy", color: 0xF4A3B5, inner: 0xF7C3CE, dir: [0.58, 0.8, 0.12], size: 0.19, spread: 0.55, lean: -0.35, mat: "skin", stiff: 0.5 },
};

const boar: Spec = {
  id: "boar",
  head: {
    color: 0x8A654C, center: [0, 0, 0], size: [0.94, 0.92, 0.9], shape: chubby(0.1),
    paint: (p, mix) => {
      // Darker on top, lighter cheeks.
      mix(0x5C412F, smoothstep(0.15, 0.8, p.y) * 0.7);
      if (p.z > 0) mix(0xC2A28A, inside(ellipseD(p.x, p.y, 0, -0.3, 0.62, 0.36), 0.15) * 0.55);
    },
  },
  muzzle: { color: 0xCDAE96, center: [0, -0.3, 0.48], size: [0.42, 0.32, 0.44] },
  eyes: { x: 0.31, y: 0.12, size: 0.14, iris: 0x4a2a16, irisSize: 0.94, pupilSize: 0.58, lid: 0x7E5C45, open: 0.84 },
  brows: { color: 0x3E2C22, x: 0.3, y: 0.34, w: 0.19, h: 0.07, tilt: 0.12 },
  nose: { kind: "snout", color: 0xDDA08E, hole: 0x4a2a26, y: -0.12, size: 0.19 },
  mouth: { y: -0.42, width: 0.2, drop: 0.28, smile: 0.35, teeth: "top", tongue: 0xd9506c },
  ears: { kind: "pointy", color: 0x6E4F3C, inner: 0xD1A590, dir: [0.6, 0.78, 0.0], size: 0.21, spread: 0.55, lean: 0.1 },
  extras: [tusks(0xFFF8E8, 0.24, -0.46, 0.17), tuft(0x3E2C22, 13, 0.3)],
};

const cow: Spec = {
  id: "cow",
  head: {
    color: 0xFBFAF6, center: [0, 0, 0], size: [0.92, 0.92, 0.88], shape: chubby(0.04),
    paint: (p, mix) => {
      // A patch over one eye, and big soft patches elsewhere.
      if (p.z > -0.1) mix(0x1a1a1d, inside(ellipseD(p.x, p.y, 0.38, 0.18, 0.27, 0.24, 0.4), 0.03));
      const n = noise3(p.x * 2.1 + 4.3, p.y * 2.1 + 1.7, p.z * 2.1 + 0.6);
      const front = p.z > 0.25 && p.y < 0.35 && Math.abs(p.x) < 0.55;
      if (!front) mix(0x1a1a1d, smoothstep(0.6, 0.64, n));
    },
  },
  muzzle: {
    color: 0xF6B7BE, center: [0, -0.36, 0.46], size: [0.54, 0.36, 0.46], mat: "skin", mottle: 0.025,
  },
  eyes: { x: 0.32, y: 0.16, size: 0.14, iris: 0x3a2418, irisSize: 0.94, pupilSize: 0.58, lid: 0xF6F4EE, lidP: 0x1f1f22, open: 0.86 },
  brows: { color: 0x6F6B66, x: 0.31, y: 0.39, w: 0.16, h: 0.05, tilt: 0.06 },
  nose: { kind: "nostrils", color: 0x7a3442, hole: 0x7a3442, y: -0.26, size: 0.095 },
  mouth: { y: -0.5, width: 0.23, drop: 0.28, smile: 0.4, teeth: "top", tongue: 0xd9506c },
  ears: { kind: "side", color: 0xF4F1EA, inner: 0xF6B7BE, dir: [0.85, 0.42, -0.05], size: 0.2, spread: 0.3, turn: -0.4 },
  extras: [
    horns({ color: 0xE9C98A, dir: [0.42, 0.9, 0.05], length: 0.27, radius: 0.075, bend: 0.55, spread: 0.6 }),
    headMat({ sheen: 0.3, sheenColor: new THREE.Color(0x8c8c8c) }),
  ],
};

const giraffe: Spec = {
  id: "giraffe",
  head: {
    color: 0xF6CA5E, center: [0, 0.04, 0], size: [0.86, 0.92, 0.86], shape: chubby(0.03),
    paint: (p, mix) => {
      // Brown patches with light lines between them, kept off the middle of the face.
      const n = noise3(p.x * 5.2 + 2.1, p.y * 5.2 + 5.2, p.z * 5.2 + 1.3);
      const n2 = noise3(p.x * 11 + 9, p.y * 11, p.z * 11 + 3);
      const face = inside(ellipseD(p.x, p.y, 0, 0.05, 0.5, 0.42), 0.1) * smoothstep(0.1, 0.4, p.z);
      mix(0x94501F, smoothstep(0.56, 0.6, n * 0.85 + n2 * 0.15) * (1 - face));
    },
  },
  muzzle: { color: 0xF6DDA4, center: [0, -0.36, 0.5], size: [0.44, 0.42, 0.5], mottle: 0.03 },
  eyes: { x: 0.31, y: 0.18, size: 0.14, iris: 0x3a2214, irisSize: 0.94, pupilSize: 0.58, lid: 0xEFBB52, open: 0.84 },
  brows: { color: 0xA05A22, x: 0.3, y: 0.41, w: 0.16, h: 0.05, tilt: 0.06 },
  nose: { kind: "nostrils", color: 0x7a4a2a, hole: 0x7a4a2a, y: -0.16, size: 0.06 },
  mouth: { y: -0.52, width: 0.2, drop: 0.28, smile: 0.45, teeth: "top", tongue: 0x8a6ad0 },
  ears: { kind: "side", color: 0xF0BE55, inner: 0xF8DFA8, dir: [0.88, 0.48, -0.1], size: 0.19, spread: 0.45, turn: -0.4 },
  extras: [
    horns({ color: 0xE0A848, dir: [0.25, 1, -0.2], length: 0.26, radius: 0.055, spread: 0.18, knob: 0x7A4422, mat: "fur" }),
    headMat({ sheen: 0.5, sheenColor: new THREE.Color(0xd9a54c) }),
  ],
};

export const FARM: Partial<Record<CharacterId, Spec>> = { bear, polarbear, monkey, piggy, boar, cow, giraffe };
