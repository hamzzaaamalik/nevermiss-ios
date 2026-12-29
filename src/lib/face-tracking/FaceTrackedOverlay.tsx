import { useEffect, useRef, useState } from "react";
import { FilterOverlay } from "../../App";
import * as FaceTracker from "./FaceTracker";
import { parseObjectPosition } from "./headBox";
import { findSticker, mapLegacyFilterId } from "./stickerCatalog";
import { TileFramer } from "./tileFraming";
import type { FacePose, Sticker } from "./types";

// Detection runs about 20 times a second, or 10 when another tile is
// looking too (FaceTracker.detectIntervalMs): the tiles share one model.

/** A face missed for this long (ms) takes the sticker away. */
const POSE_HOLD_MS = 700;

interface FaceTrackedOverlayProps {
  filterId: string;
  /** Mirror the canvas horizontally to match the video element's
   *  autoMirror state. Without this, when the local participant's video
   *  is mirrored, the sticker draws on the OPPOSITE side of the face. */
  mirrored?: boolean;
  /** When true, freeze the existing canvas and skip detection. Used
   *  during the silly-faces challenge counting/flash/holding states so
   *  the CPU isn't fighting MediaPipe + the ceremony animation. */
  paused?: boolean;
}

export function FaceTrackedOverlay({ filterId, mirrored = false, paused = false }: FaceTrackedOverlayProps) {
  const mappedId = mapLegacyFilterId(filterId);
  const sticker = findSticker(mappedId);

  // For unknown ids that aren't "none", fall back to legacy CSS too.
  if (filterId && filterId !== "none" && mappedId !== "none" && !sticker) {
    return <FilterOverlay filter={mappedId} />;
  }

  // No sticker: nothing to draw and nothing to look for (Build 53: the face
  // finder ran on every tile anyway, slowing older iPads; Rick's Dec 29
  // review "slow on Nana's iPad").
  const isNone = !filterId || filterId === "none" || mappedId === "none";
  if (isNone || !sticker) return null;
  return <TrackedCanvas sticker={sticker} legacyFilterId={mappedId} mirrored={mirrored} paused={paused} />;
}

/**
 * Catalog-aware static fallback used when MediaPipe failed to init.
 * Renders the sticker's emoji at a sensible position WITHOUT tracking:
 *   - head sticker → near the top of the tile (above where the face sits)
 *   - mask sticker → centered on the tile (over the face area)
 * Visible to everyone for every catalog entry — so even when tracking
 * is unavailable on a device, the kid still sees the sticker the
 * other person picked.
 */
function StaticStickerFallback({ sticker }: { sticker: Sticker }) {
  const isHead = sticker.kind === "head";
  return (
    <div style={{ position: "absolute", inset: 0, pointerEvents: "none", zIndex: 5 }}>
      <span
        style={{
          position: "absolute",
          left: "50%",
          top: isHead ? "8%" : "50%",
          transform: isHead ? "translateX(-50%)" : "translate(-50%, -50%)",
          fontSize: isHead ? "clamp(64px, 22vh, 130px)" : "clamp(80px, 30vh, 180px)",
          lineHeight: 1,
          filter: "drop-shadow(0 4px 14px rgba(0,0,0,0.6))",
          // Soft fade-in so the swap doesn't feel jarring when tracking
          // had previously been working and just fell over.
          animation: "phase-intro-fade 0.3s ease-out",
        }}
        aria-hidden
      >
        {sticker.emoji}
      </span>
    </div>
  );
}

function TrackedCanvas({
  sticker,
  legacyFilterId,
  mirrored,
  paused,
}: {
  sticker: Sticker;
  legacyFilterId: string;
  mirrored: boolean;
  paused: boolean;
}) {
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [initFailed, setInitFailed] = useState(false);
  // Pause flag read inside the tick closure — useRef so the running loop
  // sees the latest value without remounting (which would tear down
  // MediaPipe + canvas state).
  const pausedRef = useRef(paused);
  useEffect(() => { pausedRef.current = paused; }, [paused]);

  useEffect(() => {
    const wrapper = wrapperRef.current;
    const canvas = canvasRef.current;
    if (!wrapper || !canvas) return;

    // The tile's video, looked up again whenever it changes (the video
    // element can be replaced while the sticker is on: holding on to the
    // first one froze the sticker).
    let video: HTMLVideoElement | null = null;
    const findVideo = (): HTMLVideoElement | null => {
      if (video && video.isConnected) return video;
      const next = wrapper.parentElement?.querySelector("video") ?? null;
      if (next !== video) { video = next; if (video) { ro.disconnect(); ro.observe(video); resize(); } }
      return video;
    };

    const release = FaceTracker.claimDetector();

    let cancelled = false;
    let rvfcHandle: number | null = null;
    let intervalHandle: number | null = null;
    let lastDrawAt = 0;

    /** Video frames drive the loop when the browser offers it; a timer otherwise. */
    const useRvfc = "requestVideoFrameCallback" in HTMLVideoElement.prototype;
    let rvfcVideo: HTMLVideoElement | null = null;
    /** The last face, kept on screen through a missed reading or two. */
    let lastPose: FacePose | null = null;
    let lastPoseAt = 0;
    const framer = new TileFramer();
    let lastTickAt = performance.now();

    // Match canvas backing-store size to the displayed video element. We
    // size to the video element's CLIENT box (post layout, post object-fit)
    // because the canvas overlays the rendered tile, not the raw camera
    // frame. Anchor points come from the camera frame though — we convert
    // by scaling forehead.x/y from videoWidth → clientWidth.
    const resize = () => {
      if (!video) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = video.clientWidth;
      const h = video.clientHeight;
      if (w === 0 || h === 0) return;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
    };
    const ro = new ResizeObserver(() => resize());
    findVideo();
    window.addEventListener("resize", resize);

    let tracker: Awaited<ReturnType<typeof FaceTracker.getInstance>> = null;
    // Still loading after a few seconds: show the static sticker until
    // the tracker is ready (the load carries on and switches over).
    const slow = window.setTimeout(() => { if (!cancelled && !tracker) setInitFailed(true); }, 4000);
    FaceTracker.getInstance().then(t => {
      window.clearTimeout(slow);
      if (cancelled) return;
      tracker = t;
      // Reflect the latest attempt's outcome BOTH ways. A previous
      // failure on this device may have set initFailed=true; if the
      // retry just succeeded, clear it so the canvas resumes. Symmetric
      // setInitFailed(true) on a fresh failure.
      if (t) setInitFailed(false);
      else setInitFailed(true);
    }).catch(() => {
      if (!cancelled) setInitFailed(true);
    });

    // This component only draws the sticker; the canvas math reads the
    // video's live object-fit and object-position each draw, so it stays
    // in step with however the tile frames the picture.

    const drawPose = (video: HTMLVideoElement, pose: FacePose | null) => {
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      if (!pose) return;

      // Convert camera-frame pixels → displayed-tile pixels. The video may
      // be mirrored (autoMirror) by the DailyVideo CSS transform — the
      // mirror happens AFTER our canvas paints, so we draw in unmirrored
      // camera space and the parent flip carries the canvas with it.
      const vw = video.videoWidth || 1;
      const vh = video.videoHeight || 1;
      const cw = video.clientWidth;
      const ch = video.clientHeight;
      // Auto-detect object-fit AND object-position from the LIVE video
      // computed style. The smart-crop updates object-position every
      // tick, so parsing it back here is how the sticker math stays in
      // lockstep with the cropped frame.
      const cs = window.getComputedStyle(video);
      const fit = cs.objectFit || "cover";
      const scale = fit === "contain"
        ? Math.min(cw / vw, ch / vh)
        : Math.max(cw / vw, ch / vh);
      const [posX, posY] = parseObjectPosition(cs.objectPosition || "50% 50%");
      const offX = -(vw * scale - cw) * posX;
      const offY = -(vh * scale - ch) * posY;
      const tx = (x: number) => x * scale + offX;
      const ty = (y: number) => y * scale + offY;

      ctx.save();

      if (sticker.kind === "head") {
        const yOffset = sticker.yOffset ?? -0.45;
        const sScale = sticker.scale ?? 1.2;
        const ax = tx(pose.forehead.x);
        const ay = ty(pose.forehead.y);
        const fontPx = sScale * pose.faceWidth * scale;
        ctx.translate(ax, ay);
        ctx.rotate(pose.roll);
        // yOffset is in face-height units; apply AFTER rotation so the hat
        // rides above the forehead in the head's own rotated frame.
        ctx.translate(0, yOffset * pose.faceHeight * scale);
        ctx.font = `${fontPx}px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(sticker.emoji, 0, 0);
      } else if (sticker.kind === "crown") {
        // A small arc of emoji just above the hairline, tilting with the
        // head, each glyph bobbing gently out of step with the others.
        const unit = pose.faceWidth * scale;
        const faceH = pose.faceHeight * scale;
        const glyphs = sticker.glyphs?.length ? sticker.glyphs : [sticker.emoji];
        const n = glyphs.length;
        const base = 0.3 * unit;
        const R = 0.62 * unit;
        const spread = (65 * Math.PI) / 180;
        const now = performance.now() / 1000;
        ctx.translate(tx(pose.forehead.x), ty(pose.forehead.y));
        ctx.rotate(pose.roll);
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        for (let i = 0; i < n; i++) {
          const t = n === 1 ? 0 : (i / (n - 1)) * 2 - 1;
          const a = t * spread;
          const x = Math.sin(a) * R;
          const y = -0.3 * faceH + (1 - Math.cos(a)) * R * 0.42
            + Math.sin(now * 3.5 + i * 0.9) * 0.025 * unit;
          const pulse = 1 + 0.06 * Math.sin(now * 4.5 + i * 1.3);
          const px = base * (sticker.sizes?.[i] ?? 1) * pulse;
          ctx.font = `${px}px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif`;
          ctx.fillText(glyphs[i], x, y);
        }
      } else {
        // mask (Build 53: a little smaller, so it sits on the face
        // instead of covering the whole tile)
        const sScale = sticker.scale ?? 1.2;
        const ax = tx(pose.nose.x);
        const ay = ty(pose.nose.y);
        // Never more than most of the tile: a face close to the camera
        // otherwise hid the whole picture behind one emoji (Rick's Build 52
        // review: "smiley, sunglasses ... turning the video off").
        const fontPx = Math.min(sScale * pose.faceHeight * scale, 0.72 * Math.min(cw, ch));
        ctx.translate(ax, ay);
        ctx.rotate(pose.roll);
        ctx.font = `${fontPx}px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(sticker.emoji, 0, 0);
      }

      ctx.restore();
    };

    const currentInterval = FaceTracker.detectIntervalMs;

    const tick = (ts: number) => {
      if (cancelled) return;
      // While paused (challenge ceremony), don't run MediaPipe — keep the
      // last drawn sticker frozen in place. Polls still re-arm so we
      // resume cleanly when paused flips back to false.
      if (pausedRef.current) {
        scheduleNext();
        return;
      }
      if (ts - lastDrawAt < currentInterval()) {
        scheduleNext();
        return;
      }
      lastDrawAt = ts;
      const video = findVideo();
      if (tracker && video && video.readyState >= 2) {
        // IMAGE mode: stateless, no timestamp needed.
        const pose = tracker.detect(video);
        const now = performance.now();
        if (pose) { lastPose = pose; lastPoseAt = now; }
        // A missed reading or two keeps the sticker where it was; it goes
        // only once the face has really gone.
        else if (lastPose && now - lastPoseAt > POSE_HOLD_MS) lastPose = null;
        // Frame the person alike on both iPads (moves the crop, so before drawing).
        const head = pose ? pose.head ?? { x: pose.nose.x, y: (pose.forehead.y + pose.nose.y) / 2, size: pose.faceHeight } : null;
        framer.update(video, head, (now - lastTickAt) / 1000, now);
        lastTickAt = now;
        drawPose(video, lastPose);
      }
      scheduleNext();
    };

    const scheduleNext = () => {
      if (cancelled) return;
      const video = findVideo();
      if (useRvfc && video && video.readyState >= 2) {
        rvfcVideo = video;
        rvfcHandle = (video as HTMLVideoElement & {
          requestVideoFrameCallback: (cb: (now: number) => void) => number;
        }).requestVideoFrameCallback(now => tick(now));
      } else {
        // No video frames yet (or no frame callback): try again shortly.
        rvfcVideo = null;
        intervalHandle = window.setTimeout(() => tick(performance.now()), currentInterval());
      }
    };

    scheduleNext();

    return () => {
      cancelled = true;
      window.clearTimeout(slow);
      release();
      ro.disconnect();
      window.removeEventListener("resize", resize);
      if (rvfcHandle !== null && rvfcVideo) {
        const cancel = (rvfcVideo as HTMLVideoElement & {
          cancelVideoFrameCallback?: (h: number) => void;
        }).cancelVideoFrameCallback;
        if (typeof cancel === "function") cancel.call(rvfcVideo, rvfcHandle);
      }
      if (intervalHandle !== null) window.clearTimeout(intervalHandle);
      const ctx = canvas.getContext("2d");
      if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
      // (The tile's own framing is left alone: wiping object-position here
      // threw away the tile's "center 35%" and dropped faces lower.)
    };
  }, [sticker]);

  // Init-failure fallback. Two layers:
  //
  //   1) If the selected filter is a sticker we know about (head OR
  //      mask), draw the emoji at a sensible static position so users
  //      ALWAYS see something — even when MediaPipe can't load. Head
  //      stickers ride near the top of the tile (above where the face
  //      sits), masks sit at center. Static — no face tracking — but
  //      visible. Rick: "on perry side nothing is shown on face mask
  //      filters" was caused by FilterOverlay not knowing the new
  //      mask IDs, leaving the fallback path returning null.
  //
  //   2) Otherwise fall back to the legacy CSS overlay (covers floater
  //      IDs + the small set of legacy head IDs that pre-date the
  //      sticker catalog).
  // The canvas stays mounted while the static sticker shows: the drawing
  // loop holds on to this canvas, so swapping it out left a slow first
  // load with an invisible sticker until another one was picked (Rick's
  // Build 40 review: Silly Faces' first start).
  // Crowns fall back to the older full-tile decorations of the same name.
  const fallback = initFailed
    ? (sticker && sticker.kind !== "crown" ? <StaticStickerFallback sticker={sticker} /> : <FilterOverlay filter={legacyFilterId} />)
    : null;

  return (
    <>
    {fallback}
    <div
      ref={wrapperRef}
      style={{ position: "absolute", inset: 0, pointerEvents: "none", zIndex: 5, visibility: initFailed ? "hidden" : undefined }}
    >
      <canvas
        ref={canvasRef}
        style={{
          position: "absolute",
          inset: 0,
          width: "100%",
          height: "100%",
          pointerEvents: "none",
          // Mirror the canvas to match Daily's autoMirror on the video.
          // MediaPipe reads RAW frame coords; if the video is mirrored
          // for display, the canvas must mirror too so the sticker lands
          // on the same visual side as the face. Without this, when the
          // user tilts head right the sticker appears on their visual
          // left because canvas pixel (x) was drawn at raw x while the
          // user appears at (width - rawX).
          transform: mirrored ? "scaleX(-1)" : undefined,
        }}
      />
    </div>
    </>
  );
}
