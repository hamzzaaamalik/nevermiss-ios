import * as THREE from "three";
import type { CharacterId } from "../../characterBus";
import { ellipseD, inside, type Mix } from "../paint";
import { Spring, type Rig, type Spec } from "../rig";
import { clamp, frontPoint, smoothstep } from "../surface";
import { blush } from "./common";

/** Robot, alien, ghost, skull, poop: the less-animal ones. Friendly, never scary. */

// ── Shared extras ───────────────────────────────────────────────────────

interface AntennaOpts {
  /** Where on the head (direction from its middle). */
  dir: [number, number, number];
  length: number;
  radius: number;
  stalk: number;
  ball: number;
  ballSize: number;
  /** Lean outward (radians), mirrored for a pair. */
  spread?: number;
  /** Two antennas (one each side) instead of one in the middle. */
  pair?: boolean;
}

/** A springy antenna with a glowing ball that bounces as the head moves and brightens when talking. */
function antenna(o: AntennaOpts) {
  return (rig: Rig) => {
    const stalkG = rig.track(new THREE.CylinderGeometry(o.radius * 0.8, o.radius, o.length, 12, 1));
    stalkG.translate(0, o.length / 2, 0);
    const ballG = rig.track(new THREE.SphereGeometry(o.ballSize, 24, 16));
    const stalkM = rig.mat("metal", o.stalk, null, { metalness: 0.4, roughness: 0.3 });
    const ballM = rig.mat("glow", o.ball, null, { emissiveIntensity: 0.8, clearcoat: 1, clearcoatRoughness: 0.1 });
    const sides = o.pair ? [1, -1] : [0];
    for (const side of sides) {
      const d = new THREE.Vector3(side === 0 ? o.dir[0] : side * o.dir[0], o.dir[1], o.dir[2]).normalize();
      const at = rig.headDir(d);
      const pivot = new THREE.Group();
      pivot.position.copy(at).addScaledVector(d, -0.04);
      pivot.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d);
      const lean = new THREE.Group();
      lean.rotation.z = side === 0 ? 0 : -side * (o.spread ?? 0.25);
      const swing = new THREE.Group();
      swing.add(new THREE.Mesh(stalkG, stalkM));
      const ball = new THREE.Mesh(ballG, ballM);
      ball.position.y = o.length + o.ballSize * 0.6;
      swing.add(ball);
      lean.add(swing);
      pivot.add(lean);
      rig.head.add(pivot);
      const rx = new Spring(55, 0.12), rz = new Spring(55, 0.12);
      const phase = side * 1.3;
      rig.onTick(({ t, dt, spin, e }) => {
        const talk = clamp(e.open * 1.2 + e.funnel * 0.5, 0, 1);
        const wiggle = Math.sin(t * 14 + phase) * 0.06 * talk;
        swing.rotation.z = rz.step(-spin.z * 0.09 - spin.y * 0.05 + wiggle + Math.sin(t * 1.1 + phase) * 0.03, dt);
        swing.rotation.x = rx.step(spin.x * 0.09 + (e.browInner - (e.browDownP + e.browDownN) / 2) * -0.15, dt);
        ballM.emissiveIntensity = 0.7 + talk * 1.4 + Math.sin(t * 3 + phase) * 0.1;
      });
    }
  };
}

/**
 * A bolder lash line, so a shut eye reads as a clear curve on a pale lid
 * (the rig's lash is a thin eyeliner that vanishes on white or glossy faces).
 */
function boldLash(k: number) {
  return (rig: Rig) => {
    rig.head.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh || !(m.parent as THREE.Mesh | null)?.isMesh || !(m.geometry instanceof THREE.TorusGeometry)) return;
      const p = m.geometry.parameters;
      if (Math.abs(p.arc - Math.PI) > 1e-3) return;
      const g = rig.track(new THREE.TorusGeometry(p.radius, p.tube * k, 8, 40, Math.PI));
      g.rotateX(Math.PI / 2);
      g.scale(1, 0.6, 1);
      m.geometry = g;
    });
  };
}

/** Glowing bars inside the mouth that bounce while talking (a robot's voice). */
function equalizer(color: number, bars = 7) {
  return (rig: Rig) => {
    const m = rig.spec.mouth;
    const hw = m.width;
    const g = rig.track(new THREE.CapsuleGeometry(hw * 0.07, hw * 0.3, 4, 10));
    const mat = rig.mat("glow", color, null, {
      emissiveIntensity: 1.3,
      stencilWrite: true, stencilRef: 1, stencilFunc: THREE.EqualStencilFunc,
      stencilFail: THREE.KeepStencilOp, stencilZFail: THREE.KeepStencilOp, stencilZPass: THREE.KeepStencilOp,
      depthTest: false, depthWrite: false,
    });
    const mesh = new THREE.InstancedMesh(g, mat, bars);
    mesh.renderOrder = 3;
    mesh.frustumCulled = false;
    rig.head.add(mesh);
    const top = new THREE.Vector3(), bot = new THREE.Vector3(), a = new THREE.Vector3(), b = new THREE.Vector3();
    const mtx = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3();
    rig.onTick(({ t, e }) => {
      const talk = clamp(e.open * 1.4 + e.funnel * 0.6, 0, 1);
      mesh.visible = talk > 0.05;
      for (let i = 0; i < bars; i++) {
        const u = (i - (bars - 1) / 2) / ((bars - 1) / 2);
        const x = (m.x ?? 0) + u * hw * 0.75;
        // Upper lip stays, lower lip drops with the jaw.
        frontPoint(rig.mouthSurf, x, m.y + 0.005, a);
        rig.deform(a.x, a.y, a.z, top);
        frontPoint(rig.mouthSurf, x, m.y - hw * 0.2, b);
        rig.deform(b.x, b.y, b.z, bot);
        const gap = Math.max(0.001, top.y - bot.y - hw * 0.12);
        const bounce = 0.35 + 0.65 * Math.abs(Math.sin(t * 9 + i * 1.7) * Math.cos(t * 5.3 + i * 0.6));
        const h = gap * bounce;
        const midY = bot.y + hw * 0.12 + gap / 2;
        sc.set(1, Math.max(0.05, h / (hw * 0.44)), 1);
        mtx.compose(new THREE.Vector3(x, midY, (top.z + bot.z) / 2 - 0.02), q, sc);
        mesh.setMatrixAt(i, mtx);
      }
      mesh.instanceMatrix.needsUpdate = true;
      mat.emissiveIntensity = 1 + talk * 0.8;
    });
  };
}

/** The head's own mesh (the first soft part the rig made). */
const headMesh = (rig: Rig) => rig.head.children.find((c): c is THREE.Mesh => (c as THREE.Mesh).isMesh) ?? null;

/** Gentle floating bob (the head group, not the neck, so the rig's own turn still applies). */
function float(amount = 0.035, speed = 1.6) {
  return (rig: Rig) => {
    const y0 = rig.head.position.y;
    rig.onTick(({ t }) => { rig.head.position.y = y0 + Math.sin(t * speed) * amount; });
  };
}

/** Rounded-rectangle distance (negative inside). */
function rrect(x: number, y: number, cx: number, cy: number, hw: number, hh: number, r: number): number {
  const qx = Math.abs(x - cx) - hw + r, qy = Math.abs(y - cy) - hh + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

/** A small 3D flower (for the skull's hair). */
function flower(dir: [number, number, number], petal: number, middle: number, size: number) {
  return (rig: Rig) => {
    const d = new THREE.Vector3(...dir).normalize();
    const at = rig.headDir(d);
    const g = new THREE.Group();
    g.position.copy(at).addScaledVector(d, -0.01);
    g.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), d);
    const petalG = rig.track(new THREE.SphereGeometry(1, 20, 14));
    petalG.scale(size * 0.55, size * 0.34, size * 0.18);
    petalG.translate(size * 0.52, 0, 0);
    const pm = rig.mat("plastic", petal, null, { roughness: 0.35, clearcoat: 0.6, sheen: 0.4, sheenColor: new THREE.Color(0xffffff) });
    for (let i = 0; i < 6; i++) {
      const m = new THREE.Mesh(petalG, pm);
      m.rotation.z = (i / 6) * Math.PI * 2;
      g.add(m);
    }
    const mid = new THREE.Mesh(rig.track(new THREE.SphereGeometry(size * 0.3, 20, 14)), rig.mat("plastic", middle, null, { roughness: 0.4 }));
    mid.scale.z = 0.7;
    mid.position.z = size * 0.08;
    g.add(mid);
    rig.head.add(g);
    rig.onTick(({ t }) => { g.rotation.z = Math.sin(t * 0.9) * 0.08; });
  };
}

// ── Robot ───────────────────────────────────────────────────────────────

const ROBOT_METAL = 0xC2D7EE;
const robotPaint = (p: THREE.Vector3, mix: Mix) => {
  // Seam round the top of the head.
  mix(0x7f97b8, inside(Math.abs(p.y - 0.56) - 0.006, 0.005));
  if (p.z > 0.25) {
    // A lighter face plate with a thin seam and four rivets.
    const d = rrect(p.x, p.y, 0, -0.04, 0.64, 0.5, 0.2);
    mix(0xE6F0FA, inside(d, 0.012));
    mix(0x7f97b8, inside(Math.abs(d) - 0.006, 0.005));
    for (const [rx, ry] of [[-0.54, 0.36], [0.54, 0.36], [-0.54, -0.44], [0.54, -0.44]]) {
      mix(0x92a9c6, inside(Math.hypot(p.x - rx, p.y - ry) - 0.022, 0.006));
    }
    // Pink cheek lights.
    for (const s of [-1, 1]) mix(0xff7fa8, inside(Math.hypot(p.x - s * 0.47, p.y + 0.2) - 0.055, 0.012) * 0.9);
  }
};

function robotEars(rig: Rig) {
  const discG = rig.track(new THREE.CylinderGeometry(0.2, 0.22, 0.1, 40, 1));
  discG.rotateZ(Math.PI / 2);
  const ringG = rig.track(new THREE.TorusGeometry(0.13, 0.024, 10, 36));
  ringG.rotateY(Math.PI / 2);
  const boltG = rig.track(new THREE.SphereGeometry(0.05, 18, 12));
  const discM = rig.mat("metal", 0x9fb7d6, null, { metalness: 0.45, roughness: 0.28 });
  const ringM = rig.mat("glow", 0x6ff3ff, null, { emissiveIntensity: 1 });
  const boltM = rig.mat("metal", 0xe4edf7, null, { metalness: 0.5, roughness: 0.22 });
  const rings: THREE.Mesh[] = [];
  for (const side of [1, -1]) {
    const at = rig.headDir(new THREE.Vector3(side, 0.02, 0));
    const g = new THREE.Group();
    g.position.copy(at).add(new THREE.Vector3(side * 0.03, 0, 0));
    const disc = new THREE.Mesh(discG, discM);
    const ring = new THREE.Mesh(ringG, ringM);
    ring.position.x = side * 0.055;
    const bolt = new THREE.Mesh(boltG, boltM);
    bolt.position.x = side * 0.06;
    bolt.scale.set(0.6, 1, 1);
    g.add(disc, ring, bolt);
    rig.head.add(g);
    rings.push(ring);
  }
  rig.onTick(({ t, e }) => {
    const talk = clamp(e.open * 1.3, 0, 1);
    ringM.emissiveIntensity = 0.8 + talk * 1.2 + Math.sin(t * 2.4) * 0.15;
    for (const r of rings) r.rotation.x = t * 1.5;
  });
}

const robot: Spec = {
  id: "robot",
  head: { color: ROBOT_METAL, center: [0, 0.02, 0], size: [0.9, 0.84, 0.8], exp: 3.4, mat: "metal", paint: robotPaint, mottle: 0.015 },
  eyes: {
    x: 0.3, y: 0.08, size: 0.15, depth: 0.55,
    sclera: 0x15243b, iris: 0x58ecff, irisSize: 0.84, pupil: 0xf2ffff, pupilSize: 0.34, glow: true,
    lid: 0xDCE8F5, lidMat: "plastic", lash: 0x3f5878, open: 0.92, lower: 0.86,
  },
  brows: { color: 0x7d98bf, x: 0.3, y: 0.33, w: 0.21, h: 0.05, mat: "metal" },
  nose: { kind: "bead", color: 0xff6f8f, y: -0.14, size: 0.045, on: "head", mat: "glow" },
  mouth: { y: -0.4, width: 0.22, on: "head", drop: 0.28, smile: 0.3, inside: 0x0b1829, tongue: null, teeth: "none" },
  extras: [
    boldLash(2),
    antenna({ dir: [0, 1, 0], length: 0.28, radius: 0.032, stalk: 0x9fb7d6, ball: 0xff5f86, ballSize: 0.095 }),
    robotEars,
    equalizer(0x6ff3ff),
  ],
};

// ── Alien ───────────────────────────────────────────────────────────────

const ALIEN = 0x8EE6AE;
const alien: Spec = {
  id: "alien",
  head: {
    color: ALIEN, center: [0, 0.08, 0], size: [1.0, 0.98, 0.86], mat: "skin",
    // A big round top that narrows to a small chin.
    shape: (p) => {
      const t = smoothstep(0.25, -0.95, p.y);
      p.x *= 1 - 0.42 * t;
      p.z *= 1 - 0.12 * t;
    },
    paint: (p, mix) => {
      blush(mix, p, 0.36, -0.3, 0xff9fb8, 0.35);
      // A few darker freckles on the crown.
      for (const [fx, fy] of [[-0.25, 0.7], [0.12, 0.8], [0.35, 0.62], [-0.05, 0.6]]) {
        mix(0x6fcf93, inside(Math.hypot(p.x - fx, p.y - fy) - 0.04, 0.012) * (p.z > 0 ? 0.8 : 0));
      }
    },
  },
  eyes: {
    x: 0.34, y: 0.03, size: 0.2, depth: 0.45, scale: [1.3, 0.82, 0.75], tilt: 0.36,
    sclera: 0x07070c, iris: 0x2a1d4f, irisSize: 0.9, pupil: 0x040406, pupilSize: 0.55,
    lid: ALIEN, lidMat: "skin", lash: 0x2c7c51, open: 0.95, lower: 0.9,
  },
  brows: { color: 0x4fae74, x: 0.33, y: 0.3, w: 0.15, h: 0.035, tilt: 0.12, mat: "skin" },
  nose: { kind: "nostrils", color: 0x3f8a5e, hole: 0x3f8a5e, y: -0.22, size: 0.028, on: "head" },
  mouth: { y: -0.38, width: 0.22, on: "head", drop: 0.26, smile: 0.45, inside: 0x2b0f33, tongue: 0xc36be6, teeth: "none" },
  extras: [boldLash(1.6), antenna({ dir: [0.32, 1, -0.05], length: 0.3, radius: 0.024, stalk: 0x7fd89e, ball: 0xfff07a, ballSize: 0.085, spread: 0.3, pair: true })],
};

// ── Ghost ───────────────────────────────────────────────────────────────

const GHOST = 0xF5F7FF;
/** The ghost's tail: sways and swishes behind the head's movement. */
function ghostTail(rig: Rig) {
  const mesh = headMesh(rig);
  if (!mesh) return;
  const geo = mesh.geometry as THREE.BufferGeometry;
  const sx = new Spring(30, 0.18), sz = new Spring(30, 0.18);
  rig.onTick(({ t, dt, spin, e }) => {
    // The rig rewrote the skin from rest this frame, so adding to it never builds up.
    const swayX = sx.step(-spin.y * 0.12 - spin.z * 0.1 + e.x * -0.1, dt) + Math.sin(t * 1.7) * 0.06;
    const swayZ = sz.step(spin.x * 0.08, dt) + Math.sin(t * 1.3 + 1) * 0.03;
    const pos = geo.attributes.position as THREE.BufferAttribute;
    const arr = pos.array as Float32Array;
    for (let i = 0; i < arr.length; i += 3) {
      const y = arr[i + 1];
      if (y > -0.3) continue;
      const k = smoothstep(-0.3, -1.15, y);
      const w = k * k;
      arr[i] += swayX * w + Math.sin(t * 3 + Math.atan2(arr[i], arr[i + 2]) * 3) * 0.012 * w;
      arr[i + 2] += swayZ * w;
    }
    pos.needsUpdate = true;
    geo.computeVertexNormals();
  });
}

/** Two little stubby arms that wave when talking. */
function ghostArms(rig: Rig) {
  const g = rig.track(new THREE.SphereGeometry(1, 24, 16));
  g.scale(0.11, 0.2, 0.1);
  g.translate(0, -0.15, 0);
  const m = rig.mat("ghost", GHOST);
  for (const side of [1, -1]) {
    const pivot = new THREE.Group();
    pivot.position.copy(rig.headDir(new THREE.Vector3(side, -0.55, 0.25))).add(new THREE.Vector3(side * -0.04, 0, 0));
    const arm = new THREE.Mesh(g, m);
    pivot.add(arm);
    rig.head.add(pivot);
    const s = new Spring(70, 0.2);
    rig.onTick(({ t, dt, e, spin }) => {
      const talk = clamp(e.open + (side > 0 ? e.smileP : e.smileN) * 0.4, 0, 1);
      const wave = s.step(-spin.z * 0.08 + talk * 0.5, dt);
      pivot.rotation.z = side * (0.55 + wave + Math.sin(t * 2.2 + side) * 0.08);
    });
  }
}

const ghost: Spec = {
  id: "ghost",
  head: {
    color: GHOST, center: [0, 0.06, 0], size: [0.84, 0.92, 0.78], mat: "ghost", mottle: 0.02,
    // Round on top, flowing down into a wide scalloped tail that curls to one side.
    shape: (p) => {
      const t = smoothstep(-0.2, -0.86, p.y);
      if (t <= 0) return;
      const a = Math.atan2(p.x, p.z);
      const flare = 1 + 0.24 * t + 0.07 * t * t * Math.sin(a * 6 + 0.4);
      p.x *= flare; p.z *= flare;
      p.y -= 0.22 * t * t + 0.07 * t * t * t * Math.cos(a * 6 + 0.4);
      p.x += 0.12 * t * t * t;
    },
    paint: (p, mix) => {
      blush(mix, p, 0.33, -0.08, 0xff9fbf, 0.42);
      // A soft cool shade low on the tail.
      mix(0xc9d0f5, smoothstep(-0.5, -1.1, p.y) * 0.5);
    },
  },
  eyes: {
    x: 0.25, y: 0.14, size: 0.11, depth: 0.3, scale: [0.85, 1.32, 0.8],
    sclera: 0x0d0d17, iris: 0x1b1b33, irisSize: 0.9, pupil: 0x07070c, pupilSize: 0.5,
    lid: GHOST, lidMat: "ghost", lash: 0x241f3d, open: 0.96, lower: 0.92,
  },
  brows: { color: 0x8a93cc, x: 0.26, y: 0.36, w: 0.13, h: 0.045, mat: "skin" },
  mouth: { y: -0.16, width: 0.13, on: "head", drop: 0.24, smile: 0.4, inside: 0x1c1030, tongue: 0xff8fb0, teeth: "none" },
  extras: [boldLash(2.8), ghostTail, ghostArms, float(0.04, 1.5)],
};

// ── Skull (a friendly sugar skull) ──────────────────────────────────────

const SOCKET = 0x2b1e3b;
const BONE = 0xF4EEDD;
const skullPaint = (p: THREE.Vector3, mix: Mix) => {
  if (p.z < 0) return;
  // Round eye sockets with a ring of little dots.
  for (const s of [-1, 1]) {
    const cx = s * 0.32, cy = 0.06;
    mix(SOCKET, inside(ellipseD(p.x, p.y, cx, cy, 0.19, 0.18), 0.012));
    const dx = p.x - cx, dy = p.y - cy;
    const r = Math.hypot(dx, dy);
    if (Math.abs(r - 0.255) < 0.05) {
      const step = (Math.PI * 2) / 12;
      const k = Math.round(Math.atan2(dy, dx) / step);
      const ax = cx + Math.cos(k * step) * 0.255, ay = cy + Math.sin(k * step) * 0.255;
      mix(k % 2 === 0 ? 0x2fc4c0 : 0xff6f9f, inside(Math.hypot(p.x - ax, p.y - ay) - 0.022, 0.006));
    }
  }
  // A flower on the forehead.
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 + 0.3;
    mix(0xff6f9f, inside(ellipseD(p.x, p.y, Math.cos(a) * 0.075, 0.5 + Math.sin(a) * 0.075, 0.06, 0.034, a), 0.008));
  }
  mix(0xffd447, inside(Math.hypot(p.x, p.y - 0.5) - 0.04, 0.008));
  // An upside-down heart for a nose.
  const heart = Math.min(
    Math.hypot(p.x - 0.034, p.y + 0.1) - 0.04,
    Math.hypot(p.x + 0.034, p.y + 0.1) - 0.04,
    ellipseD(p.x, p.y, 0, -0.14, 0.05, 0.06),
  );
  mix(SOCKET, inside(heart, 0.008));
  // Stitch lines across the mouth (the smile line itself is the rig's mouth).
  for (let i = -3; i <= 3; i++) {
    const x = i * 0.062;
    const y0 = -0.42 + 0.03 * (x / 0.24) * (x / 0.24);
    if (Math.abs(p.y - y0) < 0.05) mix(0x6d5b78, inside(Math.abs(p.x - x) - 0.006, 0.004) * smoothstep(0.05, 0.03, Math.abs(p.y - y0)));
  }
  // Swirly cheeks.
  blush(mix, p, 0.48, -0.24, 0xff8fb8, 0.5);
};

const skull: Spec = {
  id: "skull",
  head: {
    color: BONE, center: [0, 0.04, 0], size: [0.92, 0.95, 0.88], mat: "bone", paint: skullPaint, mottle: 0.03,
    // A narrower jaw under round cheekbones.
    shape: (p) => {
      const t = smoothstep(-0.15, -0.9, p.y);
      p.x *= 1 - 0.2 * t;
      p.z *= 1 - 0.06 * t;
    },
  },
  eyes: {
    x: 0.32, y: 0.06, size: 0.12, depth: 0.6,
    sclera: 0x1d1428, iris: 0xffc94d, irisSize: 0.62, pupil: 0xfff6d2, pupilSize: 0.42, glow: true,
    lid: SOCKET, lidMat: "skin", lash: 0xffc94d, open: 0.9, lower: 0.85,
  },
  brows: { color: 0x2fc4c0, x: 0.32, y: 0.33, w: 0.2, h: 0.05, mat: "plastic" },
  mouth: { y: -0.42, width: 0.24, on: "head", drop: 0.28, smile: 0.35, inside: 0x1d1028, tongue: null, teeth: "both", teethColor: 0xfffbf0 },
  extras: [boldLash(2.4), flower([0.55, 0.72, 0.32], 0xff6f9f, 0xffd447, 0.15), flower([-0.32, 0.86, 0.24], 0x7c6cff, 0xffd447, 0.11)],
};

// ── Poop (a happy swirl) ────────────────────────────────────────────────

const POOP_Y = -0.05;
const POOP_PITCH = 0.36;
/** The swirl: one turn rises one tier, so the groove runs round without a seam. */
const poopPhase = (p: THREE.Vector3) => (2 * Math.PI * (p.y - POOP_Y)) / POOP_PITCH + Math.atan2(p.x, p.z);
const poopShape = (p: THREE.Vector3) => {
  const yl = p.y - POOP_Y;
  const env = 1 - 0.42 * smoothstep(-0.8, 0.95, yl);
  const s = env * (1 + 0.075 * Math.cos(poopPhase(p)));
  p.x *= s; p.z *= s;
};

function poopCurl(rig: Rig) {
  const g = rig.track(new THREE.ConeGeometry(0.2, 0.5, 28, 12));
  const pos = g.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const t = (pos.getY(i) + 0.25) / 0.5;
    pos.setX(i, pos.getX(i) + 0.22 * Math.pow(t, 2.4));
    pos.setY(i, pos.getY(i) - 0.06 * Math.pow(t, 3));
  }
  g.translate(0, 0.2, 0);
  g.computeVertexNormals();
  const m = rig.mat("plastic", 0x8B5A2B, null, { roughness: 0.3, clearcoat: 0.9, clearcoatRoughness: 0.12 });
  const pivot = new THREE.Group();
  pivot.position.copy(rig.headDir(new THREE.Vector3(0, 1, 0))).add(new THREE.Vector3(0, -0.06, 0));
  const curl = new THREE.Mesh(g, m);
  curl.rotation.y = -0.4;
  pivot.add(curl);
  rig.head.add(pivot);
  const rx = new Spring(60, 0.15), rz = new Spring(60, 0.15);
  rig.onTick(({ t, dt, spin, e }) => {
    pivot.rotation.z = rz.step(-spin.z * 0.08 - spin.y * 0.04 + Math.sin(t * 1.2) * 0.04, dt);
    pivot.rotation.x = rx.step(spin.x * 0.08 - e.browInner * 0.12, dt);
  });
}

const poop: Spec = {
  id: "poop",
  head: {
    color: 0x8B5A2B, center: [0, POOP_Y, 0], size: [1.0, 0.95, 0.9], mat: "plastic", mottle: 0.04, shape: poopShape,
    paint: (p, mix) => {
      const c = Math.cos(poopPhase(p));
      mix(0x5a3518, smoothstep(-0.35, -0.95, c) * 0.7);
      mix(0xa8743f, smoothstep(0.55, 1, c) * 0.45);
      blush(mix, p, 0.46, -0.2, 0xff8f9c, 0.4);
    },
  },
  eyes: {
    x: 0.3, y: 0.13, size: 0.17, depth: 0.42,
    sclera: 0xffffff, iris: 0x2a1a10, irisSize: 0.56, pupil: 0x080808, pupilSize: 0.62,
    lid: 0x8B5A2B, lidMat: "skin", lash: 0x2e1a0c, open: 0.9, lower: 0.86,
  },
  brows: { color: 0x2a160a, x: 0.3, y: 0.4, w: 0.19, h: 0.065, mat: "skin" },
  mouth: { y: -0.4, width: 0.27, on: "head", drop: 0.3, smile: 0.7, inside: 0x3a0d14, tongue: 0xff6f8a, teeth: "top" },
  extras: [boldLash(2.2), poopCurl],
};

export const ODD: Partial<Record<CharacterId, Spec>> = { robot, alien, ghost, skull, poop };
