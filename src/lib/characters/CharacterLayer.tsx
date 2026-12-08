import { useEffect, useRef, useState } from "react";
import { characterBg, characterBus, frameToLegacy, legacyCharacter, makeCharMsg, readCharMsg, type CharacterId } from "./characterBus";
import { emptyFrame, mirrorFrame, type FaceFrame } from "./faceShapes";
import { FaceReader, getExpressionTracker } from "./expressionTracker";
import { drawCharacter } from "./drawCharacter";

/**
 * Draws a character over a video tile (Build 44; 3D in Build 45).
 *  - "local": this iPad's own tile. Reads the face from the tile's video,
 *    draws the character like a mirror, and sends the face to the other iPad.
 *  - "remote": the other person's tile. Draws whatever character and face
 *    the other iPad sends; nothing shows until it does.
 * The 3D drawing code loads the first time a character is picked. If the
 * iPad can't draw in 3D, the Build 44 flat drawing (lion or panda) is used.
 */
const MIN_READ_MS = 50;
const MAX_READ_MS = 110;
const MIN_SEND_MS = 50;
const REMOTE_STALE_MS = 2500;

type StageModule = typeof import("./three/stage");
let stageModule: Promise<StageModule> | null = null;
const loadStage = () => (stageModule ??= import("./three/stage"));

export function CharacterLayer({ mode, character }: { mode: "local" | "remote"; character?: CharacterId | null }) {
  const boxRef = useRef<HTMLDivElement | null>(null);
  const glRef = useRef<HTMLCanvasElement | null>(null);
  const flatRef = useRef<HTMLCanvasElement | null>(null);
  const [remoteChar, setRemoteChar] = useState<CharacterId | null>(null);
  const [flat, setFlat] = useState(false);
  const [glKey, setGlKey] = useState(0);
  const shown = mode === "local" ? character ?? null : remoteChar;
  const frameRef = useRef<FaceFrame | null>(null);
  const shownRef = useRef<CharacterId | null>(shown);
  shownRef.current = shown;
  const lastMsgRef = useRef(0);
  const visible = !!shown;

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

  // This iPad: read the face and send it.
  useEffect(() => {
    if (mode !== "local") return;
    if (!character) { characterBus.send(makeCharMsg(null, null)); return; }
    let alive = true;
    let timer = 0;
    let lastSend = 0;
    const reader = new FaceReader();
    const away = emptyFrame();
    const findVideo = () => boxRef.current?.parentElement?.querySelector("video") ?? null;
    void getExpressionTracker().then(lm => {
      if (!alive) return;
      let wait = 80;
      const step = () => {
        if (!alive) return;
        const video = findVideo();
        const t0 = performance.now();
        const read = lm && video ? reader.read(lm, video) : null;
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
    loadStage().then(({ Stage }) => {
      if (!alive) return;
      try { stage = new Stage(canvas); } catch { setFlat(true); return; }
      const fit = () => stage?.resize(box.clientWidth, box.clientHeight, Math.min(2, window.devicePixelRatio || 1));
      fit();
      ro = new ResizeObserver(fit);
      ro.observe(box);
      let last = performance.now();
      const tick = () => {
        if (!alive || !stage) return;
        const now = performance.now();
        const f = frameRef.current;
        stage.setCharacter(shownRef.current);
        stage.setTarget(f ? (mode === "local" ? mirrorFrame(f, mirrored) : f) : null);
        stage.frame((now - last) / 1000);
        last = now;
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

  const bg = shown ? characterBg(shown) : null;
  return (
    <div
      ref={boxRef}
      data-testid={`character-${mode}`}
      data-character={shown ?? ""}
      data-drawing={shown ? (flat ? "flat" : "3d") : ""}
      style={{
        position: "absolute", inset: 0, zIndex: 1, pointerEvents: "none", overflow: "hidden", borderRadius: "inherit",
        opacity: shown ? 1 : 0, transition: "opacity 220ms ease",
        background: bg ? `radial-gradient(circle at 50% 35%, ${bg[0]}, ${bg[1]})` : "transparent",
      }}
    >
      {shown && !flat && <canvas key={glKey} ref={glRef} style={{ position: "absolute", inset: 0, width: "100%", height: "100%", display: "block" }} />}
      {shown && flat && <canvas ref={flatRef} style={{ position: "absolute", inset: 0, width: "100%", height: "100%", display: "block" }} />}
    </div>
  );
}
