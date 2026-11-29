// Drives the jigsaw canvas rendering and celebratory effect animations (spec 9).
// Only runs a requestAnimationFrame loop while an effect is active; static
// frames render once per React update with zero idle overhead.
import { useEffect, useRef, useState, type RefObject } from 'react';
import type { Point } from '../rules';
import type { Camera } from '../camera';
import { coverRect, detectCelebrations, soundCueFor, type Piece } from '../jigsaw';
import {
  drawJigsawLooseLayers,
  drawJigsawStaticLayer,
  samePieceRefs,
  type JigsawView,
  type Picture
} from './jigsawDraw';
import { playSound } from './sound';
import {
  applyCelebrationEvents,
  BORDER_TOAST_MS,
  drawScreenEffects,
  drawWorldEffects,
  emptyEffects,
  hasActiveEffects,
  hasCelebrationEvents,
  pruneEffects,
  type ActiveEffects
} from './jigsawEffects';

const prefersReducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

type PictureRect = ReturnType<typeof coverRect>;

interface JigsawStaticKey {
  backingW: number;
  backingH: number;
  dpr: number;
  layoutScale: number;
  zoom: number;
  panX: number;
  panY: number;
  puzzleKey: string;
  picture: Picture;
  pictureRect: PictureRect;
  showOutlines: boolean;
  showPicture: boolean;
  lockedPieces: Piece[];
}

interface JigsawStaticCache extends JigsawStaticKey {
  canvas: HTMLCanvasElement;
}

const sameStaticKey = (a: JigsawStaticKey, b: JigsawStaticKey): boolean =>
  a.backingW === b.backingW &&
  a.backingH === b.backingH &&
  a.dpr === b.dpr &&
  a.layoutScale === b.layoutScale &&
  a.zoom === b.zoom &&
  a.panX === b.panX &&
  a.panY === b.panY &&
  a.puzzleKey === b.puzzleKey &&
  a.picture === b.picture &&
  a.pictureRect === b.pictureRect &&
  a.showOutlines === b.showOutlines &&
  a.showPicture === b.showPicture &&
  samePieceRefs(a.lockedPieces, b.lockedPieces);

const ensureStaticCanvas = (
  cacheRef: RefObject<JigsawStaticCache | null>,
  key: JigsawStaticKey,
  view: JigsawView
): HTMLCanvasElement | null => {
  const prev = cacheRef.current;
  if (prev && sameStaticKey(prev, key)) return prev.canvas;

  const offscreen = prev?.canvas ?? document.createElement('canvas');
  if (offscreen.width !== key.backingW || offscreen.height !== key.backingH) {
    offscreen.width = key.backingW;
    offscreen.height = key.backingH;
  }
  const offCtx = offscreen.getContext('2d');
  if (!offCtx) return null;

  offCtx.setTransform(1, 0, 0, 1, 0, 0);
  offCtx.clearRect(0, 0, offscreen.width, offscreen.height);
  const s = key.layoutScale * key.zoom * key.dpr;
  offCtx.setTransform(s, 0, 0, s, key.panX * key.dpr, key.panY * key.dpr);
  drawJigsawStaticLayer(offCtx, view, key.pictureRect);

  cacheRef.current = { ...key, canvas: offscreen };
  return offscreen;
};

export const useJigsawRenderAndEffects = (
  canvasRef: RefObject<HTMLCanvasElement | null>,
  view: JigsawView,
  pictureRect: PictureRect,
  borderLoops: Point[][],
  puzzleKey: string,
  vpWidth: number,
  vpHeight: number,
  dpr: number,
  layoutScale: number,
  camera: Camera,
  onSolve?: () => void
) => {
  const effectsRef = useRef<ActiveEffects>(emptyEffects());
  const prevRef = useRef<{ key: string; pieces: Piece[] }>({ key: puzzleKey, pieces: view.pieces });
  const staticCacheRef = useRef<JigsawStaticCache | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const [borderToast, setBorderToast] = useState(false);

  // Detect snap / lock / border-complete / solve transitions cleanly per puzzle.
  useEffect(() => {
    const clearToast = () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
      setBorderToast(false);
    };

    const showBorderToast = () => {
      clearToast();
      setBorderToast(true);
      toastTimerRef.current = window.setTimeout(() => {
        setBorderToast(false);
        toastTimerRef.current = null;
      }, BORDER_TOAST_MS);
    };

    const prev = prevRef.current;
    prevRef.current = { key: puzzleKey, pieces: view.pieces };
    if (prev.key !== puzzleKey) {
      effectsRef.current = emptyEffects();
      clearToast();
      return;
    }

    if (!view.settings.effects) {
      effectsRef.current = emptyEffects();
      clearToast();
    }

    const events = detectCelebrations(prev.pieces, view.pieces, view.settings.freePlacement);
    if (!hasCelebrationEvents(events)) return;

    if (view.settings.effects) {
      effectsRef.current = applyCelebrationEvents(effectsRef.current, events, performance.now(), {
        width: vpWidth,
        height: vpHeight
      });
      if (events.puzzleSolved) clearToast();
      else if (events.borderCompleted) showBorderToast();
    }

    if (events.puzzleSolved) onSolve?.();
    if (view.settings.sound) {
      const cue = soundCueFor(events);
      if (cue) playSound(cue);
    }
  }, [
    puzzleKey,
    view.pieces,
    view.settings.effects,
    view.settings.sound,
    view.settings.freePlacement,
    vpWidth,
    vpHeight,
    onSolve
  ]);

  // Cleanup toast timer on unmount.
  useEffect(
    () => () => {
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    },
    []
  );

  // Paint the board immediately and animate at 60fps only while effects are active.
  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;

    const backingW = Math.max(1, Math.round(vpWidth * dpr));
    const backingH = Math.max(1, Math.round(vpHeight * dpr));
    if (canvas.width !== backingW || canvas.height !== backingH) {
      canvas.width = backingW;
      canvas.height = backingH;
    }

    const staticCanvas = ensureStaticCanvas(
      staticCacheRef,
      {
        backingW,
        backingH,
        dpr,
        layoutScale,
        zoom: camera.zoom,
        panX: camera.panX,
        panY: camera.panY,
        puzzleKey,
        picture: view.picture,
        pictureRect,
        showOutlines: view.settings.showOutlines,
        showPicture: view.settings.showPicture,
        lockedPieces: view.pieces.filter(p => p.locked)
      },
      view
    );

    let rafId: number | null = null;
    const paint = (now: number) => {
      const reduced = prefersReducedMotion();
      effectsRef.current = pruneEffects(effectsRef.current, now);
      const active = hasActiveEffects(effectsRef.current, now);

      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);

      const s = layoutScale * camera.zoom * dpr;
      if (staticCanvas) {
        ctx.drawImage(staticCanvas, 0, 0);
        ctx.setTransform(s, 0, 0, s, camera.panX * dpr, camera.panY * dpr);
        drawJigsawLooseLayers(ctx, view, pictureRect);
      } else {
        ctx.setTransform(s, 0, 0, s, camera.panX * dpr, camera.panY * dpr);
        drawJigsawStaticLayer(ctx, view, pictureRect);
        drawJigsawLooseLayers(ctx, view, pictureRect);
      }
      if (active) {
        drawWorldEffects(ctx, view.pieces, borderLoops, effectsRef.current, now, reduced);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        drawScreenEffects(ctx, effectsRef.current, now, reduced);
        rafId = window.requestAnimationFrame(paint);
      } else {
        rafId = null;
      }
    };

    paint(performance.now());
    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, [canvasRef, view, pictureRect, borderLoops, puzzleKey, vpWidth, vpHeight, dpr, layoutScale, camera]);

  return { borderToast };
};
