import { useEffect, useRef, useState } from "react";
import { characterBg, characterBus, frameToLegacy, legacyCharacter, makeCharMsg, readCharMsg, type CharacterId } from "./characterBus";
import { emptyFrame, mirrorFrame, type FaceFrame } from "./faceShapes";
import { FaceReader, getExpressionTracker } from "./expressionTracker";
import { drawCharacter } from "./drawCharacter";
import * as FaceTracker from "../face-tracking/FaceTracker";
import { headOnElement, videoFit, type HeadBox } from "../face-tracking/headBox";
import { OneEuro } from "../face-tracking/oneEuro";

/**
 * Draws a character over a video tile (Build 44; 3D in Build 45; over the
 * live video in Build 46).
 *  - "local": this iPad's own tile. Reads the face from the tile's video,
 *    draws the character like a mirror, and sends the face to the other iPad.
 *  - "remote": the other person's tile. Draws whatever character and face
 *    the other iPad sends; nothing shows until it does.
 * Rick's Dec 10 ask: the live video stays and the character covers the
 * person's head, wherever it is in the picture. This iPad finds the head in
 * the picture it shows (its own camera, or the other person's video), so
 * the character sits on the face as it is drawn, whatever the call's delay.
 * The pastel backdrop with the character in the middle is still used when
 * there is no picture (camera off) or the face finder can't load.
 * The 3D drawing code loads the first time a character is picked. If the
 * iPad can't draw in 3D, the Build 44 flat drawing (lion or panda) is used.
 */
const MIN_READ_MS = 50;
const MAX_READ_MS = 110;
const MIN_SEND_MS = 50;
const REMOTE_STALE_MS = 2500;
/** Keep the character where the head was for this long after losing it. */
const HOLD_MS = 700;
/** The character's head covers this much of the face: its height over the
 *  person's forehead-to-chin, and its width over the same. */
const COVER_TALL = 1.34;
const COVER_WIDE = 0.99;
/** How much of the scene the head's canvas holds (ears, horns, manes). */
const PLACED_FIT = 2.1;
/** Seconds of the head's own movement to lead by, making up for the time
 *  finding the face takes. */
const LEAD_S = 0.05;
/** How fast the drawn head catches up with the face (per second). */
const FOLLOW_RATE = 22;

type StageModule = typeof import("./three/stage");
let stageModule: Promise<StageModule> | null = null;
const loadStage = () => (stageModule ??= import("./three/stage"));

type Finder = "loading" | "ok" | "failed";

/** The character the other iPad is showing right now (null for none). */
export function useRemoteCharacter(): CharacterId | null {
  const [id, setId] = useState<CharacterId | null>(null);
  useEffect(() => {
    let last = 0;
    const off = characterBus.subscribe(m => { last = Date.now(); setId(readCharMsg(m).id); });
    const t = window.setInterval(() => { if (last && Date.now() - last > REMOTE_STALE_MS) setId(null); }, 1000);
    return () => { off(); window.clearInterval(t); };
  }, []);
  return id;
}

export function CharacterLayer({ mode, character }: { mode: "local" | "remote"; character?: CharacterId | null }) {
  const boxRef = useRef<HTMLDivElement | null>(null);
  const glRef = useRef<HTMLCanvasElement | null>(null);
  const flatRef = useRef<HTMLCanvasElement | null>(null);
  const [remoteChar, setRemoteChar] = useState<CharacterId | null>(null);
  const [flat, setFlat] = useState(false);
  const [glKey, setGlKey] = useState(0);
  const [placed, setPlaced] = useState(false);
  const shown = mode === "local" ? character ?? null : remoteChar;
  const frameRef = useRef<FaceFrame | null>(null);
  const shownRef = useRef<CharacterId | null>(shown);
  shownRef.current = shown;
  const lastMsgRef = useRef(0);
  /** The head in this tile's picture, newest first. */
  const headRef = useRef<{ box: HeadBox; at: number } | null>(null);
  const finderRef = useRef<Finder>("loading");
  const visible = !!shown;
  const findVideo = () => boxRef.current?.parentElement?.querySelector("video") ?? null;

  // The other iPad's character and face.
  useEffect(() => {
    if (mode !== "remote") return;
    const off = characterBus.subscribe(m => {
      lastMsgRef.current = Date.now();
      const { id, frame } = readCharMsg(m);
      setRemoteChar(id);
      if (frame) frameRef.current = frame;
    });
    const t = window.setInterval(() => { if (Date.now() - lastMsgRef.current > REMOTE_STALE_MS) setRemoteChar(null); }, 1000);
    return () => { off(); window.clearInterval(t); };
  }, [mode]);

  // This iPad: read the face and send it. The same reading says where the
  // head is in the picture.
  useEffect(() => {
    if (mode !== "local") return;
    if (!character) { characterBus.send(makeCharMsg(null, null)); return; }
    let alive = true;
    let timer = 0;
    let lastSend = 0;
    const reader = new FaceReader();
    const away = emptyFrame();
    void getExpressionTracker().then(lm => {
      if (!alive) return;
      finderRef.current = lm ? "ok" : "failed";
      let wait = 80;
      const step = () => {
        if (!alive) return;
        const video = findVideo();
        const t0 = performance.now();
        const read = lm && video ? reader.read(lm, video) : null;
        if (read && reader.head) headRef.current = { box: reader.head, at: performance.now() };
        // Read as often as this iPad comfortably can.
        wait = Math.min(MAX_READ_MS, Math.max(MIN_READ_MS, (performance.now() - t0) * 1.8));
        const frame = read ?? away;
        frameRef.current = frame;
        const now = Date.now();
        if (now - lastSend >= MIN_SEND_MS) {
          lastSend = now;
          characterBus.send(makeCharMsg(character, frame));
        }
        timer = window.setTimeout(step, wait);
      };
      step();
    });
    return () => { alive = false; window.clearTimeout(timer); characterBus.send(makeCharMsg(null, null)); };
  }, [mode, character]);

  // The other person's tile: find their head in the video this iPad shows.
  useEffect(() => {
    if (mode !== "remote" || !visible || flat) return;
    let alive = true;
    let timer = 0;
    let tracker: Awaited<ReturnType<typeof FaceTracker.getInstance>> = null;
    const release = FaceTracker.claimDetector();
    void FaceTracker.getInstance().then(t => {
      if (!alive) return;
      tracker = t;
      finderRef.current = t ? "ok" : "failed";
    });
    const step = () => {
      if (!alive) return;
      const video = findVideo();
      if (tracker && video) {
        const pose = tracker.detect(video);
        if (pose?.head) headRef.current = { box: pose.head, at: performance.now() };
      }
      timer = window.setTimeout(step, FaceTracker.detectIntervalMs());
    };
    step();
    return () => { alive = false; window.clearTimeout(timer); release(); };
  }, [mode, visible, flat]);

  // Draw in 3D (one renderer for as long as any character shows here).
  useEffect(() => {
    if (!visible || flat) return;
    const canvas = glRef.current, box = boxRef.current;
    if (!canvas || !box) return;
    let alive = true;
    let raf = 0;
    let stage: InstanceType<StageModule["Stage"]> | null = null;
    let ro: ResizeObserver | null = null;
    const mirrored = emptyFrame();
    const onLost = (ev: Event) => { ev.preventDefault(); if (alive) setGlKey(k => k + 1); };
    canvas.addEventListener("webglcontextlost", onLost);

    // Where the head is drawn (tile pixels), smoothed.
    const fx = new OneEuro(), fy = new OneEuro(), fs = new OneEuro(1, 0.004);
    const cur = { x: 0, y: 0, size: 0 };
    const target = { x: 0, y: 0, size: 0 };
    let usedAt = -1;
    let onFace = false;
    let isPlaced = false;
    let side = 0;
    let anchor: ReturnType<InstanceType<StageModule["Stage"]>["headAnchor"]> = null;
    let anchorFor: CharacterId | null = null;
    const dpr = () => Math.min(2, window.devicePixelRatio || 1);

    const layout = () => {
      if (!stage) return;
      const w = box.clientWidth, h = box.clientHeight;
      if (!w || !h) return;
      stage.placed = isPlaced;
      if (isPlaced) {
        side = Math.round(Math.max(h, w * 0.8));
        canvas.style.width = canvas.style.height = `${side}px`;
        stage.fit = PLACED_FIT;
        stage.resize(side, side, dpr());
      } else {
        canvas.style.width = `${w}px`;
        canvas.style.height = `${h}px`;
        canvas.style.transform = "";
        canvas.style.opacity = "1";
        stage.fit = 1.6;
        stage.resize(w, h, dpr());
      }
      anchorFor = null;
    };

    /** Moves `cur` toward the newest head; false when no face is in view. */
    const place = (now: number, dt: number, fit: NonNullable<ReturnType<typeof videoFit>>): boolean => {
      const h = headRef.current;
      if (!h || now - h.at >= HOLD_MS) {
        if (onFace) { fx.reset(); fy.reset(); fs.reset(); onFace = false; }
        return false;
      }
      if (h.at !== usedAt) {
        usedAt = h.at;
        const p = headOnElement(h.box, fit);
        target.x = fx.filter(p.x, h.at);
        target.y = fy.filter(p.y, h.at);
        target.size = fs.filter(p.size, h.at);
        if (!onFace) { cur.x = target.x; cur.y = target.y; cur.size = target.size; onFace = true; }
      }
      const lim = 0.25 * target.size;
      const lead = (v: number) => Math.max(-lim, Math.min(lim, v * LEAD_S));
      const k = 1 - Math.exp(-FOLLOW_RATE * dt);
      cur.x += (target.x + lead(fx.speed) - cur.x) * k;
      cur.y += (target.y + lead(fy.speed) - cur.y) * k;
      cur.size += (target.size - cur.size) * k;
      return true;
    };

    loadStage().then(({ Stage }) => {
      if (!alive) return;
      try { stage = new Stage(canvas); } catch { setFlat(true); return; }
      layout();
      ro = new ResizeObserver(layout);
      ro.observe(box);
      let last = performance.now();
      const tick = () => {
        if (!alive || !stage) return;
        const now = performance.now();
        const dt = Math.min(0.1, (now - last) / 1000);
        last = now;
        const video = findVideo();
        const fit = video && video.readyState >= 2 ? videoFit(video) : null;
        const want = !!fit && finderRef.current !== "failed";
        if (want !== isPlaced) { isPlaced = want; setPlaced(want); layout(); }
        const f = frameRef.current;
        stage.setCharacter(shownRef.current);
        stage.setTarget(f ? (mode === "local" ? mirrorFrame(f, mirrored) : f) : null);
        if (isPlaced && fit) {
          if (anchorFor !== stage.character) { anchor = stage.headAnchor(); anchorFor = stage.character; }
          const on = place(now, dt, fit);
          canvas.style.opacity = on ? "1" : "0";
          if (on && anchor && side) {
            const k = Math.max(COVER_TALL * cur.size / (2 * anchor.ry * side), COVER_WIDE * cur.size / (2 * anchor.rx * side));
            const left = cur.x - k * anchor.x * side, top = cur.y - k * anchor.y * side;
            canvas.style.transform = `translate3d(${left.toFixed(1)}px, ${top.toFixed(1)}px, 0) scale(${k.toFixed(4)})`;
            stage.frame(dt);
          }
        } else {
          stage.frame(dt);
        }
        raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
    }).catch(() => { if (alive) setFlat(true); });
    return () => {
      alive = false;
      cancelAnimationFrame(raf);
      ro?.disconnect();
      canvas.removeEventListener("webglcontextlost", onLost);
      stage?.dispose();
    };
  }, [visible, flat, mode, glKey]);

  // Build 44's flat drawing, when 3D isn't possible.
  useEffect(() => {
    if (!visible || !flat) return;
    const canvas = flatRef.current;
    if (!canvas) return;
    let raf = 0;
    const t0 = performance.now();
    const mirrored = emptyFrame();
    const frame = () => {
      const w = canvas.clientWidth, h = canvas.clientHeight;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
      }
      const ctx = canvas.getContext("2d");
      const f = frameRef.current;
      if (ctx && w && h) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        const shownFrame = f ? (mode === "local" ? mirrorFrame(f, mirrored) : f) : emptyFrame();
        const id = shownRef.current;
        if (id) drawCharacter(ctx, w, h, legacyCharacter(id), frameToLegacy(shownFrame), (performance.now() - t0) / 1000);
      }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [visible, flat, mode]);

  const onVideo = placed && !flat;
  const bg = shown && !onVideo ? characterBg(shown) : null;
  return (
    <div
      ref={boxRef}
      data-testid={`character-${mode}`}
      data-character={shown ?? ""}
      data-drawing={shown ? (flat ? "flat" : "3d") : ""}
      data-placement={shown ? (onVideo ? "video" : "backdrop") : ""}
      style={{
        position: "absolute", inset: 0, zIndex: 1, pointerEvents: "none", overflow: "hidden", borderRadius: "inherit",
        opacity: shown ? 1 : 0, transition: "opacity 220ms ease",
        background: bg ? `radial-gradient(circle at 50% 35%, ${bg[0]}, ${bg[1]})` : "transparent",
      }}
    >
      {shown && !flat && <canvas key={glKey} ref={glRef} style={{ position: "absolute", left: 0, top: 0, display: "block", transformOrigin: "0 0", willChange: "transform", transition: "opacity 180ms ease" }} />}
      {shown && flat && <canvas ref={flatRef} style={{ position: "absolute", inset: 0, width: "100%", height: "100%", display: "block" }} />}
    </div>
  );
}
