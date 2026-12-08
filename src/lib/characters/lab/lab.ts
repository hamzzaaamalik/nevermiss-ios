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
