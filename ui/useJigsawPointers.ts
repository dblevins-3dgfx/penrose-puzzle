// Pointer interaction hooks for the jigsaw board and piece tray (spec 9):
// piece dragging, background panning, two-finger pinch-to-zoom/pan, tray
// drag-out and tap-to-pop, and dropping single loose pieces back into the tray.
import { useCallback, useEffect, useRef, type MouseEvent, type PointerEvent, type RefObject } from 'react';
import type { BoardSize, Point } from '../rules';
import { panCamera, screenToWorld, zoomCameraAt, type Camera } from '../camera';
import { isTrayTap, nextTrayPhase, TAP_MAX_MOVE, type TrayGesturePhase } from '../gestures';
import {
  bringToFront,
  canReturnToTray,
  isGroupSelected,
  moveGroup,
  pieceAt,
  popSpotOnBoard,
  returnToTray,
  rotateGroup,
  settleGroup,
  shouldTapRotate,
  takeFromTray,
  type Piece,
  type ViewportLayout
} from '../jigsaw';
import { placedPieceAt, rotateFreePlacementGroup, settleFreePlacementGroup, unplacePiece } from '../freePlacement';
import {
  IDLE_GESTURE,
  isInElement,
  pairMetrics,
  startPanGesture,
  stepPanGesture,
  stepPinch,
  type BoardGesture
} from './pointerUtils';

const rectToBoard = (rect: DOMRect, clientX: number, clientY: number, layoutScale: number, camera: Camera): Point =>
  screenToWorld({ x: clientX - rect.left, y: clientY - rect.top }, layoutScale, camera);

const clientToBoard = (
  canvas: HTMLCanvasElement,
  clientX: number,
  clientY: number,
  layoutScale: number,
  camera: Camera
): Point => rectToBoard(canvas.getBoundingClientRect(), clientX, clientY, layoutScale, camera);

const pointInRect = (rect: DOMRect | null, x: number, y: number): boolean =>
  rect !== null && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;

const settleForMode = (pieces: readonly Piece[], id: number, freePlacement: boolean): Piece[] =>
  freePlacement ? settleFreePlacementGroup(pieces, id) : settleGroup(pieces, id);

const rotateForMode = (pieces: readonly Piece[], id: number, steps: number, freePlacement: boolean): Piece[] =>
  freePlacement ? rotateFreePlacementGroup(pieces, id, steps) : rotateGroup(pieces, id, steps);

// Handles dragging pieces out of the tray onto the board and tapping tray
// pieces to pop them into the visible center of the current camera view.
export const useTrayInteraction = (
  canvasRef: RefObject<HTMLCanvasElement | null>,
  trayRef: RefObject<HTMLDivElement | null>,
  layout: ViewportLayout,
  viewport: BoardSize,
  camera: Camera,
  isPortrait: boolean,
  freePlacement: boolean,
  updatePieces: (fn: (ps: Piece[]) => Piece[]) => void,
  onSelect: (id: number | null) => void
) =>
  useCallback(
    (id: number, startEvent: PointerEvent<HTMLButtonElement>) => {
      if (startEvent.button !== 0) return;
      const startX = startEvent.clientX,
        startY = startEvent.clientY;
      const isTouch = startEvent.pointerType === 'touch';
      let phase: TrayGesturePhase = 'pending';
      let canvasRect: DOMRect | null = null;
      let pendingPt: Point | null = null;
      let moveRaf: number | null = null;

      const applyPendingMove = () => {
        if (moveRaf !== null) {
          window.cancelAnimationFrame(moveRaf);
          moveRaf = null;
        }
        const pt = pendingPt;
        if (!pt) return;
        pendingPt = null;
        updatePieces(ps => {
          const piece = ps.find(q => q.id === id);
          return piece ? moveGroup(ps, id, pt.x - piece.x, pt.y - piece.y, layout.board) : ps;
        });
      };

      const onMove = (e: globalThis.PointerEvent) => {
        const canvas = canvasRef.current;
        if (!canvas || phase === 'scrolling') return;
        const prevPhase = phase;
        phase = nextTrayPhase(phase, isTouch, isPortrait, e.clientX - startX, e.clientY - startY);
        if (phase !== 'lifted') return;
        if (!canvasRect) canvasRect = canvas.getBoundingClientRect();
        const pt = rectToBoard(canvasRect, e.clientX, e.clientY, layout.scale, camera);
        if (prevPhase === 'pending') {
          onSelect(id);
          updatePieces(ps => takeFromTray(ps, id, pt, layout.board));
          return;
        }
        pendingPt = pt;
        if (moveRaf === null) moveRaf = window.requestAnimationFrame(applyPendingMove);
      };

      const finish = (e: globalThis.PointerEvent, cancelled: boolean) => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onCancel);
        applyPendingMove();
        if (phase === 'lifted') {
          if (!cancelled && isInElement(trayRef.current, e.clientX, e.clientY)) {
            onSelect(null);
            updatePieces(ps => returnToTray(ps, id));
          } else {
            updatePieces(ps => settleForMode(ps, id, freePlacement));
          }
          return;
        }
        if (isTrayTap(phase, cancelled, Math.hypot(e.clientX - startX, e.clientY - startY))) {
          const anchor = screenToWorld({ x: viewport.width / 2, y: viewport.height / 2 }, layout.scale, camera);
          onSelect(id);
          updatePieces(ps => takeFromTray(ps, id, popSpotOnBoard(ps, layout.board, anchor), layout.board));
        }
      };

      const onUp = (e: globalThis.PointerEvent) => finish(e, false);
      const onCancel = (e: globalThis.PointerEvent) => finish(e, true);

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onCancel);
    },
    [
      canvasRef,
      trayRef,
      layout.scale,
      layout.board,
      viewport.width,
      viewport.height,
      camera,
      isPortrait,
      freePlacement,
      updatePieces,
      onSelect
    ]
  );

interface JigsawDrag {
  id: number;
  dx: number;
  dy: number;
  startX: number;
  startY: number;
  maxMove: number;
  wasSelected: boolean;
  canReturn: boolean;
  needsUnplace: boolean;
  canvasRect: DOMRect;
  trayRect: DOMRect | null;
}

const makeDragGesture = (
  piece: Piece,
  boardPt: Point,
  e: PointerEvent<HTMLCanvasElement>,
  wasSelected: boolean,
  canReturn: boolean,
  needsUnplace: boolean,
  canvasRect: DOMRect,
  trayEl: HTMLDivElement | null
): JigsawDrag & { mode: 'drag' } => ({
  mode: 'drag',
  id: piece.id,
  dx: boardPt.x - piece.x,
  dy: boardPt.y - piece.y,
  startX: e.clientX,
  startY: e.clientY,
  maxMove: 0,
  wasSelected,
  canReturn,
  needsUnplace,
  canvasRect,
  trayRect: trayEl?.getBoundingClientRect() ?? null
});

interface PendingBoardMove {
  id: number;
  targetX: number;
  targetY: number;
  dropActive: boolean;
}

const useCoalescedBoardMove = (
  board: BoardSize,
  updatePieces: (fn: (ps: Piece[]) => Piece[]) => void,
  onDropHighlight: (active: boolean) => void
) => {
  const pendingRef = useRef<PendingBoardMove | null>(null);
  const rafRef = useRef<number | null>(null);

  const flush = useCallback(() => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    const move = pendingRef.current;
    if (!move) return;
    pendingRef.current = null;
    onDropHighlight(move.dropActive);
    updatePieces(ps => {
      const piece = ps.find(q => q.id === move.id);
      return piece ? moveGroup(ps, move.id, move.targetX - piece.x, move.targetY - piece.y, board) : ps;
    });
  }, [board, onDropHighlight, updatePieces]);

  const schedule = useCallback(
    (move: PendingBoardMove) => {
      pendingRef.current = move;
      if (rafRef.current === null) rafRef.current = window.requestAnimationFrame(flush);
    },
    [flush]
  );

  useEffect(
    () => () => {
      if (rafRef.current !== null) window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
      pendingRef.current = null;
    },
    []
  );

  return { schedule, flush };
};

// Handles board canvas pointer events: loose piece drag, tap-to-rotate (first
// tap selects, subsequent tap rotates 36°), tap-then-drag lifting of placed
// pieces in Free Placement mode, empty-board pan (or deselect on quick tap),
// two-finger touch pinch-to-zoom/pan, and right-click rotation.
export const useBoardPointers = (
  trayRef: RefObject<HTMLDivElement | null>,
  pieces: Piece[],
  selectedId: number | null,
  layout: ViewportLayout,
  viewport: BoardSize,
  camera: Camera,
  freePlacement: boolean,
  setCamera: (fn: (c: Camera) => Camera) => void,
  updatePieces: (fn: (ps: Piece[]) => Piece[]) => void,
  onSelect: (id: number | null) => void,
  onDropHighlight: (active: boolean) => void
) => {
  const gesture = useRef<BoardGesture<JigsawDrag>>(IDLE_GESTURE);
  const tapPlacedIdRef = useRef<number | null>(null);
  const touches = useRef<Map<number, Point>>(new Map());
  const { schedule: scheduleMove, flush: flushPendingMove } = useCoalescedBoardMove(
    layout.board,
    updatePieces,
    onDropHighlight
  );

  const onPointerDown = (e: PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    e.currentTarget.setPointerCapture?.(e.pointerId);

    if (e.pointerType === 'touch') {
      touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (touches.current.size === 2) {
        const prev = gesture.current;
        tapPlacedIdRef.current = null;
        gesture.current = { mode: 'pinch', metrics: pairMetrics([...touches.current.values()] as [Point, Point]) };
        if (prev.mode === 'drag') {
          flushPendingMove();
          onDropHighlight(false);
          if (!prev.needsUnplace && prev.maxMove > TAP_MAX_MOVE) {
            updatePieces(ps => settleForMode(ps, prev.id, freePlacement));
          }
        }
        return;
      }
      if (touches.current.size > 2) return;
    }

    const canvasRect = e.currentTarget.getBoundingClientRect();
    const p = rectToBoard(canvasRect, e.clientX, e.clientY, layout.scale, camera);
    const i = pieceAt(pieces, p);
    if (i < 0) {
      const placedIdx = freePlacement ? placedPieceAt(pieces, p) : -1;
      if (placedIdx >= 0 && pieces[placedIdx].id === selectedId) {
        tapPlacedIdRef.current = null;
        gesture.current = makeDragGesture(pieces[placedIdx], p, e, false, true, true, canvasRect, trayRef.current);
        return;
      }
      tapPlacedIdRef.current = placedIdx >= 0 ? pieces[placedIdx].id : null;
      gesture.current = startPanGesture(e.pointerId, e.clientX, e.clientY);
      return;
    }
    const piece = pieces[i];
    tapPlacedIdRef.current = null;
    gesture.current = makeDragGesture(
      piece,
      p,
      e,
      isGroupSelected(pieces, selectedId, piece.id),
      canReturnToTray(pieces, piece.id),
      false,
      canvasRect,
      trayRef.current
    );
    onSelect(piece.id);
    updatePieces(ps => bringToFront(ps, i));
  };

  const onPointerMove = (e: PointerEvent<HTMLCanvasElement>) => {
    if (e.pointerType === 'touch' && touches.current.has(e.pointerId)) {
      touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }

    const g = gesture.current;
    if (g.mode === 'pinch') {
      if (touches.current.size !== 2) return;
      const { next, dx, dy, factor, focus } = stepPinch(g.metrics, [...touches.current.values()], e.currentTarget);
      gesture.current = { mode: 'pinch', metrics: next };
      setCamera(c => zoomCameraAt(panCamera(c, dx, dy, viewport), factor, focus, viewport));
      return;
    }
    if (g.mode === 'pan') {
      if (g.pointerId !== e.pointerId) return;
      const { next, dx, dy } = stepPanGesture(g, e.clientX, e.clientY);
      gesture.current = next;
      setCamera(c => panCamera(c, dx, dy, viewport));
      return;
    }
    if (g.mode !== 'drag') return;

    g.maxMove = Math.max(g.maxMove, Math.hypot(e.clientX - g.startX, e.clientY - g.startY));
    if (g.maxMove <= TAP_MAX_MOVE) return;
    if (g.needsUnplace) {
      g.needsUnplace = false;
      updatePieces(ps => unplacePiece(ps, g.id));
    }
    const p = rectToBoard(g.canvasRect, e.clientX, e.clientY, layout.scale, camera);
    scheduleMove({
      id: g.id,
      targetX: p.x - g.dx,
      targetY: p.y - g.dy,
      dropActive: g.canReturn && pointInRect(g.trayRect, e.clientX, e.clientY)
    });
  };

  const onPointerUp = (e: PointerEvent<HTMLCanvasElement>) => {
    if (e.pointerType === 'touch') touches.current.delete(e.pointerId);

    const g = gesture.current;
    if (g.mode === 'pinch') {
      if (touches.current.size < 2) gesture.current = IDLE_GESTURE;
      return;
    }
    if (g.mode === 'pan') {
      if (g.pointerId !== e.pointerId) return;
      gesture.current = IDLE_GESTURE;
      const tappedPlaced = tapPlacedIdRef.current;
      tapPlacedIdRef.current = null;
      if (g.maxMove <= TAP_MAX_MOVE) onSelect(tappedPlaced);
      return;
    }
    if (g.mode !== 'drag') return;

    gesture.current = IDLE_GESTURE;
    flushPendingMove();
    onDropHighlight(false);
    if (g.needsUnplace) {
      onSelect(null);
      return;
    }
    if (shouldTapRotate(g.wasSelected, g.maxMove)) {
      updatePieces(ps => rotateForMode(ps, g.id, e.shiftKey ? -1 : 1, freePlacement));
      return;
    }
    if (g.maxMove <= TAP_MAX_MOVE) return;
    if (g.canReturn && isInElement(trayRef.current, e.clientX, e.clientY)) {
      onSelect(null);
      updatePieces(ps => returnToTray(ps, g.id));
      return;
    }
    updatePieces(ps => settleForMode(ps, g.id, freePlacement));
  };

  const onContextMenu = (e: MouseEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const i = pieceAt(pieces, clientToBoard(e.currentTarget, e.clientX, e.clientY, layout.scale, camera));
    if (i < 0) return;
    const id = pieces[i].id;
    onSelect(id);
    updatePieces(ps => rotateForMode(bringToFront(ps, i), id, e.shiftKey ? -1 : 1, freePlacement));
  };

  return { onPointerDown, onPointerMove, onPointerUp, onContextMenu };
};
