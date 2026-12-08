import type { CharacterId } from "../../characterBus";
import { ellipseD, inside } from "../paint";
import type { Spec } from "../rig";
import { blush, chubby, mane } from "./common";

/** The first three (Build 44 had a flat lion and panda). */

const lion: Spec = {
  id: "lion",
  head: {
    color: 0xF0B04C, center: [0, 0, 0], size: [0.94, 0.93, 0.9], shape: chubby(0.1),
    paint: (p, mix) => { mix(0xF9D48A, inside(ellipseD(p.x, p.y, 0, -0.05, 0.55, 0.45), 0.25) * (p.z > 0 ? 0.6 : 0)); },
  },
  muzzle: { color: 0xFCE6BD, center: [0, -0.3, 0.5], size: [0.46, 0.34, 0.42] },
  eyes: { x: 0.33, y: 0.1, size: 0.16, iris: 0x8a5521, irisSize: 0.93, pupilSize: 0.55, lid: 0xE8A645, open: 0.86 },
  brows: { color: 0xB86A22, x: 0.32, y: 0.34, w: 0.2, h: 0.055, tilt: 0.08 },
  nose: { kind: "button", color: 0x5a2c1c, y: -0.12, size: 0.11 },
  mouth: { y: -0.41, width: 0.2, drop: 0.3, smile: 0.35, teeth: "top", tongue: 0xe8667c },
  ears: { kind: "round", color: 0xE09A3C, inner: 0xF6D29A, dir: [0.6, 0.8, 0.12], size: 0.2, spread: 0.45 },
  extras: [mane([0xB2521A, 0x9A4214, 0xC4621F, 0xA84B17], [
    { r: 1.0, n: 26, size: 0.27, z: -0.38 },
    { r: 0.92, n: 22, size: 0.24, z: -0.22 },
    { r: 0.84, n: 18, size: 0.2, z: -0.06 },
  ])],
};

const panda: Spec = {
  id: "panda",
  head: {
    color: 0xF6F6F2, center: [0, 0, 0], size: [0.96, 0.9, 0.9], shape: chubby(0.12),
    paint: (p, mix) => {
      if (p.z < 0) return;
      const d = Math.min(ellipseD(p.x, p.y, 0.34, 0.06, 0.2, 0.15, -0.55), ellipseD(p.x, p.y, -0.34, 0.06, 0.2, 0.15, 0.55));
      mix(0x202126, inside(d, 0.02));
    },
  },
  muzzle: { color: 0xFFFFFF, center: [0, -0.3, 0.5], size: [0.4, 0.3, 0.4] },
  eyes: { x: 0.33, y: 0.08, size: 0.12, iris: 0x3a2618, irisSize: 0.94, pupilSize: 0.55, lid: 0x202126, open: 0.88 },
  nose: { kind: "button", color: 0x17171b, y: -0.14, size: 0.1 },
  mouth: { y: -0.4, width: 0.18, drop: 0.28, smile: 0.3, teeth: "top", tongue: 0xe8667c },
  ears: { kind: "round", color: 0x202126, dir: [0.6, 0.76, -0.06], size: 0.22, spread: 0.35 },
};

const puppy: Spec = {
  id: "puppy",
  head: {
    color: 0xFBF3E6, center: [0, 0, 0], size: [0.93, 0.93, 0.9], shape: chubby(0.08),
    paint: (p, mix) => {
      if (p.z > -0.2) mix(0xC9884B, inside(ellipseD(p.x, p.y, 0.36, 0.14, 0.27, 0.24, 0.3), 0.05));
      blush(mix, p, 0.5, -0.18, 0xffa0a8, 0.3);
    },
  },
  muzzle: { color: 0xF4E2CA, center: [0, -0.29, 0.5], size: [0.45, 0.33, 0.43] },
  eyes: { x: 0.32, y: 0.11, size: 0.14, iris: 0x4a2a16, irisSize: 0.94, pupilSize: 0.6, lid: 0xF6EBDB, lidP: 0xC9884B, open: 0.88 },
  brows: { color: 0xC9884B, x: 0.3, y: 0.34, w: 0.13, h: 0.075, tilt: 0.05 },
  nose: { kind: "button", color: 0x1e1a1c, y: -0.11, size: 0.13 },
  mouth: { y: -0.41, width: 0.2, drop: 0.31, smile: 0.4, teeth: "top", tongue: 0xf07a8c },
  ears: { kind: "floppy", color: 0xB07040, dir: [0.72, 0.62, 0.02], size: 0.32, spread: 0.5, inset: 0.02 },
};

export const CORE: Partial<Record<CharacterId, Spec>> = { lion, panda, puppy };
