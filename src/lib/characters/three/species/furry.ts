import * as THREE from "three";
import type { CharacterId } from "../../characterBus";
import { ellipseD, inside, type Mix } from "../paint";
import type { Rig, Spec } from "../rig";
import { frontNormal, frontPoint } from "../surface";
import { blush, chubby } from "./common";

/** Kitty, tiger, fox, mouse, bunny, koala. */

/** A soft-edged ellipse of colour (only on the front half when `front`). */
const spot = (mix: Mix, p: THREE.Vector3, color: number, cx: number, cy: number, rx: number, ry: number, a = 0, soft = 0.02, amount = 1) =>
  mix(color, inside(ellipseD(p.x, p.y, cx, cy, rx, ry, a), soft) * amount);

/** The same ellipse on both sides of the face (mirrored in x, tilt mirrored too). */
const pair = (mix: Mix, p: THREE.Vector3, color: number, cx: number, cy: number, rx: number, ry: number, a = 0, soft = 0.02, amount = 1) => {
  const d = Math.min(ellipseD(p.x, p.y, cx, cy, rx, ry, a), ellipseD(p.x, p.y, -cx, cy, rx, ry, -a));
  mix(color, inside(d, soft) * amount);
};

/** A tall oval nose (koala), glossy, riding on the snout. */
function ovalNose(color: number, y: number, size: [number, number, number]) {
  return (rig: Rig) => {
    const surf = rig.muzzleSurf ?? rig.headSurf;
    const p = frontPoint(surf, 0, y), n = frontNormal(surf, 0, y);
    const g = rig.track(new THREE.SphereGeometry(1, 32, 22));
    // Slightly wider at the top, like a real koala nose.
    const pos = g.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) pos.setX(i, pos.getX(i) * (1 + 0.18 * pos.getY(i)));
    g.scale(...size);
    g.computeVertexNormals();
    const mesh = new THREE.Mesh(g, rig.mat("plastic", color, null, { roughness: 0.28, clearcoat: 1, clearcoatRoughness: 0.12 }));
    mesh.position.copy(p).addScaledVector(n, size[2] * 0.35);
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n.clone().lerp(new THREE.Vector3(0, 0, 1), 0.6).normalize());
    rig.head.add(mesh);
    rig.anchor(mesh, p);
    const base = mesh.scale.clone();
    rig.onTick(({ e }) => {
      const sneer = (e.sneerP + e.sneerN) / 2;
      mesh.scale.set(base.x * (1 + sneer * 0.1), base.y * (1 - sneer * 0.06), base.z);
    });
  };
}

/**
 * Pointy ears: the rig tucks the inner (pink/white) part just behind the
 * outer's front near the base, so only its tip shows. Bring it forward.
 * (Finds the ears by their shape in the rig's tree: pivot > base > swing > [outer, inner].)
 */
function showInnerEars(size: number) {
  return (rig: Rig) => {
    for (const swing of earSwings(rig)) {
      const inner = swing.children[1];
      if (inner?.type === "Mesh" && inner.position.z > 0) inner.position.z += size * 0.08;
    }
  };
}

/** The rig's ear swing groups (pivot > base > swing), found by their shape in its tree. */
function earSwings(rig: Rig): THREE.Object3D[] {
  const out: THREE.Object3D[] = [];
  for (const pivot of rig.head.children) {
    if (pivot.type !== "Group" || pivot.children.length !== 1) continue;
    const swing = pivot.children[0]?.children[0];
    if (swing && swing.children[0]?.type === "Mesh") out.push(swing);
  }
  return out;
}

/** Soft white fluff spilling out of the inner ear (koala); it swings with the ear. */
function earTufts(color: number, size: number, count: number) {
  return (rig: Rig) => {
    const g = rig.track(new THREE.SphereGeometry(1, 12, 10));
    const pos = g.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i), t = (y + 1) / 2;
      pos.setXYZ(i, pos.getX(i) * (1 - 0.3 * t * t), y * 0.9 + 0.4, pos.getZ(i) * 0.6);
    }
    g.computeVertexNormals();
    const mat = rig.mat("fur", color, null, { sheen: 0.8 });
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), at = new THREE.Vector3();
    for (const swing of earSwings(rig)) {
      const mesh = new THREE.InstancedMesh(g, mat, count);
      for (let k = 0; k < count; k++) {
        // Round ear: centred at (0, 0.6 s); the white inner reaches about 0.66 s out.
        const a = -0.5 + (k / (count - 1)) * (Math.PI + 1.0);
        at.set(Math.cos(a) * size * 0.55, 0.66 * size + Math.sin(a) * size * 0.52, size * 0.2);
        q.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(Math.cos(a), Math.sin(a), 0.5).normalize());
        sc.setScalar(size * (0.17 + ((k * 3) % 4) * 0.018));
        m.compose(at, q, sc);
        mesh.setMatrixAt(k, m);
      }
      swing.add(mesh);
    }
  };
}

/**
 * Two front teeth that hang below the upper lip, with a soft grey edge so
 * they show on a white snout. They ride on the upper lip, so they stay
 * put while the jaw drops.
 */
function buckTeeth(mouthY: number, w: number, h: number) {
  return (rig: Rig) => {
    const surf = rig.muzzleSurf ?? rig.headSurf;
    const tooth = rig.track(new THREE.BoxGeometry(w, h, w * 0.35, 2, 3, 1));
    const edge = rig.track(new THREE.BoxGeometry(w * 1.16, h * 1.08, w * 0.25, 1, 1, 1));
    const white = rig.mat("plastic", 0xFFFEF8, null, { roughness: 0.22, clearcoat: 0.8 });
    const grey = rig.mat("plastic", 0x9a8f98, null, { roughness: 0.6, clearcoat: 0 });
    for (const side of [1, -1]) {
      const x = side * w * 0.56;
      const y = mouthY - h * 0.38;
      const p = frontPoint(surf, x, y), n = frontNormal(surf, x, y);
      const g = new THREE.Group();
      const t = new THREE.Mesh(tooth, white);
      const e = new THREE.Mesh(edge, grey);
      e.position.z = -w * 0.08;
      g.add(e, t);
      // Far enough out that the mouth's dark inside never draws over them.
      g.position.copy(p).addScaledVector(n, w * 0.32);
      g.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
      rig.head.add(g);
      // Anchored above the lip line: moves with sneers and puckers, not with the jaw.
      rig.anchor(g, frontPoint(surf, x, mouthY + 0.02));
    }
  };
}

const kitty: Spec = {
  id: "kitty",
  head: {
    color: 0xF2A04C, center: [0, 0, 0], size: [0.95, 0.88, 0.88], shape: chubby(0.14),
    paint: (p, mix) => {
      if (p.z > 0.05) {
        // Tabby stripes on the forehead.
        for (const [x, a] of [[-0.17, 0.25], [0, 0], [0.17, -0.25]] as const) spot(mix, p, 0xB4521C, x, 0.66, 0.045, 0.16, a, 0.025);
        blush(mix, p, 0.52, -0.16, 0xffa3a8, 0.3);
      }
      // Cheek stripes on the sides.
      if (Math.abs(p.x) > 0.55) {
        for (const y of [0.08, -0.08]) mix(0xB4521C, inside(ellipseD(p.z, p.y, 0.18, y, 0.26, 0.032), 0.02));
      }
    },
  },
  muzzle: { color: 0xFCEBD3, center: [0, -0.28, 0.5], size: [0.41, 0.29, 0.4] },
  eyes: { x: 0.34, y: 0.07, size: 0.165, iris: 0x5EA83A, irisSize: 0.93, pupilSize: 0.5, lid: 0xF2A04C, open: 0.9, tilt: 0.08 },
  brows: { color: 0xC8642A, x: 0.31, y: 0.34, w: 0.14, h: 0.045, tilt: 0.05 },
  nose: { kind: "button", color: 0xF27C94, y: -0.12, size: 0.09 },
  mouth: { y: -0.37, width: 0.17, drop: 0.27, smile: 0.5, teeth: "top", tongue: 0xf07a8c },
  ears: { kind: "pointy", color: 0xF2A04C, inner: 0xF6A9B4, dir: [0.55, 0.85, 0.05], size: 0.26, spread: 0.3, lean: 0.05 },
  extras: [showInnerEars(0.26)],
  whiskers: { color: 0x6a4630, x: 0.25, y: -0.3, length: 0.45 },
};

const tiger: Spec = {
  id: "tiger",
  head: {
    color: 0xF39A2E, center: [0, 0, 0], size: [0.96, 0.9, 0.88], shape: chubby(0.12),
    paint: (p, mix) => {
      const black = 0x2a1a12, white = 0xFFF6EA;
      if (p.z > 0) {
        // White cheeks, chin and brow spots.
        pair(mix, p, white, 0.46, -0.27, 0.32, 0.22, 0.2, 0.06);
        spot(mix, p, white, 0, -0.6, 0.36, 0.22, 0, 0.06);
        pair(mix, p, white, 0.3, 0.3, 0.13, 0.075, -0.15, 0.03);
        // Forehead stripes.
        for (const [x, y, a, l] of [[0, 0.7, 0, 0.16], [-0.15, 0.62, 0.3, 0.13], [0.15, 0.62, -0.3, 0.13]] as const) spot(mix, p, black, x, y, 0.035, l, a, 0.02);
        // Cheek stripes from the sides inward.
        for (const [y, a] of [[0.08, 0.1], [-0.08, -0.05], [-0.24, -0.2]] as const) pair(mix, p, black, 0.86, y, 0.2, 0.03, a, 0.02);
      }
      if (Math.abs(p.x) > 0.6) {
        for (const y of [0.3, 0.12, -0.06]) mix(black, inside(ellipseD(p.z, p.y, -0.05, y, 0.3, 0.032), 0.02));
      }
      // Stripes over the top of the head.
      if (p.y > 0.55) for (const z of [0.25, 0, -0.25]) mix(black, inside(ellipseD(p.x, p.z, 0, z, 0.3, 0.035), 0.02) * (p.z > 0.4 ? 0 : 1));
    },
  },
  muzzle: { color: 0xFFF6EA, center: [0, -0.28, 0.5], size: [0.42, 0.3, 0.4] },
  eyes: { x: 0.34, y: 0.08, size: 0.155, iris: 0xB07A24, irisSize: 0.93, pupilSize: 0.5, lid: 0xF39A2E, open: 0.88 },
  brows: { color: 0xFFF6EA, x: 0.31, y: 0.32, w: 0.16, h: 0.06, tilt: 0.05 },
  nose: { kind: "button", color: 0xE98A8F, y: -0.13, size: 0.1 },
  mouth: { y: -0.41, width: 0.19, drop: 0.3, smile: 0.4, teeth: "top", tongue: 0xf07a8c },
  ears: { kind: "round", color: 0xE8892A, inner: 0xFFF1E2, tip: 0x3a2416, dir: [0.6, 0.78, -0.02], size: 0.22, spread: 0.4 },
  whiskers: { color: 0xFFFFFF, x: 0.3, y: -0.31, length: 0.48 },
};

const fox: Spec = {
  id: "fox",
  head: {
    color: 0xF07A2B, center: [0, 0, 0], size: [0.92, 0.88, 0.88], shape: chubby(0.16),
    paint: (p, mix) => {
      if (p.z > 0) {
        // White cheek ruffs and chin.
        pair(mix, p, 0xFFF6EC, 0.48, -0.3, 0.36, 0.24, 0.35, 0.05);
        spot(mix, p, 0xFFF6EC, 0, -0.62, 0.34, 0.22, 0, 0.06);
      }
    },
  },
  // Pointier than round (exp < 2); no bend, so the lips stay on the jaw line.
  muzzle: { color: 0xFFF6EC, center: [0, -0.25, 0.53], size: [0.37, 0.27, 0.47], exp: 1.75 },
  eyes: { x: 0.34, y: 0.1, size: 0.15, iris: 0xC0741C, irisSize: 0.93, pupilSize: 0.5, lid: 0xF07A2B, open: 0.86, tilt: 0.18 },
  brows: { color: 0x8a3d12, x: 0.31, y: 0.35, w: 0.14, h: 0.05, tilt: 0.1 },
  nose: { kind: "button", color: 0x1a1414, y: -0.11, size: 0.1 },
  mouth: { y: -0.36, width: 0.17, drop: 0.27, smile: 0.5, teeth: "top", tongue: 0xf07a8c },
  ears: { kind: "pointy", color: 0xF07A2B, inner: 0xFFF1E6, tip: 0x2B1D18, dir: [0.52, 0.86, 0.0], size: 0.32, spread: 0.28 },
  extras: [showInnerEars(0.32)],
};

const mouse: Spec = {
  id: "mouse",
  head: {
    color: 0x9A94A8, center: [0, 0, 0], size: [0.9, 0.86, 0.86], shape: chubby(0.12),
    paint: (p, mix) => {
      if (p.z > 0) {
        spot(mix, p, 0xD9D3E2, 0, -0.58, 0.34, 0.22, 0, 0.08);
        blush(mix, p, 0.48, -0.14, 0xffa0b4, 0.45);
      }
    },
  },
  muzzle: { color: 0xD9D3E2, center: [0, -0.26, 0.52], size: [0.36, 0.26, 0.42], exp: 1.8 },
  eyes: { x: 0.3, y: 0.06, size: 0.15, iris: 0x2a1e2c, irisSize: 0.95, pupilSize: 0.6, lid: 0x9A94A8, open: 0.9 },
  brows: { color: 0x6E6880, x: 0.28, y: 0.31, w: 0.12, h: 0.045 },
  nose: { kind: "bead", color: 0xF28AA4, y: -0.11, size: 0.08 },
  mouth: { y: -0.37, width: 0.15, drop: 0.25, smile: 0.5, teeth: "none", tongue: 0xf07a8c },
  ears: { kind: "round", color: 0x9A94A8, inner: 0xF6B3C4, dir: [0.72, 0.7, -0.05], size: 0.36, spread: 0.5 },
  whiskers: { color: 0x5E5868, x: 0.2, y: -0.27, length: 0.42 },
  extras: [buckTeeth(-0.37, 0.045, 0.075)],
};

const bunny: Spec = {
  id: "bunny",
  head: {
    color: 0xE6E0EA, center: [0, 0, 0], size: [0.9, 0.9, 0.88], shape: chubby(0.14),
    paint: (p, mix) => { if (p.z > 0) blush(mix, p, 0.48, -0.14, 0xff9cb8, 0.5); },
  },
  muzzle: { color: 0xFFFFFF, center: [0, -0.28, 0.56], size: [0.36, 0.27, 0.38] },
  eyes: { x: 0.32, y: 0.06, size: 0.155, iris: 0x3a2632, irisSize: 0.94, pupilSize: 0.58, lid: 0xE6E0EA, open: 0.9 },
  brows: { color: 0xB9AFC2, x: 0.3, y: 0.31, w: 0.12, h: 0.045 },
  nose: { kind: "button", color: 0xF2789C, y: -0.1, size: 0.08, on: "head" },
  mouth: { y: -0.37, width: 0.15, drop: 0.25, smile: 0.5, teeth: "none", tongue: 0xf07a8c },
  ears: { kind: "long", color: 0xE6E0EA, inner: 0xF6B3C8, dir: [0.3, 0.95, -0.05], size: 0.28, spread: 0.18, lean: 0.12 },
  whiskers: { color: 0x9C92A6, x: 0.22, y: -0.27, length: 0.42 },
  extras: [buckTeeth(-0.37, 0.048, 0.085)],
};

const koala: Spec = {
  id: "koala",
  head: {
    color: 0x868D96, center: [0, 0, 0], size: [0.98, 0.88, 0.86], shape: chubby(0.1),
    paint: (p, mix) => {
      if (p.z > 0) {
        spot(mix, p, 0xF2F2F0, 0, -0.6, 0.34, 0.22, 0, 0.06);
        pair(mix, p, 0xA7ADB5, 0.36, 0.06, 0.2, 0.17, 0, 0.06, 0.6);
      }
    },
  },
  muzzle: { color: 0xA3A9B1, center: [0, -0.3, 0.45], size: [0.36, 0.27, 0.4] },
  eyes: { x: 0.36, y: 0.08, size: 0.13, iris: 0x2a1e1a, irisSize: 0.95, pupilSize: 0.6, lid: 0x868D96, open: 0.86 },
  brows: { color: 0x5F656D, x: 0.34, y: 0.3, w: 0.13, h: 0.045 },
  mouth: { y: -0.43, width: 0.15, drop: 0.25, smile: 0.4, teeth: "top", tongue: 0xf07a8c },
  ears: { kind: "round", color: 0x868D96, inner: 0xF4F4F2, dir: [0.78, 0.6, -0.05], size: 0.36, spread: 0.55 },
  extras: [ovalNose(0x26262C, -0.16, [0.13, 0.18, 0.12]), earTufts(0xF8F8F6, 0.36, 11)],
};

export const FURRY: Partial<Record<CharacterId, Spec>> = { kitty, tiger, fox, mouse, bunny, koala };
