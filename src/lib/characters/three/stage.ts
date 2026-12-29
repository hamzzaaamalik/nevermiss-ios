import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import type { CharacterId } from "../characterBus";
import { copyFrame, emptyFrame, N_SHAPES, S, type FaceFrame } from "../faceShapes";
import { emptyExpr, exprFromFrame } from "./expr";
import { Rig } from "./rig";
import { SPECS } from "./species";

/**
 * Draws one character on one canvas (a video tile). Feed it the latest
 * face with setTarget(); call frame() on every animation frame. Readings
 * arrive about 15 times a second, so it eases toward each one; with no
 * face in view the character looks around and blinks on its own.
 */

// How fast each movement catches up (per second): blinks and the jaw must be quick.
const RATE = new Float32Array(N_SHAPES).fill(16);
for (const i of [S.eyeBlinkLeft, S.eyeBlinkRight]) RATE[i] = 40;
for (const i of [S.jawOpen, S.mouthClose, S.mouthFunnel, S.mouthPucker]) RATE[i] = 26;
for (const i of [S.eyeLookDownLeft, S.eyeLookDownRight, S.eyeLookInLeft, S.eyeLookInRight, S.eyeLookOutLeft, S.eyeLookOutRight, S.eyeLookUpLeft, S.eyeLookUpRight]) RATE[i] = 22;
const POSE_RATE = 12;

export class Stage {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(24, 1, 0.1, 50);
  private rig: Rig | null = null;
  private id: CharacterId | null = null;
  private envTex: THREE.Texture;
  private cur = emptyFrame();
  private target = emptyFrame();
  private idle = emptyFrame();
  private hasTarget = false;
  private expr = emptyExpr();
  private t = 0;
  private spin = new THREE.Vector3();
  private lastRot = new THREE.Vector3();
  private nextBlink = 2;
  private blinkUntil = 0;
  /** How much of the scene to fit in view (about the head plus ears). */
  fit = 1.6;
  /** Drawn over the live video (Rick's Dec 10 ask): the head is moved to
   *  the face from outside, so it turns about its own middle and does not
   *  drift with the head's position here. */
  placed = false;
  private headAt = new THREE.Vector3();

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, stencil: true, powerPreference: "low-power", preserveDrawingBuffer: false });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.setClearColor(0x000000, 0);
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const room = new RoomEnvironment();
    this.envTex = pmrem.fromScene(room, 0.04).texture;
    room.dispose();
    pmrem.dispose();
    this.scene.environment = this.envTex;
    this.scene.environmentIntensity = 0.55;

    const key = new THREE.DirectionalLight(0xfff3e4, 2.3);
    key.position.set(-2.2, 3, 4);
    const fill = new THREE.DirectionalLight(0xdfe8ff, 0.7);
    fill.position.set(3, 0.5, 2.5);
    const rim = new THREE.DirectionalLight(0xffffff, 2.2);
    rim.position.set(1.2, 2.5, -4);
    const rim2 = new THREE.DirectionalLight(0xffffff, 1.2);
    rim2.position.set(-2, -0.5, -3);
    const hemi = new THREE.HemisphereLight(0xffffff, 0x8a7a6a, 0.5);
    this.scene.add(key, fill, rim, rim2, hemi);
    this.camera.position.set(0, 0.05, 8);
    this.camera.lookAt(0, 0.05, 0);
  }

  get character(): CharacterId | null { return this.id; }

  setCharacter(id: CharacterId | null): void {
    if (id === this.id) return;
    const old = this.rig;
    this.id = id;
    this.rig = null;
    if (id) {
      const rig = new Rig(SPECS[id]);
      this.scene.add(rig.root);
      // Compile the new character while the old one still holds its shaders: most are shared, and
      // compiling them again was most of a switch's cost (about a second on an iPad-class machine).
      if (old) { old.root.visible = false; this.renderer.compile(this.scene, this.camera); }
      this.rig = rig;
    }
    if (old) { this.scene.remove(old.root); old.dispose(); }
  }

  /** The newest face (already mirrored if this tile is a mirror), or null when none is in view. */
  setTarget(f: FaceFrame | null): void {
    if (f && f.seen > 0.5) { copyFrame(this.target, f); this.hasTarget = true; }
    else this.hasTarget = false;
  }

  /** Jump straight to a face (no easing): for pictures and tests. */
  snap(f: FaceFrame): void {
    copyFrame(this.target, f);
    copyFrame(this.cur, f);
    this.hasTarget = true;
  }

  resize(w: number, h: number, dpr: number): void {
    if (!w || !h) return;
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(w, h, false);
    const aspect = w / h;
    this.camera.aspect = aspect;
    // Fit the head with its ears (about 1.55 units around its middle).
    const half = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    const fit = this.fit;
    const dist = aspect >= 1 ? fit / half : fit / (half * aspect);
    this.camera.position.set(0, 0.08, dist);
    this.camera.lookAt(0, 0.08, 0);
    this.camera.updateProjectionMatrix();
  }

  private makeIdle(dt: number): FaceFrame {
    const f = this.idle;
    const t = this.t;
    f.w.fill(0);
    f.yaw = Math.sin(t * 0.55) * 0.24 + Math.sin(t * 0.21) * 0.1;
    f.pitch = Math.sin(t * 0.4) * 0.07;
    f.roll = Math.sin(t * 0.47) * 0.06;
    f.x = f.y = f.z = 0;
    f.seen = 1;
    const look = Math.sin(t * 0.55 + 0.6);
    f.w[S.eyeLookOutLeft] = Math.max(0, look) * 0.5; f.w[S.eyeLookInRight] = Math.max(0, look) * 0.5;
    f.w[S.eyeLookInLeft] = Math.max(0, -look) * 0.5; f.w[S.eyeLookOutRight] = Math.max(0, -look) * 0.5;
    f.w[S.mouthSmileLeft] = f.w[S.mouthSmileRight] = 0.3 + Math.sin(t * 0.3) * 0.1;
    f.w[S.browInnerUp] = Math.max(0, Math.sin(t * 0.27) - 0.7) * 2;
    this.nextBlink -= dt;
    if (this.nextBlink <= 0) { this.blinkUntil = t + 0.16; this.nextBlink = 2.5 + Math.random() * 3; }
    if (t < this.blinkUntil) f.w[S.eyeBlinkLeft] = f.w[S.eyeBlinkRight] = 1;
    return f;
  }

  /** Advance by dt seconds and draw. */
  frame(dt: number): void {
    dt = Math.min(Math.max(dt, 0), 0.1);
    this.t += dt;
    if (!this.rig) { this.renderer.clear(); return; }
    const goal = this.hasTarget ? this.target : this.makeIdle(dt);
    const c = this.cur;
    for (let i = 0; i < N_SHAPES; i++) c.w[i] += (goal.w[i] - c.w[i]) * (1 - Math.exp(-RATE[i] * dt));
    const kp = 1 - Math.exp(-POSE_RATE * dt);
    c.yaw += (goal.yaw - c.yaw) * kp; c.pitch += (goal.pitch - c.pitch) * kp; c.roll += (goal.roll - c.roll) * kp;
    c.x += (goal.x - c.x) * kp; c.y += (goal.y - c.y) * kp; c.z += (goal.z - c.z) * kp;
    if (this.placed) c.x = c.y = c.z = 0;
    c.seen = 1;
    exprFromFrame(c, this.expr);
    // How fast the head is turning, for ears and manes.
    if (dt > 0) {
      const sx = (-c.pitch - this.lastRot.x) / dt, sy = (c.yaw - this.lastRot.y) / dt, sz = (-c.roll - this.lastRot.z) / dt;
      const k = 1 - Math.exp(-20 * dt);
      this.spin.x += (sx - this.spin.x) * k; this.spin.y += (sy - this.spin.y) * k; this.spin.z += (sz - this.spin.z) * k;
    }
    this.lastRot.set(-c.pitch, c.yaw, -c.roll);
    this.rig.update({ t: this.t, dt, e: this.expr, spin: this.spin });
    if (this.placed) {
      // Keep the head's middle still: the face tracking already moves it.
      this.rig.root.updateMatrixWorld(true);
      this.rig.head.getWorldPosition(this.headAt);
      this.rig.root.position.x -= this.headAt.x;
      this.rig.root.position.y -= this.headAt.y;
    }
    this.renderer.render(this.scene, this.camera);
  }

  /** Where the head's skin sits on the canvas when it faces straight on:
   *  its middle, half its width and half its height, as shares of the
   *  canvas (0..1 across and down). Null with no character. */
  headAnchor(): { x: number; y: number; rx: number; ry: number } | null {
    if (!this.rig) return null;
    const s = this.rig.headSurf;
    this.camera.updateMatrixWorld();
    const at = (x: number, y: number, z: number) => {
      const v = new THREE.Vector3(x, y, z).project(this.camera);
      return { x: (v.x + 1) / 2, y: (1 - v.y) / 2 };
    };
    const mid = at(s.c.x, s.c.y, s.c.z);
    const side = at(s.c.x + s.r.x, s.c.y, s.c.z);
    const top = at(s.c.x, s.c.y + s.r.y, s.c.z);
    return { x: mid.x, y: mid.y, rx: Math.abs(side.x - mid.x), ry: Math.abs(mid.y - top.y) };
  }

  dispose(): void {
    if (this.rig) { this.scene.remove(this.rig.root); this.rig.dispose(); this.rig = null; }
    this.envTex.dispose();
    this.renderer.dispose();
    // Hand the drawing context back at once: iPads allow only a few, and a
    // new one is made the next time a character shows.
    try { this.renderer.forceContextLoss(); } catch { /* already lost */ }
  }
}
