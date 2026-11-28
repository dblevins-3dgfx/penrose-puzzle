// Drives Sandbox canvas rendering and placement visual/audio effects (spec 7).
// Runs a requestAnimationFrame loop only while effects are active.
import { useEffect, useRef, type RefObject } from 'react';
import { connectedEdgesForTile, SANDBOX_WORLD, type Tile } from '../rules';
import type { Camera } from '../camera';
import type { SandboxSettings } from '../settings';
import { drawSandboxPreview, drawSandboxStaticLayer, type Preview } from './draw';
import { playSound } from './sound';
import {
  drawSandboxEffects,
  hasActiveSandboxEffects,
  pruneSandboxEffects,
  type SandboxPlacementEffect
} from './sandboxEffects';

const prefersReducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

interface SandboxStaticKey {
  backingW: number;
  backingH: number;
  dpr: number;
  zoom: number;
  panX: number;
  panY: number;
  tiles: Tile[];
  vertexDots: boolean;
  matchingArcs: boolean;
}

interface SandboxStaticCache extends SandboxStaticKey {
  canvas: HTMLCanvasElement;
}

const sameSandboxKey = (a: SandboxStaticKey, b: SandboxStaticKey): boolean =>
  a.backingW === b.backingW &&
  a.backingH === b.backingH &&
  a.dpr === b.dpr &&
  a.zoom === b.zoom &&
  a.panX === b.panX &&
  a.panY === b.panY &&
  a.tiles === b.tiles &&
  a.vertexDots === b.vertexDots &&
  a.matchingArcs === b.matchingArcs;

const ensureSandboxStaticCanvas = (
  cacheRef: RefObject<SandboxStaticCache | null>,
  key: SandboxStaticKey
): HTMLCanvasElement | null => {
  const prev = cacheRef.current;
  if (prev && sameSandboxKey(prev, key)) return prev.canvas;

  const offscreen = prev?.canvas ?? document.createElement('canvas');
  if (offscreen.width !== key.backingW || offscreen.height !== key.backingH) {
    offscreen.width = key.backingW;
    offscreen.height = key.backingH;
  }
  const offCtx = offscreen.getContext('2d');
  if (!offCtx) return null;

  offCtx.setTransform(1, 0, 0, 1, 0, 0);
  offCtx.fillStyle = '#e2e8f0';
  offCtx.fillRect(0, 0, offscreen.width, offscreen.height);

  const s = key.zoom * key.dpr;
  offCtx.setTransform(s, 0, 0, s, key.panX * key.dpr, key.panY * key.dpr);
  drawSandboxStaticLayer(offCtx, key.tiles, SANDBOX_WORLD, {
    vertexDots: key.vertexDots,
    matchingArcs: key.matchingArcs
  });

  cacheRef.current = { ...key, canvas: offscreen };
  return offscreen;
};

export const useSandboxRenderAndEffects = (
  canvasRef: RefObject<HTMLCanvasElement | null>,
  tiles: Tile[],
  preview: Preview | null,
  vpWidth: number,
  vpHeight: number,
  dpr: number,
  camera: Camera,
  settings: SandboxSettings
) => {
  const { effects: effectsEnabled, sound: soundEnabled, vertexDots, matchingArcs } = settings;
  const effectsRef = useRef<SandboxPlacementEffect[]>([]);
  const prevTilesRef = useRef<Tile[]>(tiles);
  const staticCacheRef = useRef<SandboxStaticCache | null>(null);

  // Detect newly locked tiles cleanly (ignoring Undo / Clear).
  useEffect(() => {
    const prev = prevTilesRef.current;
    prevTilesRef.current = tiles;

    if (!effectsEnabled || tiles.length < prev.length) {
      effectsRef.current = [];
    }
    if (tiles.length === prev.length + 1) {
      const placed = tiles[tiles.length - 1];
      if (effectsEnabled) {
        const now = performance.now();
        const seams = connectedEdgesForTile(prev, placed);
        effectsRef.current = [...pruneSandboxEffects(effectsRef.current, now), { tile: placed, seams, startTime: now }];
      }
      if (soundEnabled) playSound('lock');
    }
  }, [tiles, effectsEnabled, soundEnabled]);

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

    const indicators = { vertexDots, matchingArcs };
    const staticCanvas = ensureSandboxStaticCanvas(staticCacheRef, {
      backingW,
      backingH,
      dpr,
      zoom: camera.zoom,
      panX: camera.panX,
      panY: camera.panY,
      tiles,
      vertexDots,
      matchingArcs
    });

    let rafId: number | null = null;
    const paint = (now: number) => {
      const reduced = prefersReducedMotion();
      effectsRef.current = pruneSandboxEffects(effectsRef.current, now);
      const active = hasActiveSandboxEffects(effectsRef.current, now);

      ctx.setTransform(1, 0, 0, 1, 0, 0);
      const s = camera.zoom * dpr;
      if (staticCanvas) {
        ctx.drawImage(staticCanvas, 0, 0);
        ctx.setTransform(s, 0, 0, s, camera.panX * dpr, camera.panY * dpr);
        drawSandboxPreview(ctx, preview, SANDBOX_WORLD, indicators);
      } else {
        ctx.fillStyle = '#e2e8f0';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.setTransform(s, 0, 0, s, camera.panX * dpr, camera.panY * dpr);
        drawSandboxStaticLayer(ctx, tiles, SANDBOX_WORLD, indicators);
        drawSandboxPreview(ctx, preview, SANDBOX_WORLD, indicators);
      }
      if (active) {
        drawSandboxEffects(ctx, effectsRef.current, now, reduced);
        rafId = window.requestAnimationFrame(paint);
      } else {
        rafId = null;
      }
    };

    paint(performance.now());
    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, [canvasRef, tiles, preview, vpWidth, vpHeight, dpr, camera, effectsEnabled, vertexDots, matchingArcs]);
};
