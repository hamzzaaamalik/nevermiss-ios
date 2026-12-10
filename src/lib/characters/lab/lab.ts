/**
 * Development page for the characters (characters-lab.html): shows any
 * character with any face, so tests can take pictures of every expression
 * and record a demo. Not part of the app.
 */
import { CHARACTERS, characterBg, type CharacterId } from "../characterBus";
import { emptyFrame, S, type FaceFrame, type ShapeName } from "../faceShapes";
import { Stage } from "../three/stage";
import { FaceLandmarker, FilesetResolver } from "@mediapipe/tasks-vision";
import { FaceReader } from "../expressionTracker";
import { TongueReader } from "../tongueReader";
import { headBoxFromLandmarks } from "../../face-tracking/headBox";
import { SPECS } from "../three/species";

type Shapes = Partial<Record<ShapeName, number>>;
interface Pose { yaw?: number; pitch?: number; roll?: number; x?: number; y?: number; z?: number }

const tile = document.getElementById("tile") as HTMLDivElement;
const canvas = document.getElementById("c") as HTMLCanvasElement;
const label = document.getElementById("label") as HTMLDivElement;
const stage = new Stage(canvas);

function size(w: number, h: number) {
  tile.style.width = `${w}px`;
  tile.style.height = `${h}px`;
  stage.resize(w, h, Math.min(2, window.devicePixelRatio || 1));
}
size(600, 600);

function frameOf(shapes: Shapes, pose: Pose = {}): FaceFrame {
  const f = emptyFrame();
  for (const [k, v] of Object.entries(shapes)) f.w[S[k as ShapeName]] = v ?? 0;
  f.yaw = pose.yaw ?? 0; f.pitch = pose.pitch ?? 0; f.roll = pose.roll ?? 0;
  f.x = pose.x ?? 0; f.y = pose.y ?? 0; f.z = pose.z ?? 0;
  f.seen = 1;
  return f;
}

function setCharacter(id: CharacterId) {
  stage.setCharacter(id);
  const bg = characterBg(id);
  tile.style.background = `radial-gradient(circle at 50% 35%, ${bg[0]}, ${bg[1]})`;
  label.textContent = CHARACTERS.find(c => c.id === id)?.label ?? id;
}

let lm: FaceLandmarker | null = null;
const lab = {
  ids: CHARACTERS.map(c => c.id).filter(id => id in SPECS),
  size,
  /** Show `id` holding this face (springs settled). */
  show(id: CharacterId, shapes: Shapes = {}, pose: Pose = {}, settle = 1.2) {
    if (stage.character !== id) setCharacter(id);
    stage.snap(frameOf(shapes, pose));
    const steps = Math.ceil(settle * 60);
    for (let i = 0; i < steps; i++) stage.frame(1 / 60);
    return true;
  },
  /** Like show(), but returns the drawn picture straight from the canvas (WebKit on Windows can't screenshot 3D canvases). */
  snapshot(id: CharacterId, shapes: Shapes = {}, pose: Pose = {}) {
    lab.show(id, shapes, pose);
    stage.frame(1 / 60);
    return canvas.toDataURL("image/png");
  },
  /** Ease toward a face over `seconds`, drawing as it goes (for videos). */
  async play(steps: Array<{ id?: CharacterId; shapes?: Shapes; pose?: Pose; hold: number }>) {
    let last = performance.now();
    for (const s of steps) {
      if (s.id && stage.character !== s.id) setCharacter(s.id);
      stage.setTarget(frameOf(s.shapes ?? {}, s.pose ?? {}));
      const end = performance.now() + s.hold * 1000;
      while (performance.now() < end) {
        await new Promise(r => requestAnimationFrame(r));
        const now = performance.now();
        stage.frame((now - last) / 1000);
        last = now;
      }
    }
    return true;
  },
  /** Let it idle (no face in view) for `seconds`. */
  async idle(seconds: number) {
    stage.setTarget(null);
    let last = performance.now();
    const end = last + seconds * 1000;
    while (performance.now() < end) {
      await new Promise(r => requestAnimationFrame(r));
      const now = performance.now();
      stage.frame((now - last) / 1000);
      last = now;
    }
    return true;
  },
  /** Milliseconds to build each character (switching cost). */
  timeBuild() {
    const out: Record<string, number> = {};
    // Switch straight from one to the next, like a child tapping through the picker.
    for (const id of lab.ids) {
      const t0 = performance.now();
      stage.setCharacter(id as CharacterId);
      stage.frame(1 / 60);
      out[id] = Math.round(performance.now() - t0);
    }
    return out;
  },
  /** Milliseconds per drawn frame, averaged. */
  timeFrames(n = 120) {
    const t0 = performance.now();
    for (let i = 0; i < n; i++) stage.frame(1 / 60);
    return (performance.now() - t0) / n;
  },
  /** MediaPipe's raw answer for a picture: blendshape scores, head matrix, and our FaceFrame (sides already converted). */
  async detect(src: string) {
    const img = new Image();
    img.src = src;
    await img.decode();
    const landmarker: FaceLandmarker = lm ?? await FilesetResolver.forVisionTasks("/mediapipe/tasks-vision").then(fs => FaceLandmarker.createFromOptions(fs, {
      baseOptions: { modelAssetPath: "/mediapipe/face_landmarker.task", delegate: "CPU" },
      runningMode: "IMAGE", numFaces: 1, outputFaceBlendshapes: true, outputFacialTransformationMatrixes: true,
    }));
    lm = landmarker;
    const r = landmarker.detect(img);
    const scores: Record<string, number> = {};
    for (const c of r.faceBlendshapes?.[0]?.categories ?? []) scores[c.categoryName] = Math.round(c.score * 1000) / 1000;
    const pts = r.faceLandmarks?.[0] ?? [];
    const frame = new FaceReader().fromResult(r, 1000);
    return {
      found: pts.length > 0,
      scores,
      matrix: Array.from(r.facialTransformationMatrixes?.[0]?.data ?? []),
      // Image x of the nose tip and of the two eye centres, to know which side is which.
      noseX: pts[1]?.x, eyeA: pts[33]?.x, eyeB: pts[263]?.x,
      // Eye outlines (MediaPipe's numbering): 33/133/159/145 and 263/362/386/374.
      eyes: [33, 133, 159, 145, 263, 362, 386, 374].map(i => pts[i] ? [Math.round(pts[i].x * img.naturalWidth), Math.round(pts[i].y * img.naturalHeight)] : null),
      pose: frame ? { yaw: frame.yaw, pitch: frame.pitch, roll: frame.roll } : null,
    };
  },
  /**
   * The tongue finder on a photo (part of `crop` = [x, y, w, h]), as it is
   * or with a tongue painted on: "short" over the lower lip, "long" down
   * over the chin, "dark" an open mouth. Returns the scores, the head box,
   * and the picture with the spots it looked at.
   */
  async tongueTest(src: string, kind: "none" | "short" | "long" | "dark" = "none", crop?: [number, number, number, number], tone = 1) {
    const img = new Image();
    img.src = src;
    await img.decode();
    const [cx, cy, cw, ch] = crop ?? [0, 0, img.naturalWidth, img.naturalHeight];
    const c = document.createElement("canvas");
    c.width = cw; c.height = ch;
    const g = c.getContext("2d")!;
    g.drawImage(img, cx, cy, cw, ch, 0, 0, cw, ch);
    const landmarker: FaceLandmarker = lm ?? await FilesetResolver.forVisionTasks("/mediapipe/tasks-vision").then(fs => FaceLandmarker.createFromOptions(fs, {
      baseOptions: { modelAssetPath: "/mediapipe/face_landmarker.task", delegate: "CPU" },
      runningMode: "IMAGE", numFaces: 1, outputFaceBlendshapes: true, outputFacialTransformationMatrixes: true,
    }));
    lm = landmarker;
    const first = landmarker.detect(c).faceLandmarks?.[0];
    if (!first) return { found: false };
    const P = (i: number) => ({ x: first[i].x * cw, y: first[i].y * ch });
    if (kind !== "none") {
      const up = P(13), low = P(14), out = P(17), chin = P(152), r = P(61), l = P(291);
      const mw = Math.hypot(l.x - r.x, l.y - r.y);
      const ang = Math.atan2(l.y - r.y, l.x - r.x);
      const mid = { x: (up.x + low.x) / 2, y: (up.y + low.y) / 2 };
      g.save();
      g.translate(mid.x, mid.y);
      g.rotate(ang);
      if (kind === "dark") {
        g.fillStyle = "#2a0d10";
        g.beginPath(); g.ellipse(0, Math.hypot(chin.x - out.x, chin.y - out.y) * 0.12, mw * 0.36, Math.hypot(chin.x - out.x, chin.y - out.y) * 0.3, 0, 0, Math.PI * 2); g.fill();
      } else {
        const len = kind === "long" ? Math.hypot(chin.x - mid.x, chin.y - mid.y) * 0.78 : Math.hypot(out.x - mid.x, out.y - mid.y) * 1.25;
        const hw = mw * 0.3;
        // A tongue lit like the lips: the lower lip's own colour, lighter
        // in the middle and darker at the sides (`tone` < 1 darker).
        const lp = { x: (low.x + out.x) / 2, y: (low.y + out.y) / 2 };
        const d0 = g.getImageData(Math.round(lp.x) - 2, Math.round(lp.y) - 1, 5, 3).data;
        let R = 0, G = 0, B = 0;
        for (let i = 0; i < d0.length; i += 4) { R += d0[i]; G += d0[i + 1]; B += d0[i + 2]; }
        const nPx = d0.length / 4;
        const shade = (k: number) => `rgb(${Math.min(255, R / nPx * k * tone)},${Math.min(255, G / nPx * k * tone)},${Math.min(255, B / nPx * k * tone * 1.04)})`;
        const grad = g.createLinearGradient(-hw, 0, hw, 0);
        grad.addColorStop(0, shade(0.82)); grad.addColorStop(0.5, shade(1.12)); grad.addColorStop(1, shade(0.82));
        g.fillStyle = grad;
        g.beginPath();
        g.moveTo(-hw, -2);
        g.lineTo(-hw, len - hw);
        g.quadraticCurveTo(-hw, len, 0, len);
        g.quadraticCurveTo(hw, len, hw, len - hw);
        g.lineTo(hw, -2);
        g.closePath();
        g.fill();
        g.strokeStyle = "rgba(120,30,45,0.5)"; g.lineWidth = Math.max(1, hw * 0.08);
        g.beginPath(); g.moveTo(0, hw * 0.3); g.lineTo(0, len * 0.7); g.stroke();
      }
      g.restore();
    }
    const painted = c.toDataURL("image/png");
    // Find the face again on the painted picture, as the app would.
    const second = landmarker.detect(c).faceLandmarks?.[0] ?? first;
    const reader = new TongueReader();
    const dbg: Array<{ x: number; y: number; kind: string }> = [];
    const scores = reader.measure(c, cw, ch, second, dbg);
    const head = headBoxFromLandmarks(second, cw, ch);
    const d = (a: number, b: number) => Math.hypot((second[a].x - second[b].x) * cw, (second[a].y - second[b].y) * ch) / (head?.size || 1);
    const geo = { lower: +d(14, 17).toFixed(3), upper: +d(0, 13).toFixed(3), gap: +d(13, 14).toFixed(3), firstLower: +(Math.hypot((first[14].x - first[17].x) * cw, (first[14].y - first[17].y) * ch) / (head?.size || 1)).toFixed(3),
      tallOverWide: +(Math.hypot((first[10].x - first[152].x) * cw, (first[10].y - first[152].y) * ch, ((first[10].z ?? 0) - (first[152].z ?? 0)) * cw)
        / Math.hypot((first[234].x - first[454].x) * cw, (first[234].y - first[454].y) * ch, ((first[234].z ?? 0) - (first[454].z ?? 0)) * cw)).toFixed(3) };
    // Mark what was looked at.
    const Q = (i: number) => ({ x: second[i].x * cw, y: second[i].y * ch });
    void Q;
    if (head) { g.strokeStyle = "#ffe600"; g.lineWidth = 2; g.beginPath(); g.arc(head.x, head.y, head.size * 0.69, 0, Math.PI * 2); g.stroke(); }
    const colors: Record<string, string> = { skin: "#ffe600", lip: "#ff00ff", hit: "#ff2020", miss: "#2080ff" };
    for (const p of dbg) { g.fillStyle = colors[p.kind] ?? "#fff"; g.fillRect(p.x - 1, p.y - 1, 2, 2); }
    // A close-up of the mouth with the marks.
    const a = Q(61), b = Q(291), top = Q(2), bot = Q(152);
    const mw = Math.hypot(b.x - a.x, b.y - a.y);
    const zx = Math.min(a.x, b.x) - mw * 0.8, zy = top.y - mw * 0.1, zw = mw * 2.6, zh = bot.y - top.y + mw * 0.2;
    const z = document.createElement("canvas");
    z.width = 300; z.height = Math.round(300 * zh / zw);
    z.getContext("2d")!.drawImage(c, zx, zy, zw, zh, 0, 0, z.width, z.height);
    return { found: true, kind, scores, head, geo, img: c.toDataURL("image/jpeg", 0.85), zoom: z.toDataURL("image/png"), painted };
  },
  /** The picker picture: a happy face on a clear background, `px` square (a PNG data URL). */
  thumb(id: CharacterId, px = 96) {
    const c = document.createElement("canvas");
    c.width = c.height = px;
    const st = new Stage(c);
    st.fit = 1.25;
    st.resize(px, px, 1);
    st.setCharacter(id);
    st.snap(frameOf({ mouthSmileLeft: 0.7, mouthSmileRight: 0.7, jawOpen: 0.15, cheekSquintLeft: 0.2, cheekSquintRight: 0.2 }, { yaw: 0.12, pitch: 0.04 }));
    for (let i = 0; i < 70; i++) st.frame(1 / 60);
    const url = c.toDataURL("image/png");
    st.dispose();
    return url;
  },
  info() {
    const gl = stage.renderer.getContext();
    return { webgl2: gl instanceof WebGL2RenderingContext, calls: stage.renderer.info.render.calls, triangles: stage.renderer.info.render.triangles };
  },
};
(window as unknown as { lab: typeof lab }).lab = lab;
setCharacter((new URLSearchParams(location.search).get("c") as CharacterId) || "lion");
stage.frame(1 / 60);
document.title = "lab ready";
