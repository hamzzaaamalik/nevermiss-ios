import { useEffect, useRef, useState } from "react";
import { characterBg, characterBus, frameToLegacy, legacyCharacter, makeCharMsg, readCharMsg, readSharedHead, type CharacterId, type SharedHead } from "./characterBus";
import { emptyFrame, mirrorFrame, type FaceFrame } from "./faceShapes";
import { FaceReader, getExpressionTracker } from "./expressionTracker";
import { drawCharacter } from "./drawCharacter";
import { placeCharacter } from "./placement";
import * as FaceTracker from "../face-tracking/FaceTracker";
import { headOnElement, videoFit, type HeadBox } from "../face-tracking/headBox";
import { OneEuro } from "../face-tracking/oneEuro";
import { TileFramer } from "../face-tracking/tileFraming";

/**
 * Draws a character over a video tile (Build 44; 3D in Build 45; over the
 * live video in Build 46).
 *  - "local": this iPad's own tile. Reads the face from the tile's video,
 *    draws the character like a mirror, and sends the face (and where the
 *    head is in the picture) to the other iPad.
 *  - "remote": the other person's tile. Draws whatever character and face
 *    the other iPad sends, on the head where the other iPad found it. Only
 *    an older app that doesn't send the head makes this iPad look for it.
 * Rick's Dec 10 ask: the live video stays and the character covers the
 * person's head, wherever it is in the picture. The pastel backdrop with the
 * character in the middle is only for when there is no picture (camera off)
 * or the face finder can't load.
 * Build 53 (Rick's Dec 29 videos): the drawing stays ready while a character
 * is briefly missing (no more blank tiles or a plain green tile), the far
 * iPad no longer loses faces it can't find itself, and older iPads draw
 * at a lighter setting instead of falling behind.
 * The 3D drawing code loads the first time a character is picked. If the
 * iPad can't draw in 3D, the Build 44 flat drawing (lion or panda) is used.
 */
/** Pause between face readings: this share of the last reading's time, within limits. */
const READ_PAUSE = 0.7;
const MIN_PAUSE_MS = 25;
const MAX_PAUSE_MS = 60;
/** The same on an iPad that is struggling. */
const SLOW_PAUSE = 1.4;
const SLOW_MAX_PAUSE_MS = 110;
const MIN_SEND_MS = 50;
const REMOTE_STALE_MS = 2500;
/** Keep the character where the head was for this long after losing it. */
const HOLD_MS = 700;
/** A face missed for a moment: keep sending the last one this long. */
const FACE_HOLD_MS = 400;
/** Turned off: tell the other iPad after this long (a switch to another
 *  character in the meantime isn't a "none"). */
const OFF_AFTER_MS = 300;
/** Messages reach the other iPad a little before its video does: its head
 *  positions wait this long, so the character stays on the face. */
const VIDEO_BEHIND_MS = 100;
/** No head positions from the other iPad for this long: it is an older app
 *  (or has lost the face), so look for the head here. */
const SHARED_HEAD_FRESH_MS = 3000;
/** Without a picture for this long, the pastel backdrop shows. */
const NO_PICTURE_MS = 1200;
/** How much of the scene the head's canvas holds (ears, horns, manes). */
const PLACED_FIT = 2.1;
/** At most this much of the head's own movement is led by (seconds). */
const MAX_LEAD_S = 0.12;
/** How fast the drawn head catches up with the face (per second). */
const FOLLOW_RATE = 22;
/** Pixel density: sharp enough on a Retina screen, lighter than 2x. */
const DPR_MAX = 1.5;

type StageModule = typeof import("./three/stage");
let stageModule: Promise<StageModule> | null = null;
const loadStage = () => (stageModule ??= import("./three/stage"));

type Finder = "loading" | "ok" | "failed";
type Placement = "wait" | "video" | "backdrop";

/**
 * Shared by every tile: once drawing falls behind (under about 38 frames a
 * second for three seconds), this iPad draws at 1x and 30 frames a second,
 * and reads the face less often, for the rest of the session.
 */
const speed = { slow: false, lagFor: 0, lastAt: 0 };
function noteFrame(now: number, dt: number) {
  if (speed.slow || now - speed.lastAt < 4) return; // once per frame, however many tiles
  speed.lastAt = now;
  speed.lagFor = dt > 1 / 38 ? speed.lagFor + dt : Math.max(0, speed.lagFor - dt * 2);
  if (speed.lagFor > 3) speed.slow = true;
}
const pixelRatio = () => Math.min(speed.slow ? 1 : DPR_MAX, window.devicePixelRatio || 1);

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
  const [placement, setPlacement] = useState<Placement>("wait");
  const shown = mode === "local" ? character ?? null : remoteChar;
  // Once a character has shown, its drawing stays ready (hidden) until the
  // tile goes: a character missing for a moment comes straight back.
  const [ready, setReady] = useState(false);
  if (shown && !ready) setReady(true);
  const frameRef = useRef<FaceFrame | null>(null);
  const shownRef = useRef<CharacterId | null>(shown);
  shownRef.current = shown;
  const lastMsgRef = useRef(0);
  /** The head in this tile's picture, and when the picture was taken. */
  const headRef = useRef<{ box: HeadBox; at: number } | null>(null);
  /** Remote: the other iPad's head positions, oldest first. */
  const sharedRef = useRef<Array<{ h: SharedHead; at: number }>>([]);
  const sharedAtRef = useRef(-1e9);
  const finderRef = useRef<Finder>("loading");
  const offTimerRef = useRef(0);
  const findVideo = () => boxRef.current?.parentElement?.querySelector("video") ?? null;

  // The other iPad's character, face and head.
  useEffect(() => {
    if (mode !== "remote") return;
    const off = characterBus.subscribe(m => {
      lastMsgRef.current = Date.now();
      const { id, frame } = readCharMsg(m);
      setRemoteChar(id);
      if (frame) frameRef.current = frame;
      const h = id ? readSharedHead(m) : null;
      if (h) {
        const now = performance.now();
        const q = sharedRef.current;
        q.push({ h, at: now });
        while (q.length > 1 && now - q[0].at > 1000) q.shift();
        sharedAtRef.current = now;
      }
    });
    const t = window.setInterval(() => { if (Date.now() - lastMsgRef.current > REMOTE_STALE_MS) setRemoteChar(null); }, 1000);
    return () => { off(); window.clearInterval(t); };
  }, [mode]);

  // This iPad: read the face and send it. The same reading says where the
  // head is in the picture.
  useEffect(() => {
    if (mode !== "local") return;
    window.clearTimeout(offTimerRef.current);
    if (!character) { characterBus.send(makeCharMsg(null, null)); return; }
    let alive = true;
    let timer = 0;
    let lastSend = 0;
    let lastFace: FaceFrame | null = null;
    let lastFaceAt = 0;
    const reader = new FaceReader();
    const away = emptyFrame();
    void getExpressionTracker().then(lm => {
      if (!alive) return;
      finderRef.current = lm ? "ok" : "failed";
      const step = () => {
        if (!alive) return;
        const video = findVideo();
        const t0 = performance.now();
        const read = lm && video ? reader.read(lm, video) : null;
        const t1 = performance.now();
        let head: SharedHead | null = null;
        if (read && reader.head && video) {
          headRef.current = { box: reader.head, at: t0 };
          const vw = video.videoWidth, vh = video.videoHeight;
          if (vw && vh) head = [reader.head.x / vw, reader.head.y / vh, reader.head.size / vh];
        }
        if (read) { lastFace = read; lastFaceAt = t1; }
        // A missed reading isn't a blank face: the last one holds a moment.
        const frame = read ?? (lastFace && t1 - lastFaceAt < FACE_HOLD_MS ? lastFace : away);
        frameRef.current = frame;
        const now = Date.now();
        if (now - lastSend >= MIN_SEND_MS) {
          lastSend = now;
          characterBus.send(makeCharMsg(character, frame, head));
        }
        // Read as often as this iPad comfortably can.
        const cost = t1 - t0;
        const wait = speed.slow
          ? Math.min(SLOW_MAX_PAUSE_MS, Math.max(MIN_PAUSE_MS, cost * SLOW_PAUSE))
          : Math.min(MAX_PAUSE_MS, Math.max(MIN_PAUSE_MS, cost * READ_PAUSE));
        timer = window.setTimeout(step, wait);
      };
      step();
    });
    return () => {
      alive = false;
      window.clearTimeout(timer);
      offTimerRef.current = window.setTimeout(() => characterBus.send(makeCharMsg(null, null)), OFF_AFTER_MS);
    };
  }, [mode, character]);

  // The other person's tile, from an older app that doesn't send where the
  // head is: find it in the video this iPad shows.
  const visible = !!shown;
  useEffect(() => {
    if (mode !== "remote" || !visible || flat) return;
    let alive = true;
    let timer = 0;
    let tracker: Awaited<ReturnType<typeof FaceTracker.getInstance>> = null;
    let release: (() => void) | null = null;
    let asked = false;
    const step = () => {
      if (!alive) return;
      if (performance.now() - sharedAtRef.current < SHARED_HEAD_FRESH_MS) {
        // The other iPad says where the head is: nothing to look for here.
        release?.(); release = null;
        if (finderRef.current === "loading") finderRef.current = "ok";
        timer = window.setTimeout(step, 500);
        return;
      }
      if (!release) release = FaceTracker.claimDetector();
      if (!asked) {
        asked = true;
        void FaceTracker.getInstance().then(t => {
          if (!alive) return;
          tracker = t;
          if (performance.now() - sharedAtRef.current >= SHARED_HEAD_FRESH_MS) finderRef.current = t ? "ok" : "failed";
        });
      }
      const video = findVideo();
      if (tracker && video) {
        const t0 = performance.now();
        const pose = tracker.detect(video);
        if (pose?.head) headRef.current = { box: pose.head, at: t0 };
      }
      timer = window.setTimeout(step, FaceTracker.detectIntervalMs());
    };
    // Give the other iPad's first messages a moment before looking here.
    timer = window.setTimeout(step, 400);
    return () => { alive = false; window.clearTimeout(timer); release?.(); };
  }, [mode, visible, flat]);

  // Draw in 3D (one renderer for as long as this tile is up).
  useEffect(() => {
    if (!ready || flat) return;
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
    let leadS = 0;
    let onFace = false;
    let where: Placement = "wait";
    let noPictureSince = 0;
    let side = 0;
    let dprNow = 0;
    let anchor: ReturnType<InstanceType<StageModule["Stage"]>["headAnchor"]> = null;
    let anchorFor: CharacterId | null = null;
    const framer = new TileFramer();

    const layout = () => {
      if (!stage) return;
      const w = box.clientWidth, h = box.clientHeight;
      if (!w || !h) return;
      const placed = where === "video";
      stage.placed = placed;
      dprNow = pixelRatio();
      if (placed) {
        side = Math.round(Math.max(h, w * 0.8));
        canvas.style.width = canvas.style.height = `${side}px`;
        stage.fit = PLACED_FIT;
        stage.resize(side, side, dprNow);
      } else {
        canvas.style.width = `${w}px`;
        canvas.style.height = `${h}px`;
        canvas.style.transform = "";
        stage.fit = 1.6;
        stage.resize(w, h, dprNow);
      }
      anchorFor = null;
    };

    /** The head to follow now, in this tile's video pixels. */
    const headNow = (now: number, video: HTMLVideoElement): { box: HeadBox; at: number; lead: boolean } | null => {
      if (mode === "remote" && now - sharedAtRef.current < SHARED_HEAD_FRESH_MS) {
        // The other iPad's own reading, held back to meet its video.
        const q = sharedRef.current;
        if (!q.length) return null;
        const want = now - VIDEO_BEHIND_MS;
        let pick = q[0];
        for (const e of q) { if (e.at <= want) pick = e; else break; }
        const vw = video.videoWidth, vh = video.videoHeight;
        return { box: { x: pick.h[0] * vw, y: pick.h[1] * vh, size: pick.h[2] * vh }, at: pick.at + VIDEO_BEHIND_MS, lead: false };
      }
      const h = headRef.current;
      return h ? { ...h, lead: true } : null;
    };

    /** Moves `cur` toward the newest head; false when no face is in view. */
    const place = (now: number, dt: number, video: HTMLVideoElement, fit: NonNullable<ReturnType<typeof videoFit>>): boolean => {
      const h = headNow(now, video);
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
        // Lead by how old the reading already is: the face has moved on since.
        leadS = h.lead ? Math.min(MAX_LEAD_S, Math.max(0, (now - h.at) / 1000)) : 0;
        if (!onFace) { cur.x = target.x; cur.y = target.y; cur.size = target.size; onFace = true; }
      }
      const lim = 0.25 * target.size;
      const lead = (v: number) => Math.max(-lim, Math.min(lim, v * leadS));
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
      const born = performance.now();
      let last = born;
      let acc = 0;
      const tick = () => {
        if (!alive || !stage) return;
        raf = requestAnimationFrame(tick);
        const now = performance.now();
        const step = Math.min(0.1, (now - last) / 1000);
        last = now;
        const id = shownRef.current;
        if (!id) { canvas.style.opacity = "0"; acc = 0; return; }
        // Judge this iPad's speed only once the character is built.
        if (now - born > 2000) noteFrame(now, step);
        if (dprNow !== pixelRatio()) layout();
        // A struggling iPad draws every other frame (about 30 a second).
        acc += step;
        if (speed.slow && acc < 1 / 32) return;
        const dt = Math.min(0.1, acc);
        acc = 0;

        const video = findVideo();
        const fit = video && video.readyState >= 2 ? videoFit(video) : null;
        // Where the character goes: on the head in the picture; the backdrop
        // only once there has been no picture for a while (a video changing
        // hands or catching up isn't "no picture").
        const finderOk = finderRef.current !== "failed" || (mode === "remote" && now - sharedAtRef.current < SHARED_HEAD_FRESH_MS);
        let want: Placement = where;
        if (!finderOk) want = "backdrop";
        else if (fit) { want = "video"; noPictureSince = 0; }
        else {
          if (!noPictureSince) noPictureSince = now;
          if (now - noPictureSince > NO_PICTURE_MS) want = "backdrop";
        }
        if (want !== where) { where = want; setPlacement(want); layout(); }

        const f = frameRef.current;
        stage.setCharacter(id);
        stage.setTarget(f ? (mode === "local" ? mirrorFrame(f, mirrored) : f) : null);
        if (where === "video") {
          if (!fit || !video) { stage.frame(dt); return; } // holds where it was for a moment
          if (anchorFor !== stage.character) { anchor = stage.headAnchor(); anchorFor = stage.character; }
          // The same head keeps the person framed alike on both iPads.
          const h = headNow(now, video);
          framer.update(video, h && now - h.at < HOLD_MS ? h.box : null, dt, now);
          const on = place(now, dt, video, fit);
          canvas.style.opacity = on ? "1" : "0";
          if (on && anchor && side) {
            const at = placeCharacter(anchor, stage.character, side, cur);
            canvas.style.transform = `translate3d(${at.left.toFixed(1)}px, ${at.top.toFixed(1)}px, 0) scale(${at.scale.toFixed(4)})`;
            stage.frame(dt);
          }
        } else {
          canvas.style.opacity = where === "backdrop" ? "1" : "0";
          stage.frame(dt);
        }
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
  }, [ready, flat, mode, glKey]);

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
      const dpr = pixelRatio();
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

  const backdrop = !!shown && (flat || placement === "backdrop");
  const bg = backdrop && shown ? characterBg(shown) : null;
  return (
    <div
      ref={boxRef}
      data-testid={`character-${mode}`}
      data-character={shown ?? ""}
      data-drawing={shown ? (flat ? "flat" : "3d") : ""}
      data-placement={shown ? (flat ? "backdrop" : placement) : ""}
      style={{
        position: "absolute", inset: 0, zIndex: 1, pointerEvents: "none", overflow: "hidden", borderRadius: "inherit",
        opacity: shown ? 1 : 0, transition: "opacity 220ms ease",
        background: bg ? `radial-gradient(circle at 50% 35%, ${bg[0]}, ${bg[1]})` : "transparent",
      }}
    >
      {ready && !flat && <canvas key={glKey} ref={glRef} style={{ position: "absolute", left: 0, top: 0, display: "block", transformOrigin: "0 0", willChange: "transform", transition: "opacity 180ms ease" }} />}
      {shown && flat && <canvas ref={flatRef} style={{ position: "absolute", inset: 0, width: "100%", height: "100%", display: "block" }} />}
    </div>
  );
}
