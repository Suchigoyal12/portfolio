import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { dims } from "./image-dims.js";
import "./media-viewer.css";

// Shared by both Check Access pages: the fullscreen viewer, the small expand
// badge that opens it, and click-to-pause for the walkthrough videos.
//
// The viewer is the long read's original lightbox (wheel and pinch zoom,
// drag to pan), moved here so the short version can use it too, and taught
// to show a video as well as an image. Its styles moved with it into
// media-viewer.css, with the long page's colour tokens written out as values,
// because the short page does not define them.
//
// It renders into <body> through a portal so no sticky header or transformed
// ancestor can sit on top of it. Inside the /work stage the page is an
// iframe, so "fullscreen" fills the card's frame, as the lightbox always has.

const ICON_EXPAND = (
  <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
    <path d="M8.5 1.5h4v4M5.5 12.5h-4v-4M12.5 1.5 8.2 5.8M1.5 12.5 5.8 8.2" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

const ICON_PAUSE = (
  <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true">
    <rect x="5" y="4" width="4" height="14" rx="1" fill="currentColor" />
    <rect x="13" y="4" width="4" height="14" rx="1" fill="currentColor" />
  </svg>
);

const ICON_PLAY = (
  <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true">
    <path d="M7 4.5v13a.8.8 0 0 0 1.2.7l10.4-6.5a.8.8 0 0 0 0-1.4L8.2 3.8A.8.8 0 0 0 7 4.5Z" fill="currentColor" />
  </svg>
);

// Top-right badge. A real button where the surface underneath does something
// else on click (a video pauses); a plain decoration where the whole surface
// already opens the viewer (an image), since a button inside a button is not
// allowed.
export function ExpandBadge({ onOpen, label = "View fullscreen" }) {
  if (!onOpen) return <span className="mv-expand" aria-hidden="true">{ICON_EXPAND}</span>;
  return (
    <button
      type="button"
      className="mv-expand"
      aria-label={label}
      title={label}
      onClick={(e) => { e.preventDefault(); e.stopPropagation(); onOpen(); }}>
      {ICON_EXPAND}
    </button>
  );
}

// Click a video to pause it, click again to play. Returns the toggle, the
// brief icon to flash, and a ref that says whether the reader paused it, so
// the autoplay-on-scroll observers leave a deliberate pause alone.
export function useClickToPause(videoRef) {
  const [flash, setFlash] = useState(null);
  const userPaused = useRef(false);
  const n = useRef(0);

  const toggle = useCallback(() => {
    const v = videoRef.current;
    if (!v || !v.getAttribute("src")) return;
    if (v.paused || v.ended) {
      userPaused.current = false;
      if (v.ended) v.currentTime = 0;
      v.play().catch(() => {});
      setFlash({ kind: "play", key: ++n.current });
    } else {
      userPaused.current = true;
      v.pause();
      setFlash({ kind: "pause", key: ++n.current });
    }
  }, [videoRef]);

  return { toggle, flash, userPaused };
}

export function PlayFlash({ flash }) {
  if (!flash) return null;
  return (
    <span key={flash.key} className="mv-flash" aria-hidden="true">
      {flash.kind === "pause" ? ICON_PAUSE : ICON_PLAY}
    </span>
  );
}

// ── VIEWER ───────────────────────────────────────────────────
// shot: { kind: "image" | "video", src, title, poster?, time? }
//
// Images: wheel + two-finger pinch zoom, and drag to pan once zoomed. No
// click-to-zoom and no Reset button, by choice: zooming back out with the
// wheel or a pinch is enough, and opening an image always starts unzoomed.
// The transform is written straight to the node rather than held in state:
// the pointer maths depends
// on reading the image's live rect between frames. Kept mounted and toggled
// with .open.
//
// Videos: play from where the page's copy was, loop, click to pause.
export function Lightbox({ shot, onClose }) {
  const stageRef = useRef(null);
  const imgRef = useRef(null);
  const videoRef = useRef(null);
  const api = useRef({ reset: () => {} });
  const isVideo = !!shot && shot.kind === "video";
  const { toggle, flash } = useClickToPause(videoRef);

  useEffect(() => {
    const stage = stageRef.current;
    const img = imgRef.current;
    let scale = 1, tx = 0, ty = 0;
    const pointers = new Map();
    let startDist = 0, lastMid = null, panStart = null;

    const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
    function apply() {
      img.style.transform = `translate(${tx}px,${ty}px) scale(${scale})`;
      stage.classList.toggle("zoomed", scale > 1);
    }
    function reset() { scale = 1; tx = 0; ty = 0; apply(); }
    function zoomAt(cx, cy, factor) {
      const rect = img.getBoundingClientRect();
      const ox = cx - rect.left, oy = cy - rect.top;
      const ns = clamp(scale * factor, 1, 8);
      const rf = ns / scale;
      tx -= ox * (rf - 1); ty -= oy * (rf - 1); scale = ns;
      if (scale === 1) { tx = 0; ty = 0; }
      apply();
    }
    const dist = () => { const p = [...pointers.values()]; return Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y); };
    const mid = () => { const p = [...pointers.values()]; return { x: (p[0].x + p[1].x) / 2, y: (p[0].y + p[1].y) / 2 }; };

    api.current.reset = reset;

    const onWheel = (e) => {
      e.preventDefault();
      zoomAt(e.clientX, e.clientY, e.deltaY < 0 ? 1.12 : 1 / 1.12);
    };
    const onPointerDown = (e) => {
      stage.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size === 2) { startDist = dist(); lastMid = mid(); }
      else { panStart = { x: e.clientX, y: e.clientY, tx, ty }; stage.classList.add("panning"); }
    };
    const onPointerMove = (e) => {
      if (!pointers.has(e.pointerId)) return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size === 2) {
        const d = dist(), m = mid();
        if (startDist) { zoomAt(m.x, m.y, d / startDist); startDist = d; }
        if (lastMid) { tx += m.x - lastMid.x; ty += m.y - lastMid.y; apply(); }
        lastMid = m;
      } else if (panStart && scale > 1) {
        tx = panStart.tx + (e.clientX - panStart.x);
        ty = panStart.ty + (e.clientY - panStart.y);
        apply();
      }
    };
    const up = (e) => {
      pointers.delete(e.pointerId);
      stage.classList.remove("panning");
      if (pointers.size < 2) { startDist = 0; lastMid = null; }
      if (pointers.size === 1) { const p = [...pointers.values()][0]; panStart = { x: p.x, y: p.y, tx, ty }; }
    };

    stage.addEventListener("wheel", onWheel, { passive: false });
    stage.addEventListener("pointerdown", onPointerDown);
    stage.addEventListener("pointermove", onPointerMove);
    stage.addEventListener("pointerup", up);
    stage.addEventListener("pointercancel", up);
    return () => {
      stage.removeEventListener("wheel", onWheel);
      stage.removeEventListener("pointerdown", onPointerDown);
      stage.removeEventListener("pointermove", onPointerMove);
      stage.removeEventListener("pointerup", up);
      stage.removeEventListener("pointercancel", up);
    };
  }, []);

  // Opening resets the transform and locks the page behind the overlay. The
  // cleanup also covers unmounting while open: navigating away with the
  // viewer up would otherwise leave the whole app unscrollable.
  useEffect(() => {
    if (!shot) return undefined;
    api.current.reset();
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = ""; };
  }, [shot]);

  useEffect(() => {
    if (!shot) return undefined;
    const onKey = (e) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [shot, onClose]);

  // Start the video where the page's copy was.
  useEffect(() => {
    if (!isVideo) return undefined;
    const v = videoRef.current;
    if (!v) return undefined;
    const start = () => {
      if (shot.time && v.duration) v.currentTime = Math.min(shot.time, v.duration - 0.05);
      v.play().catch(() => {});
    };
    if (v.readyState >= 1) start(); else v.addEventListener("loadedmetadata", start, { once: true });
    return () => { v.removeEventListener("loadedmetadata", start); v.pause(); };
  }, [isVideo, shot]);

  if (typeof document === "undefined") return null;

  return createPortal(
    <div className={shot ? "mv-lightbox open" : "mv-lightbox"} aria-hidden={shot ? "false" : "true"} role="dialog" aria-modal="true">
      <div className="lb-bar">
        <span className="lb-title">{shot ? shot.title : ""}</span>
        <div className="lb-actions">
          <button type="button" className="lb-btn" onClick={onClose}>Close ✕</button>
        </div>
      </div>
      <div className="lb-stage" ref={stageRef} style={isVideo ? { display: "none" } : undefined}>
        <img ref={imgRef} src={shot && !isVideo ? shot.src : undefined} {...dims(shot && !isVideo && shot.src)} alt={shot ? shot.title : ""} draggable="false" />
      </div>
      {isVideo && (
        <div className="lb-stage lb-stage--video" onClick={toggle}>
          <div className="lb-video">
            <video ref={videoRef} src={shot.src} poster={shot.poster} muted loop playsInline preload="auto" />
            <PlayFlash flash={flash} />
          </div>
        </div>
      )}
      <div className="lb-hint">
        {isVideo ? "Click to pause or play" : "Scroll or pinch to zoom"}
      </div>
    </div>,
    document.body
  );
}
