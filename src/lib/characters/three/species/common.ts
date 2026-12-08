import * as THREE from "three";
import { ellipseD, inside, type Mix } from "../paint";
import { Spring, type Rig } from "../rig";
import { clamp } from "../surface";

/** Extras and paint helpers shared by several characters. */

/** A mane of soft tufts round the face that swings with the head. */
export function mane(colors: number[], rings: Array<{ r: number; n: number; size: number; z: number }>, yOff = -0.05) {
  return (rig: Rig) => {
    const g = rig.track(new THREE.SphereGeometry(1, 18, 14));
    const pos = g.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i);
      const t = (y + 1) / 2;
      pos.setXYZ(i, pos.getX(i) * (1 - 0.45 * t * t), y * 1.05 + 0.75, pos.getZ(i) * 0.8 * (1 - 0.3 * t));
    }
    g.computeVertexNormals();
    const total = rings.reduce((a, r) => a + r.n, 0);
    const mesh = new THREE.InstancedMesh(g, rig.mat("fur", 0xffffff, null, { sheen: 0.45, sheenColor: new THREE.Color(0xffc080), bumpScale: 0.9 }), total);
    const base: Array<{ a: number; r: number; size: number; z: number; phase: number; spring: Spring }> = [];
    const col = new THREE.Color();
    let i = 0;
    rings.forEach((ring, ri) => {
      for (let k = 0; k < ring.n; k++) {
        const a = (k / ring.n) * Math.PI * 2 + ri * 0.21;
        base.push({ a, r: ring.r, size: ring.size * (0.9 + ((k * 7) % 5) * 0.05), z: ring.z, phase: k * 1.7 + ri, spring: new Spring(90, 0.2) });
        col.setHex(colors[(k + ri) % colors.length]);
        mesh.setColorAt(i++, col);
      }
    });
    rig.head.add(mesh);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), s = new THREE.Vector3(), p = new THREE.Vector3();
    rig.onTick(({ t, dt, spin, e: ex }) => {
      base.forEach((b, j) => {
        const sway = b.spring.step(-spin.y * 0.04 * Math.cos(b.a) - spin.x * 0.04 * Math.sin(b.a) - spin.z * 0.03, dt);
        const jaw = Math.sin(b.a) < -0.5 ? ex.open * 0.12 : 0;
        p.set(Math.cos(b.a) * b.r, Math.sin(b.a) * b.r + yOff - jaw, b.z);
        e.set(-0.35, 0, b.a - Math.PI / 2 + sway + Math.sin(t * 1.3 + b.phase) * 0.025);
        q.setFromEuler(e);
        s.setScalar(b.size);
        m.compose(p, q, s);
        mesh.setMatrixAt(j, m);
      });
      mesh.instanceMatrix.needsUpdate = true;
    });
  };
}

/** Fuller cheeks: the lower half of the head a little wider. */
export const chubby = (k = 0.1) => (p: THREE.Vector3) => {
  const t = clamp((0.25 - p.y) / 0.9, 0, 1);
  const w = t * t * (3 - 2 * t);
  p.x *= 1 + k * w;
  p.z *= 1 + k * 0.4 * w;
};

/** Rosy cheeks, painted on. */
export const blush = (mix: Mix, p: THREE.Vector3, x: number, y: number, color = 0xff8f9c, amount = 0.45) => {
  const d = Math.min(ellipseD(p.x, p.y, x, y, 0.13, 0.08), ellipseD(p.x, p.y, -x, y, 0.13, 0.08));
  if (p.z > 0) mix(color, inside(d, 0.06) * amount);
};

