import * as THREE from "three";
import type { CharacterId } from "../../characterBus";
import { ellipseD, inside, noise3 } from "../paint";
import { Spring, type Rig, type Spec } from "../rig";
import { clamp, smoothstep } from "../surface";
import { blush, chubby } from "./common";

/** Unicorn, chicken, owl, dragon, T. rex, shark, octopus. */

// ── Shapes used by several of these ─────────────────────────────────────

const UP = new THREE.Vector3(0, 1, 0);

/** A soft teardrop: base at the origin, pointing +y, about 1 long. */
function tuftGeometry(): THREE.BufferGeometry {
  const g = new THREE.SphereGeometry(0.5, 16, 12);
  const pos = g.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i) * 2; // -1..1
    const t = (y + 1) / 2;
    pos.setXYZ(i, pos.getX(i) * (1 - 0.7 * t * t), y * 0.5 + 0.5, pos.getZ(i) * 0.8 * (1 - 0.5 * t));
  }
  g.computeVertexNormals();
  return g;
}

/** A cone with a rounded tip: base at the origin, pointing +y, 1 long, 1 wide. */
function spikeGeometry(): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(0.04, 0.5, 1, 18, 6);
  g.translate(0, 0.5, 0);
  return g;
}

/**
 * A horn: tapers to a round tip, bends back by `bend` (share of its length),
 * with optional spiral grooves. Base at the origin, pointing +y.
 */
function hornGeometry(r: number, len: number, bend: number, spiral = 0, out = 0): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(r * 0.1, r, len, 28, 32);
  g.translate(0, len / 2, 0);
  const pos = g.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i), z = pos.getZ(i);
    const y = pos.getY(i);
    const t = y / len;
    if (spiral) {
      const th = Math.atan2(z, x);
      const k = 1 + spiral * Math.sin(th * 2 + t * Math.PI * 9) * (1 - t * 0.6);
      x *= k; z *= k;
    }
    z -= bend * len * t * t;
    x += out * len * t * t;
    pos.setXYZ(i, x, y * (1 - bend * 0.25 * t), z);
  }
  g.computeVertexNormals();
  return g;
}

/** Places a part on the head's skin in direction `dir`, pointing out of the head, then tipped by `tip` (Euler, radians). */
function onHead(rig: Rig, obj: THREE.Object3D, dir: [number, number, number], inset: number, tip: [number, number, number] = [0, 0, 0]): THREE.Vector3 {
  const d = new THREE.Vector3(...dir).normalize();
  const p = rig.headDir(d);
  obj.position.copy(p).addScaledVector(d, -inset);
  obj.quaternion.setFromUnitVectors(UP, d);
  obj.quaternion.multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(...tip)));
  return p;
}

interface RidgeOpts {
  /** Along the top centre line: angle from straight up, + toward the front. */
  a0: number;
  a1: number;
  count: number;
  kind: "tuft" | "spike";
  colors: number[];
  mat: "fur" | "skin" | "plastic" | "bone";
  size: (t: number, i: number) => number;
  /** Width relative to length. */
  width?: number;
  /** Sideways offset, alternating left and right. */
  side?: number;
  /** Lean back (radians). */
  lean?: number;
  inset?: number;
  /** Spring stiffness (lower swings more). */
  stiff?: number;
  /** Rows: 1 = one centre row, 2 = pairs either side. */
  rows?: number;
}

/** A row of tufts or spikes along the top of the head, swinging on springs. */
function ridge(o: RidgeOpts) {
  return (rig: Rig) => {
    const geo = rig.track(o.kind === "tuft" ? tuftGeometry() : spikeGeometry());
    const extra = o.mat === "fur" ? { sheen: 0.5, sheenColor: new THREE.Color(0xffffff), bumpScale: 0.5 } : o.mat === "plastic" ? { roughness: 0.35, clearcoat: 0.5 } : {};
    const mat = rig.mat(o.mat === "plastic" ? "plastic" : o.mat, 0xffffff, null, extra);
    const rows = o.rows ?? 1;
    const total = o.count * rows;
    const mesh = new THREE.InstancedMesh(geo, mat, total);
    const items: Array<{ pos: THREE.Vector3; q: THREE.Quaternion; size: number; sx: Spring; sz: Spring; side: number; phase: number }> = [];
    const col = new THREE.Color();
    const d = new THREE.Vector3();
    for (let i = 0; i < o.count; i++) {
      const t = o.count === 1 ? 0 : i / (o.count - 1);
      const a = o.a0 + (o.a1 - o.a0) * t;
      for (let r = 0; r < rows; r++) {
        const sideSign = rows === 2 ? (r === 0 ? 1 : -1) : (i % 2 === 0 ? 1 : -1);
        d.set(sideSign * (o.side ?? 0), Math.cos(a), Math.sin(a)).normalize();
        const p = rig.headDir(d);
        const pos = p.clone().addScaledVector(d, -(o.inset ?? 0.04));
        const q = new THREE.Quaternion().setFromUnitVectors(UP, d);
        q.multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(-(o.lean ?? 0.4), 0, -sideSign * (rows === 2 ? 0.35 : 0.15))));
        const stiff = o.stiff ?? 1;
        items.push({ pos, q, size: o.size(t, i), sx: new Spring(110 * stiff, 0.2), sz: new Spring(110 * stiff, 0.2), side: sideSign, phase: i * 1.3 + r });
        col.setHex(o.colors[(i + r) % o.colors.length]);
        mesh.setColorAt(items.length - 1, col);
      }
    }
    rig.head.add(mesh);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), wob = new THREE.Quaternion(), e = new THREE.Euler(), s = new THREE.Vector3();
    const w = o.width ?? 0.45;
    rig.onTick(({ t, dt, spin }) => {
      items.forEach((it, j) => {
        const bx = it.sx.step(spin.x * 0.045, dt);
        const bz = it.sz.step(-spin.z * 0.04 - spin.y * 0.03 * it.side, dt);
        e.set(bx + Math.sin(t * 1.4 + it.phase) * 0.02, 0, bz);
        wob.setFromEuler(e);
        q.copy(it.q).multiply(wob);
        s.set(it.size * w, it.size, it.size * w);
        m.compose(it.pos, q, s);
        mesh.setMatrixAt(j, m);
      });
      mesh.instanceMatrix.needsUpdate = true;
    });
  };
}

/** Two horns on top of the head, bending back. */
function horns(color: number, opts: { dir: [number, number, number]; r: number; len: number; bend: number; out?: number; tip?: [number, number, number]; mat?: "bone" | "metal" | "plastic" }) {
  return (rig: Rig) => {
    const g = rig.track(hornGeometry(opts.r, opts.len, opts.bend, 0, opts.out ?? 0));
    const mat = rig.mat(opts.mat ?? "bone", color, null, { roughness: 0.45, clearcoat: 0.4 });
    for (const side of [1, -1]) {
      const h = new THREE.Mesh(g, mat);
      const tip = opts.tip ?? [0, 0, 0];
      onHead(rig, h, [side * opts.dir[0], opts.dir[1], opts.dir[2]], opts.r * 0.6, [tip[0], tip[1] * side, tip[2] * side]);
      if (side < 0) h.scale.x = -1;
      rig.head.add(h);
    }
  };
}

/** A soft flap that hangs and swings (wattle, fin, comb lobe). */
function dangle(rig: Rig, obj: THREE.Object3D, stiff: number, swing: number, gravity = 0) {
  const sx = new Spring(120 * stiff, 0.18), sz = new Spring(120 * stiff, 0.18);
  const base = obj.rotation.clone();
  rig.onTick(({ dt, spin, e }) => {
    obj.rotation.x = base.x + sx.step(spin.x * 0.05 * swing, dt);
    obj.rotation.z = base.z + sz.step((-spin.z * 0.05 - spin.y * 0.02) * swing + e.roll * gravity, dt);
  });
}

interface Tuft { dir: [number, number, number]; size: number; tip: [number, number, number]; color: number; width?: number }

/** Tufts or spikes at chosen places on the head, each swinging on its own springs. */
function tuftField(items: Tuft[], o: { kind: "tuft" | "spike"; mat: "fur" | "skin" | "plastic"; stiff?: number; inset?: number; gravity?: number }) {
  return (rig: Rig) => {
    const geo = rig.track(o.kind === "tuft" ? tuftGeometry() : spikeGeometry());
    const extra = o.mat === "fur" ? { sheen: 0.55, sheenColor: new THREE.Color(0xffffff), bumpScale: 0.45 } : { roughness: 0.35, clearcoat: 0.5 };
    const mesh = new THREE.InstancedMesh(geo, rig.mat(o.mat, 0xffffff, null, extra), items.length);
    const col = new THREE.Color();
    const its = items.map((it, i) => {
      const d = new THREE.Vector3(...it.dir).normalize();
      const pos = rig.headDir(d).addScaledVector(d, -(o.inset ?? 0.05));
      const q = new THREE.Quaternion().setFromUnitVectors(UP, d).multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(...it.tip)));
      mesh.setColorAt(i, col.setHex(it.color));
      const k = 110 * (o.stiff ?? 1) * (0.8 + (i % 3) * 0.15);
      return { pos, q, size: it.size, w: it.width ?? 0.5, side: Math.sign(it.dir[0]) || 1, sx: new Spring(k, 0.18), sz: new Spring(k, 0.18), phase: i * 1.7 };
    });
    rig.head.add(mesh);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), wob = new THREE.Quaternion(), e = new THREE.Euler(), sc = new THREE.Vector3();
    rig.onTick(({ t, dt, spin, e: ex }) => {
      its.forEach((it, j) => {
        const bx = it.sx.step(spin.x * 0.05, dt);
        const bz = it.sz.step(-spin.z * 0.05 - spin.y * 0.035 * it.side + ex.roll * (o.gravity ?? 0), dt);
        e.set(bx + Math.sin(t * 1.3 + it.phase) * 0.025, 0, bz);
        wob.setFromEuler(e);
        q.copy(it.q).multiply(wob);
        sc.set(it.size * it.w, it.size, it.size * it.w);
        m.compose(it.pos, q, sc);
        mesh.setMatrixAt(j, m);
      });
      mesh.instanceMatrix.needsUpdate = true;
    });
  };
}

/**
 * A bird's beak that reads from the front: a wide upper beak, a lower beak
 * on a hinge that follows the jaw, and a dark mouth with a tongue between
 * them. (Used with a tiny hidden mouth, so the face still moves.)
 */
function beak(o: { y: number; color: number; width: number; length: number; height?: number; hook?: number; inside?: number }) {
  return (rig: Rig) => {
    const w = o.width, L = o.length, h = o.height ?? 0.55;
    const mat = rig.mat("plastic", o.color, null, { roughness: 0.32, clearcoat: 0.7, clearcoatRoughness: 0.2 });
    const make = (top: boolean, scale: number) => {
      const g = new THREE.ConeGeometry(w * scale, L * scale, 40, 8);
      g.rotateX(Math.PI / 2); // tip toward +z
      g.translate(0, 0, (L * scale) / 2);
      const pos = g.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < pos.count; i++) {
        let y = pos.getY(i);
        const z = pos.getZ(i) / (L * scale);
        if (top ? y < 0 : y > 0) y *= 0.18; else y *= h;
        // A hooked tip bends down.
        if (top && o.hook) y -= o.hook * w * z * z * 1.4;
        pos.setY(i, y);
      }
      g.computeVertexNormals();
      return rig.track(g);
    };
    const p = rig.frontAt(0, o.y);
    const base = new THREE.Group();
    base.position.copy(p).add(new THREE.Vector3(0, 0, -w * 0.35));
    base.rotation.x = 0.12;
    rig.head.add(base);
    const upper = new THREE.Mesh(make(true, 1), mat);
    base.add(upper);
    // Dark inside, then the lower beak on its hinge.
    const hinge = new THREE.Group();
    rig.head.add(hinge);
    const hingeAt = p.clone().add(new THREE.Vector3(0, -w * 0.05, -w * 0.35));
    hinge.position.copy(hingeAt);
    // Follow the skin (puffed cheeks push the beak out rather than swallow it).
    const skin = new THREE.Object3D();
    skin.position.copy(p);
    rig.head.add(skin);
    rig.anchor(skin, p);
    const basePos = base.position.clone(), off = new THREE.Vector3();
    const lower = new THREE.Mesh(make(false, 0.86), mat);
    hinge.add(lower);
    const insideG = rig.track(new THREE.SphereGeometry(1, 24, 16));
    const inside = new THREE.Mesh(insideG, rig.mat("skin", o.inside ?? 0x5a1420, null, { roughness: 0.6, clearcoat: 0 }));
    inside.scale.set(w * 0.82, w * 0.5, L * 0.42);
    inside.position.set(0, -w * 0.02, L * 0.16);
    base.add(inside);
    const tongue = new THREE.Mesh(insideG, rig.mat("skin", 0xf07890, null, { clearcoat: 0.5 }));
    tongue.scale.set(w * 0.5, w * 0.16, L * 0.3);
    tongue.position.set(0, w * 0.05, L * 0.2);
    hinge.add(tongue);
    rig.onTick(({ e }) => {
      const open = clamp(e.open * (1 - 0.8 * e.close) + e.funnel * 0.12, 0, 1);
      hinge.rotation.x = 0.12 + open * 0.7;
      off.copy(skin.position).sub(p);
      base.position.copy(basePos).add(off);
      // The lower beak also drops a little, so a wide open beak shows its inside.
      hinge.position.set(hingeAt.x, hingeAt.y - open * w * 0.35, hingeAt.z + open * w * 0.1).add(off);
      // A frown droops the whole beak (Rick's Build 52 review: no frown).
      const sad = clamp((e.frownP + e.frownN) / 2 - Math.max(0, (e.smileP + e.smileN) / 2) * 0.5, 0, 1);
      upper.rotation.x = -open * 0.16 + sad * 0.18;
      base.rotation.x = 0.12 + sad * 0.38;
      hinge.rotation.x += sad * 0.38;
      base.position.y -= sad * w * 0.22;
      hinge.position.y -= sad * w * 0.22;
      inside.visible = open > 0.04;
      tongue.visible = open > 0.2;
      const smile = (e.smileP + e.smileN) / 2 - (e.frownP + e.frownN) / 2;
      const sx = 1 + smile * 0.1 - e.pucker * 0.15 + e.puff * 0.05;
      base.scale.set(sx, 1, 1 + e.pucker * 0.18);
      hinge.scale.set(sx, 1, 1 + e.pucker * 0.18);
      // A smile tips the beak's corners up a little.
      base.rotation.z = ((e.smileP - e.smileN) - (e.frownP - e.frownN)) * 0.05;
      hinge.rotation.z = base.rotation.z;
    });
  };
}

// ── Unicorn ─────────────────────────────────────────────────────────────

const PASTELS = [0xFFB3D9, 0xC9A7FF, 0x9AD8FF, 0xA8F0C8, 0xFFE59A, 0xFFC4A8];

function unicornHorn(rig: Rig) {
  const g = rig.track(hornGeometry(0.1, 0.58, 0.04, 0.16));
  const mat = rig.mat("metal", 0xF6C64A, null, { metalness: 0.55, roughness: 0.25, clearcoat: 1, emissive: new THREE.Color(0x5a3a00), emissiveIntensity: 0.25 });
  const horn = new THREE.Mesh(g, mat);
  onHead(rig, horn, [0, 0.93, 0.36], 0.05, [0.12, 0, 0]);
  rig.head.add(horn);
  // A little sparkle at the tip.
  const star = new THREE.Mesh(rig.track(new THREE.OctahedronGeometry(0.035, 0)), new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false }));
  rig.materials.push(star.material as THREE.Material);
  star.position.set(0, 0.6, 0);
  horn.add(star);
  rig.onTick(({ t }) => {
    const k = 0.6 + 0.4 * Math.max(0, Math.sin(t * 2.2));
    star.scale.setScalar(k);
    star.rotation.y = t * 1.5;
  });
}

function unicornMane(rig: Rig) {
  const items: Tuft[] = [];
  // Forelock: puffs either side of the horn, leaning forward and out.
  [[0.16, 0.36], [-0.16, 0.36], [0.3, 0.2], [-0.3, 0.2], [0, 0.12]].forEach(([x, z], i) => {
    items.push({ dir: [x, 1, z], size: 0.34, tip: [0.55, 0, -x * 2.2], color: PASTELS[i % PASTELS.length], width: 0.55 });
  });
  // A crest over the top and down the back.
  for (let i = 0; i < 9; i++) {
    const a = -0.15 - i * 0.26;
    items.push({ dir: [(i % 2 ? 0.06 : -0.06), Math.cos(a), Math.sin(a)], size: 0.42 - i * 0.015, tip: [-1.0, 0, (i % 2 ? -0.2 : 0.2)], color: PASTELS[(i + 2) % PASTELS.length], width: 0.55 });
  }
  // Swept down the character's right side (the left of the screen), framing the face.
  for (let i = 0; i < 10; i++) {
    const b = 0.4 + i * 0.15;
    items.push({ dir: [-Math.sin(b), Math.cos(b), -0.1 - i * 0.025], size: 0.5 - i * 0.012, tip: [-0.15, 0, 1.2 + i * 0.05], color: PASTELS[(i + 4) % PASTELS.length], width: 0.7 });
    // A second layer just behind, for a thick mane.
    if (i % 2 === 0) items.push({ dir: [-Math.sin(b + 0.05), Math.cos(b + 0.05), -0.3 - i * 0.02], size: 0.46, tip: [-0.3, 0, 1.3], color: PASTELS[(i + 1) % PASTELS.length], width: 0.7 });
  }
  tuftField(items, { kind: "tuft", mat: "fur", stiff: 0.5, inset: 0.07, gravity: 0.5 })(rig);
}

const unicorn: Spec = {
  id: "unicorn",
  head: {
    color: 0xFCFAFF, center: [0, 0.02, 0], size: [0.88, 0.95, 0.88], shape: chubby(0.06),
    paint: (p, mix) => { blush(mix, p, 0.46, -0.16, 0xffa6c9, 0.35); },
    mat: "fur",
  },
  muzzle: {
    color: 0xF9D9E6, center: [0, -0.37, 0.42], size: [0.47, 0.36, 0.47], mat: "skin",
    paint: (p, mix) => { mix(0xF3C2D6, inside(ellipseD(p.x, p.y, 0, -0.58, 0.4, 0.12), 0.08) * 0.5); },
  },
  eyes: { x: 0.33, y: 0.13, size: 0.15, iris: 0x7d54c9, irisSize: 0.94, pupilSize: 0.55, lid: 0xEDE4F7, lash: 0x3a2450, open: 0.88, lower: 0.66 },
  brows: { color: 0xD8C8F2, x: 0.32, y: 0.37, w: 0.16, h: 0.05, tilt: 0.05 },
  nose: { kind: "nostrils", color: 0xC88AA4, hole: 0xB97895, y: -0.26, size: 0.055 },
  mouth: { y: -0.5, width: 0.2, drop: 0.3, smile: 0.45, teeth: "top", tongue: 0xf07a99 },
  ears: { kind: "pointy", color: 0xFCFAFF, inner: 0xF8C8DB, dir: [0.42, 0.88, -0.12], size: 0.19, spread: 0.32 },
  extras: [unicornMane, unicornHorn],
};

// ── Chicken ─────────────────────────────────────────────────────────────

function chickenComb(rig: Rig) {
  const mat = rig.mat("skin", 0xE8392E, null, { clearcoat: 0.5, roughness: 0.35 });
  const g = rig.track(new THREE.SphereGeometry(1, 24, 18));
  // Three lobes fanned across the front (so it reads as a comb face on), one behind.
  const lobes: Array<[number, number, number]> = [[0.22, 0, 0.21], [0.3, 0.15, 0.16], [0.3, -0.15, 0.16], [-0.2, 0, 0.17]];
  const top = rig.headDir(new THREE.Vector3(0, 1, 0));
  const pivot = new THREE.Group();
  pivot.position.copy(top);
  rig.head.add(pivot);
  for (const [a, x, s] of lobes) {
    const lobe = new THREE.Mesh(g, mat);
    const d = new THREE.Vector3(x, Math.cos(a), Math.sin(a)).normalize();
    const p = rig.headDir(d);
    lobe.position.copy(p).addScaledVector(d, s * 0.6).sub(top);
    lobe.scale.set(s * 0.72, s * 1.1, s * 0.85);
    lobe.quaternion.setFromUnitVectors(UP, d);
    pivot.add(lobe);
  }
  dangle(rig, pivot, 0.7, 0.8, 0.4);
}

function chickenWattle(rig: Rig) {
  const mat = rig.mat("skin", 0xE23A30, null, { clearcoat: 0.5, roughness: 0.35 });
  const g = rig.track(new THREE.SphereGeometry(1, 20, 16));
  g.translate(0, -1, 0);
  for (const side of [1, -1]) {
    const pivot = new THREE.Group();
    const p = rig.frontAt(side * 0.045, -0.2);
    pivot.position.copy(p).add(new THREE.Vector3(0, -0.02, 0.06));
    const drop = new THREE.Mesh(g, mat);
    drop.scale.set(0.055, 0.075, 0.045);
    pivot.add(drop);
    pivot.rotation.z = side * 0.18;
    rig.head.add(pivot);
    rig.anchor(pivot, p);
    dangle(rig, pivot, 0.5, 1.4, 0.7);
  }
}

const chicken: Spec = {
  id: "chicken",
  head: {
    color: 0xFFFDF8, center: [0, 0, 0], size: [0.86, 0.95, 0.86], shape: chubby(0.08), mat: "feather",
    paint: (p, mix) => { blush(mix, p, 0.44, -0.12, 0xffa0a0, 0.4); },
  },
  eyes: { x: 0.3, y: 0.17, size: 0.13, iris: 0x2b1a0e, irisSize: 0.95, pupilSize: 0.6, lid: 0xF3E9DC, lidMat: "feather", open: 0.88, lower: 0.66 },
  brows: { color: 0xE6D6C0, x: 0.3, y: 0.39, w: 0.15, h: 0.055, mat: "feather" },
  // The beak is an extra. The rig's mouth sits on a snout hidden inside the
  // head, low down, so the jaw still moves the chin and the puffed cheeks
  // fall below the eyes.
  muzzle: { color: 0xFFFDF8, center: [0, -0.24, 0.1], size: [0.25, 0.25, 0.3], mat: "feather" },
  mouth: { y: -0.24, width: 0.07, drop: 0.015, smile: 0.2, teeth: "none", tongue: null },
  extras: [beak({ y: -0.03, color: 0xFFBE2B, width: 0.24, length: 0.3, height: 0.78 }), chickenComb, chickenWattle],
};

// ── Owl ─────────────────────────────────────────────────────────────────

const owl: Spec = {
  id: "owl",
  head: {
    color: 0x9C6B43, center: [0, 0, 0], size: [0.98, 0.9, 0.86], shape: chubby(0.08), mat: "feather", mottle: 0.07,
    paint: (p, mix) => {
      if (p.z < -0.1) return;
      // Pale facial discs round the eyes, edged darker.
      const disc = Math.min(ellipseD(p.x, p.y, 0.33, 0.05, 0.3, 0.29), ellipseD(p.x, p.y, -0.33, 0.05, 0.3, 0.29));
      mix(0x6E4426, inside(disc - 0.035, 0.02) * 0.9);
      mix(0xEBD5B3, inside(disc, 0.02));
      // A lighter chest under the beak, with little feather marks.
      const chest = inside(ellipseD(p.x, p.y, 0, -0.72, 0.5, 0.42), 0.06);
      mix(0xD8BC92, chest);
      const n = noise3(p.x * 14, p.y * 14, p.z * 14);
      mix(0x8E6440, chest * smoothstep(0.62, 0.7, n) * 0.8);
    },
  },
  eyes: { x: 0.33, y: 0.06, size: 0.19, iris: 0xF59A23, irisSize: 0.95, pupilSize: 0.56, lid: 0xD9BC93, lidMat: "feather", open: 0.9, depth: 0.48, lower: 0.7 },
  brows: { color: 0x5E3A20, x: 0.31, y: 0.33, w: 0.24, h: 0.055, tilt: -0.12, mat: "feather" },
  muzzle: { color: 0x9C6B43, center: [0, -0.28, 0.1], size: [0.25, 0.25, 0.3], mat: "feather" },
  mouth: { y: -0.28, width: 0.06, drop: 0.015, smile: 0.2, teeth: "none", tongue: null },
  extras: [beak({ y: -0.1, color: 0xE8AE3C, width: 0.155, length: 0.23, height: 0.85, hook: 0.9 })],
  ears: { kind: "pointy", color: 0x7E5232, tip: 0x4A2E1A, dir: [0.56, 0.8, 0.02], size: 0.21, spread: 0.55, lean: 0.05, mat: "feather", stiff: 0.8 },
};

// ── Dragon ──────────────────────────────────────────────────────────────

const dragon: Spec = {
  id: "dragon",
  head: {
    color: 0x45BE8C, center: [0, 0, 0], size: [0.92, 0.9, 0.88], shape: chubby(0.06), mat: "skin", mottle: 0.04,
    paint: (p, mix) => {
      // Darker scales on top, a lighter throat.
      const n = noise3(p.x * 9, p.y * 9, p.z * 9);
      mix(0x2F9A6C, smoothstep(0.1, 0.7, p.y) * smoothstep(0.55, 0.75, n) * 0.6);
      mix(0xB8F0CF, inside(ellipseD(p.x, p.y, 0, -0.82, 0.55, 0.3), 0.08) * (p.z > -0.2 ? 1 : 0));
      blush(mix, p, 0.5, -0.14, 0xff9fb3, 0.25);
    },
  },
  muzzle: {
    color: 0x86DDB0, center: [0, -0.3, 0.52], size: [0.52, 0.34, 0.47], mat: "skin",
    paint: (p, mix) => { mix(0xA8EBC6, inside(ellipseD(p.x, p.y, 0, -0.5, 0.42, 0.12), 0.06)); },
  },
  eyes: { x: 0.34, y: 0.15, size: 0.15, iris: 0xF0B429, irisSize: 0.94, pupilSize: 0.5, lid: 0x3DB27F, lidMat: "skin", open: 0.86 },
  brows: { color: 0x268A5D, x: 0.33, y: 0.38, w: 0.22, h: 0.075, tilt: 0.04, mat: "skin" },
  nose: { kind: "nostrils", color: 0x1f5a40, hole: 0x1f4a35, y: -0.17, size: 0.05 },
  mouth: { y: -0.4, width: 0.25, drop: 0.33, smile: 0.45, teeth: "sharp", tongue: 0xf06a86, inside: 0x4a0f18 },
  ears: { kind: "side", color: 0x3DB27F, inner: 0x8EE0B6, dir: [0.82, 0.32, -0.12], size: 0.17, spread: 0.45, mat: "skin" },
  extras: [
    horns(0xF6E7C6, { dir: [0.36, 0.92, 0.1], r: 0.095, len: 0.44, bend: 0.5, out: 0.12, tip: [-0.3, 0, -0.32] }),
    ridge({ a0: 0.08, a1: -2.2, count: 9, kind: "spike", colors: [0xF6A23C, 0xF08A2A], mat: "plastic", size: (t) => 0.27 - t * 0.09, width: 0.6, lean: 0.45, inset: 0.03, stiff: 1.4 }),
  ],
};

// ── T. rex ──────────────────────────────────────────────────────────────

const trex: Spec = {
  id: "trex",
  head: {
    color: 0x6BBE45, center: [0, 0, 0], size: [0.94, 0.9, 0.9], shape: chubby(0.1), mat: "skin", mottle: 0.05,
    paint: (p, mix) => {
      // Darker stripes over the top and spots on the cheeks.
      const stripe = Math.sin(p.z * 9 + p.x * 1.5) * 0.5 + 0.5;
      mix(0x4C9A30, smoothstep(0.35, 0.75, p.y) * smoothstep(0.55, 0.8, stripe) * 0.7);
      const n = noise3(p.x * 7 + 3, p.y * 7, p.z * 7);
      mix(0x55A536, smoothstep(0.66, 0.72, n) * 0.6 * (p.y > -0.1 ? 1 : 0));
      blush(mix, p, 0.55, -0.12, 0xffa0a0, 0.25);
    },
  },
  muzzle: {
    color: 0x9AD873, center: [0, -0.3, 0.44], size: [0.63, 0.4, 0.5], mat: "skin",
    paint: (p, mix) => { mix(0xC4EBA4, inside(ellipseD(p.x, p.y, 0, -0.6, 0.55, 0.14), 0.06)); },
  },
  eyes: { x: 0.36, y: 0.2, size: 0.14, iris: 0xE6A01C, irisSize: 0.94, pupilSize: 0.52, lid: 0x62B43F, lidMat: "skin", open: 0.86 },
  brows: { color: 0x3E7F28, x: 0.35, y: 0.42, w: 0.24, h: 0.085, tilt: 0.06, mat: "skin" },
  nose: { kind: "nostrils", color: 0x2f5a1f, hole: 0x2a4a1c, y: -0.15, size: 0.055 },
  mouth: { y: -0.37, width: 0.36, drop: 0.36, smile: 0.35, teeth: "sharp", tongue: 0xef6f88, inside: 0x4a0f18 },
  extras: [
    ridge({ a0: 0.12, a1: -2.3, count: 10, kind: "spike", colors: [0xF2A43A, 0xE88B24], mat: "plastic", size: (t) => 0.24 - t * 0.08, width: 0.62, lean: 0.4, inset: 0.03, stiff: 1.4 }),
  ],
};

// ── Shark ───────────────────────────────────────────────────────────────

function sharkFin(rig: Rig) {
  const shape = new THREE.Shape();
  shape.moveTo(0.26, 0);
  shape.quadraticCurveTo(0.12, 0.34, -0.2, 0.58);
  shape.quadraticCurveTo(-0.16, 0.26, -0.3, 0);
  shape.lineTo(0.26, 0);
  const g = rig.track(new THREE.ExtrudeGeometry(shape, { depth: 0.08, bevelEnabled: true, bevelThickness: 0.05, bevelSize: 0.04, bevelSegments: 4, curveSegments: 16 }));
  g.translate(0, 0, -0.04);
  g.scale(1.2, 1.2, 1);
  g.rotateY(-Math.PI / 2);
  const fin = new THREE.Mesh(g, rig.mat("skin", 0x5E83A8));
  const pivot = new THREE.Group();
  const p = rig.headDir(new THREE.Vector3(0, 0.9, -0.45));
  pivot.position.copy(p).add(new THREE.Vector3(0, -0.06, 0));
  pivot.add(fin);
  pivot.rotation.x = -0.25;
  rig.head.add(pivot);
  dangle(rig, pivot, 0.9, 0.8);
}

const shark: Spec = {
  id: "shark",
  head: {
    color: 0x6F95BC, center: [0, 0, 0], size: [0.96, 0.9, 0.93], shape: chubby(0.06), mat: "skin", mottle: 0.03,
    paint: (p, mix) => {
      // White lower face, curving up at the sides.
      const line = -0.12 + 0.18 * p.x * p.x;
      mix(0xF4F7FA, smoothstep(line + 0.03, line - 0.03, p.y) * smoothstep(-0.55, -0.2, p.z));
      // Gill marks on each side.
      if (Math.abs(p.x) > 0.55 && p.y > -0.34 && p.y < 0.1) {
        let d = 1;
        for (const z0 of [-0.02, -0.15, -0.28]) d = Math.min(d, Math.abs(p.z - (z0 + 0.05 * Math.sin(p.y * 6))));
        mix(0x3E5F82, inside(d - 0.014, 0.008) * smoothstep(0.55, 0.7, Math.abs(p.x)));
      }
      blush(mix, p, 0.5, -0.08, 0xffa8b8, 0.25);
    },
  },
  eyes: { x: 0.37, y: 0.14, size: 0.13, iris: 0x1d2836, irisSize: 0.96, pupilSize: 0.6, lid: 0x6990B8, lidMat: "skin", open: 0.86 },
  brows: { color: 0x48688C, x: 0.36, y: 0.37, w: 0.2, h: 0.06, tilt: 0.06, mat: "skin" },
  nose: { kind: "nostrils", color: 0x3e5f82, hole: 0x3a5878, y: 0.0, size: 0.035, on: "head" },
  mouth: { y: -0.3, width: 0.38, on: "head", drop: 0.34, smile: 0.6, teeth: "sharp", tongue: 0xef7b95, inside: 0x5a1222 },
  extras: [sharkFin],
};

// ── Octopus ─────────────────────────────────────────────────────────────

function tentacles(rig: Rig) {
  const ARMS = 8, BEADS = 15;
  const g = rig.track(new THREE.SphereGeometry(1, 14, 10));
  const mesh = new THREE.InstancedMesh(g, rig.mat("skin", 0xffffff, null, { clearcoat: 0.4, roughness: 0.4 }), ARMS * BEADS);
  const base = new THREE.Color(0xD67AD9), tip = new THREE.Color(0xF2B3F1), col = new THREE.Color();
  for (let a = 0; a < ARMS; a++) for (let b = 0; b < BEADS; b++) mesh.setColorAt(a * BEADS + b, col.copy(base).lerp(tip, b / (BEADS - 1)));
  rig.head.add(mesh);
  const springs = Array.from({ length: ARMS }, () => new Spring(60, 0.2));
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), s = new THREE.Vector3();
  rig.onTick(({ t, dt, spin, e }) => {
    for (let a = 0; a < ARMS; a++) {
      // Spread round the bottom, the front pair parted so the chin shows.
      const ang = (a / ARMS) * Math.PI * 2 + Math.PI / ARMS;
      const sway = springs[a].step(-spin.y * 0.08 + e.roll * 0.3, dt);
      for (let b = 0; b < BEADS; b++) {
        const u = b / (BEADS - 1);
        const wave = Math.sin(t * 2.2 + a * 1.1 - u * 4) * 0.12 * u;
        const reach = 0.42 + u * 0.75;
        const curl = u * u * u * 0.55;
        const ang2 = ang + wave + sway * u;
        p.set(Math.cos(ang2) * reach, -0.72 - Math.sin(u * Math.PI * 0.7) * 0.4 + curl + e.open * 0.06 * (1 - u), Math.sin(ang2) * reach * 0.8 - 0.05);
        s.setScalar(0.15 * (1 - u * 0.72));
        q.identity();
        m.compose(p, q, s);
        mesh.setMatrixAt(a * BEADS + b, m);
      }
    }
    mesh.instanceMatrix.needsUpdate = true;
  });
}

const octopus: Spec = {
  id: "octopus",
  head: {
    color: 0xD67AD9, center: [0, 0.18, -0.02], size: [0.9, 1.0, 0.86], mat: "skin", mottle: 0.03,
    shape: (p) => {
      // A rounder top and a slightly narrower bottom.
      const k = clamp((p.y - 0.1) / 1.0, -1, 1);
      p.x *= 1 + 0.05 * k;
    },
    paint: (p, mix) => {
      const n = noise3(p.x * 6 + 7, p.y * 6, p.z * 6);
      mix(0xF2B0F3, smoothstep(0.66, 0.7, n) * smoothstep(0.1, 0.5, p.y) * 0.9);
      blush(mix, p, 0.44, -0.2, 0xff8fb6, 0.45);
    },
  },
  eyes: { x: 0.31, y: 0.02, size: 0.15, iris: 0x2a1430, irisSize: 0.95, pupilSize: 0.6, lid: 0xCB6BCF, lidMat: "skin", open: 0.88 },
  brows: { color: 0xB050B6, x: 0.3, y: 0.27, w: 0.15, h: 0.05, tilt: 0.05, mat: "skin" },
  mouth: { y: -0.3, width: 0.13, on: "head", drop: 0.2, smile: 0.5, teeth: "none", tongue: 0xf06a96, inside: 0x4a0f28 },
  extras: [tentacles],
};

export const FANTASY: Partial<Record<CharacterId, Spec>> = { unicorn, chicken, owl, dragon, trex, shark, octopus };
