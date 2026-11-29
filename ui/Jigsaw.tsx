// The jigsaw puzzle screen (spec 9). Every decision is made by jigsaw.ts;
// this keeps the state, wires controls and pointer hooks, and lays out the
// board alongside the scrollable piece tray.
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type RefObject,
  type SetStateAction
} from 'react';
import { Sparkles } from 'lucide-react';
import type { Point } from '../rules';
import {
  boundsOf,
  coverRect,
  isAllPlacedUnsolved,
  isSolved,
  newPuzzleForViewport,
  orderedBorderLoops,
  progress,
  repositionForViewport,
  resolveTrayFilter,
  rotateGroup,
  seedFromQuery,
  trayPieces,
  type Piece,
  type TrayFilter,
  type TraySort,
  type ViewportLayout
} from '../jigsaw';
import { rotateFreePlacementGroup } from '../freePlacement';
import {
  DEFAULT_CAMERA,
  easeCamera,
  isCameraAtFit,
  nextCameraOnResize,
  ZOOM_STEP,
  zoomCameraAt,
  type Camera
} from '../camera';
import type { JigsawSettings, PictureStyle, PuzzleSize } from '../settings';
import { formatDebugInfo } from '../debugInfo';
import { collectDebugEnvironment } from './collectDebugEnv';
import { samePieceRefs, samplePieceColorKeys, type Picture } from './jigsawDraw';
import { getPicturePlugin } from '../pictures';
import { JigsawHelp } from './JigsawHelp';
import { JigsawSettingsDialog } from './JigsawSettingsDialog';
import { JigsawToolbar } from './JigsawToolbar';
import { JigsawTray } from './JigsawTray';
import { RotateControls } from './RotateControls';
import { ZoomControls } from './ZoomControls';
import { useBoardSize, useIsPortrait, usePreventSafariGesture } from './useBoardSize';
import { useKeyboardControls, useWheelRotation, useZoomKeys } from './useControls';
import { useJigsawRenderAndEffects } from './useJigsawEffects';
import { useBoardPointers, useTrayInteraction } from './useJigsawPointers';

const isTouchDevice = typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0;
const newSeed = () => Math.floor(Math.random() * 2 ** 31);

const useJigsawPicture = (style: PictureStyle, homes: Piece['home'][], seed: number, pixelScale: number) => {
  const [custom, setCustom] = useState<Picture | null>(null);
  const picture = useMemo<Picture>(
    () => custom ?? getPicturePlugin(style).render({ homes, seed, pixelScale }),
    [custom, style, homes, seed, pixelScale]
  );

  const clearCustom = useCallback(() => setCustom(null), []);
  const chooseFile = useCallback((file: File) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      setCustom({ image: img, width: img.naturalWidth, height: img.naturalHeight });
      URL.revokeObjectURL(url);
    };
    img.src = url;
  }, []);

  return { picture, isCustom: custom !== null, clearCustom, chooseFile };
};

interface PuzzleState {
  size: PuzzleSize;
  seed: number;
  symmetric: boolean;
  basePieceIds: number[];
  baseHomes: Piece['home'][];
  pieces: Piece[];
  selectedId: number | null;
  homeBounds: ReturnType<typeof boundsOf>;
  borderLoops: Point[][];
  trayAll: Piece[];
  trayEdges: Piece[];
  layout: ViewportLayout;
  trayFilter: TrayFilter;
}

const homeBoundsOf = (pieces: readonly Piece[]) =>
  pieces.length ? boundsOf(pieces.map(p => p.home)) : { x: 0, y: 0, w: 0, h: 0 };

const makePuzzleState = (
  size: PuzzleSize,
  seed: number,
  width: number,
  height: number,
  symmetric: boolean
): PuzzleState => {
  const { pieces, layout } = newPuzzleForViewport(size, seed, { width, height }, symmetric);
  return {
    size,
    seed,
    symmetric,
    basePieceIds: pieces.map(p => p.id),
    baseHomes: pieces.map(p => p.home),
    pieces,
    selectedId: null,
    homeBounds: homeBoundsOf(pieces),
    borderLoops: orderedBorderLoops(pieces),
    trayAll: trayPieces(pieces, 'all'),
    trayEdges: trayPieces(pieces, 'edges'),
    layout,
    trayFilter: 'all'
  };
};

const FIT_TRANSITION_MS = 650;

const useBoardCamera = (viewport: { width: number; height: number }, animateEffects: boolean) => {
  const [camera, setCameraRaw] = useState<Camera>(DEFAULT_CAMERA);
  const cameraRef = useRef<Camera>(DEFAULT_CAMERA);
  const animRef = useRef<number | null>(null);

  useEffect(() => {
    cameraRef.current = camera;
  }, [camera]);

  const cancelAnimation = useCallback(() => {
    if (animRef.current !== null) {
      window.cancelAnimationFrame(animRef.current);
      animRef.current = null;
    }
  }, []);

  useEffect(() => cancelAnimation, [cancelAnimation]);

  const setCamera = useCallback(
    (next: Camera | ((c: Camera) => Camera)) => {
      cancelAnimation();
      setCameraRaw(next);
    },
    [cancelAnimation]
  );

  const clampToViewport = useCallback((vp: { width: number; height: number }) => {
    setCameraRaw(c => nextCameraOnResize(c, vp, animRef.current !== null).camera);
  }, []);

  const animateToFit = useCallback(() => {
    cancelAnimation();
    const from = cameraRef.current;
    if (isCameraAtFit(from)) return;
    const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (!animateEffects || reduced) {
      setCameraRaw(DEFAULT_CAMERA);
      return;
    }
    let start: number | null = null;
    const step = (now: number) => {
      if (start === null) start = now;
      const t = (now - start) / FIT_TRANSITION_MS;
      if (t >= 1) {
        animRef.current = null;
        setCameraRaw(DEFAULT_CAMERA);
        return;
      }
      setCameraRaw(easeCamera(from, DEFAULT_CAMERA, t));
      animRef.current = window.requestAnimationFrame(step);
    };
    animRef.current = window.requestAnimationFrame(step);
  }, [animateEffects, cancelAnimation]);

  const zoomAt = useCallback(
    (factor: number, focus: Point) => setCamera(c => zoomCameraAt(c, factor, focus, viewport)),
    [setCamera, viewport]
  );
  const zoomIn = useCallback(
    () => zoomAt(ZOOM_STEP, { x: viewport.width / 2, y: viewport.height / 2 }),
    [zoomAt, viewport.width, viewport.height]
  );
  const zoomOut = useCallback(
    () => zoomAt(1 / ZOOM_STEP, { x: viewport.width / 2, y: viewport.height / 2 }),
    [zoomAt, viewport.width, viewport.height]
  );
  const resetZoom = useCallback(() => setCamera(DEFAULT_CAMERA), [setCamera]);
  return { camera, setCamera, clampToViewport, zoomAt, zoomIn, zoomOut, resetZoom, animateToFit };
};

const BorderCompleteToast = () => (
  <div
    role="status"
    aria-live="polite"
    className="pointer-events-none absolute top-3 left-1/2 -translate-x-1/2 bg-slate-900/90 text-amber-200 border border-amber-400/70 shadow-lg rounded-full px-3.5 py-1.5 text-sm font-semibold flex items-center gap-1.5 backdrop-blur-xs"
  >
    <Sparkles size={15} className="text-amber-300" />
    Border complete!
  </div>
);

const AllPlacedNotice = () => (
  <div
    role="status"
    aria-live="polite"
    className="pointer-events-none absolute top-3 left-1/2 -translate-x-1/2 bg-slate-900/90 text-amber-200 border border-amber-400/70 shadow-lg rounded-full px-3.5 py-1.5 text-xs sm:text-sm font-semibold whitespace-nowrap backdrop-blur-xs"
  >
    All pieces placed — some aren&apos;t in the right spot yet
  </div>
);

const buildJigsawDebugInfo = (
  puzzle: PuzzleState,
  pictureLabel: string,
  settings: JigsawSettings,
  camera: Camera,
  trayFilter: TrayFilter,
  viewport: { width: number; height: number },
  isPortrait: boolean,
  dpr: number
): string => {
  const { placed, total } = progress(puzzle.pieces);
  return formatDebugInfo({
    mode: 'jigsaw',
    env: collectDebugEnvironment(viewport, isPortrait, dpr),
    settings,
    camera,
    layoutScale: puzzle.layout.scale,
    size: puzzle.size,
    seed: puzzle.seed,
    picture: pictureLabel,
    placed,
    total,
    solved: isSolved(puzzle.pieces),
    trayAll: trayPieces(puzzle.pieces, 'all').length,
    trayEdges: trayPieces(puzzle.pieces, 'edges').length,
    trayFilter
  });
};

const usePuzzleViewportSync = (
  measured: boolean,
  vpWidth: number,
  vpHeight: number,
  setPuzzle: Dispatch<SetStateAction<PuzzleState>>,
  setCamera: Dispatch<SetStateAction<Camera>>,
  clampToViewport: (vp: { width: number; height: number }) => void
) => {
  const initializedViewport = useRef(false);
  useEffect(() => {
    if (!measured) return;
    if (!initializedViewport.current) {
      initializedViewport.current = true;
      setPuzzle(prev => makePuzzleState(prev.size, prev.seed, vpWidth, vpHeight, prev.symmetric));
      setCamera(DEFAULT_CAMERA);
      return;
    }
    setPuzzle(prev => {
      const next = repositionForViewport(prev.pieces, { width: vpWidth, height: vpHeight });
      return {
        ...prev,
        ...next,
        homeBounds: homeBoundsOf(next.pieces),
        borderLoops: orderedBorderLoops(next.pieces),
        trayAll: trayPieces(next.pieces, 'all'),
        trayEdges: trayPieces(next.pieces, 'edges')
      };
    });
    clampToViewport({ width: vpWidth, height: vpHeight });
  }, [measured, vpWidth, vpHeight, setPuzzle, setCamera, clampToViewport]);
};

const computePictureRect = (picture: Picture, box: ReturnType<typeof boundsOf>) =>
  box.w > 0 && box.h > 0 ? coverRect(picture.width, picture.height, box) : { x: 0, y: 0, w: 1, h: 1 };

const useJigsawSession = (
  settings: JigsawSettings,
  patchSettings: (patch: Partial<JigsawSettings>) => void,
  vpWidth: number,
  vpHeight: number,
  measured: boolean,
  cam: ReturnType<typeof useBoardCamera>
) => {
  const [puzzle, setPuzzle] = useState<PuzzleState>(() =>
    makePuzzleState(
      settings.size,
      seedFromQuery(window.location.search) ?? newSeed(),
      vpWidth,
      vpHeight,
      settings.symmetric
    )
  );
  const setSelectedId = useCallback(
    (id: number | null) => setPuzzle(prev => (prev.selectedId === id ? prev : { ...prev, selectedId: id })),
    []
  );

  usePuzzleViewportSync(measured, vpWidth, vpHeight, setPuzzle, cam.setCamera, cam.clampToViewport);

  const { resetZoom } = cam;
  const startPuzzle = useCallback(
    (s: PuzzleSize, sym = settings.symmetric) => {
      setPuzzle(makePuzzleState(s, newSeed(), vpWidth, vpHeight, sym));
      resetZoom();
    },
    [settings.symmetric, vpWidth, vpHeight, resetZoom]
  );
  const restartPuzzle = useCallback(() => startPuzzle(puzzle.size), [startPuzzle, puzzle.size]);

  const setTrayFilter = useCallback((filter: TrayFilter) => {
    setPuzzle(prev => ({ ...prev, trayFilter: resolveTrayFilter(prev.pieces, filter) }));
  }, []);

  const changeSize = (s: PuzzleSize) => {
    patchSettings({ size: s });
    if (s !== puzzle.size) startPuzzle(s, settings.symmetric);
  };

  const changeSymmetric = (sym: boolean) => {
    patchSettings({ symmetric: sym });
    if (sym !== puzzle.symmetric) startPuzzle(puzzle.size, sym);
  };

  const changeFreePlacement = (fp: boolean) => {
    patchSettings({ freePlacement: fp });
    if (fp !== settings.freePlacement) startPuzzle(puzzle.size, settings.symmetric);
  };

  const updatePieces = useCallback((fn: (ps: Piece[]) => Piece[]) => {
    setPuzzle(prev => {
      const nextPieces = fn(prev.pieces);
      const nextAll = trayPieces(nextPieces, 'all');
      const nextEdges = trayPieces(nextPieces, 'edges');
      const trayAll = samePieceRefs(prev.trayAll, nextAll) ? prev.trayAll : nextAll;
      const trayEdges = samePieceRefs(prev.trayEdges, nextEdges) ? prev.trayEdges : nextEdges;
      const prevSel = prev.selectedId !== null ? prev.pieces.find(p => p.id === prev.selectedId) : undefined;
      const nextSel = prev.selectedId !== null ? nextPieces.find(p => p.id === prev.selectedId) : undefined;
      const selectedId = prevSel && !prevSel.locked && nextSel?.locked ? null : prev.selectedId;
      return {
        ...prev,
        pieces: nextPieces,
        selectedId,
        trayAll,
        trayEdges,
        trayFilter: resolveTrayFilter(nextPieces, prev.trayFilter)
      };
    });
  }, []);

  const rotate = useCallback(
    (steps: number) => {
      if (puzzle.selectedId === null) return;
      const targetId = puzzle.selectedId;
      updatePieces(ps =>
        settings.freePlacement ? rotateFreePlacementGroup(ps, targetId, steps) : rotateGroup(ps, targetId, steps)
      );
    },
    [puzzle.selectedId, settings.freePlacement, updatePieces]
  );

  return {
    puzzle,
    selectedId: puzzle.selectedId,
    setSelectedId,
    restartPuzzle,
    setTrayFilter,
    changeSize,
    changeSymmetric,
    changeFreePlacement,
    updatePieces,
    rotate
  };
};

interface JigsawOverlaysProps {
  overlay: 'none' | 'settings' | 'help';
  settings: JigsawSettings;
  onChange: (patch: Partial<JigsawSettings>) => void;
  onChangeSize: (s: PuzzleSize) => void;
  onChangeSymmetric: (sym: boolean) => void;
  onChangeFreePlacement: (fp: boolean) => void;
  getDebugInfo: () => string;
  onClose: () => void;
}

const JigsawOverlays = ({
  overlay,
  settings,
  onChange,
  onChangeSize,
  onChangeSymmetric,
  onChangeFreePlacement,
  getDebugInfo,
  onClose
}: JigsawOverlaysProps) => (
  <>
    {overlay === 'settings' && (
      <JigsawSettingsDialog
        settings={settings}
        onChange={onChange}
        onChangeSize={onChangeSize}
        onChangeSymmetric={onChangeSymmetric}
        onChangeFreePlacement={onChangeFreePlacement}
        getDebugInfo={getDebugInfo}
        onClose={onClose}
      />
    )}
    {overlay === 'help' && <JigsawHelp isTouchDevice={isTouchDevice} onClose={onClose} />}
  </>
);

interface JigsawBoardStageProps {
  containerRef: RefObject<HTMLDivElement | null>;
  canvasRef: RefObject<HTMLCanvasElement | null>;
  boardHandlers: ReturnType<typeof useBoardPointers>;
  cam: ReturnType<typeof useBoardCamera>;
  isPortrait: boolean;
  canRotate: boolean;
  onRotate: (steps: number) => void;
  borderToast: boolean;
  allPlacedUnsolved: boolean;
}

const JigsawBoardStage = ({
  containerRef,
  canvasRef,
  boardHandlers,
  cam,
  isPortrait,
  canRotate,
  onRotate,
  borderToast,
  allPlacedUnsolved
}: JigsawBoardStageProps) => (
  <div ref={containerRef} className="flex-1 min-h-0 min-w-0 relative overflow-hidden bg-white">
    <canvas
      ref={canvasRef}
      onPointerDown={boardHandlers.onPointerDown}
      onPointerMove={boardHandlers.onPointerMove}
      onPointerUp={boardHandlers.onPointerUp}
      onPointerCancel={boardHandlers.onPointerUp}
      onContextMenu={boardHandlers.onContextMenu}
      style={{ touchAction: 'none' }}
      className="absolute inset-0 w-full h-full cursor-grab active:cursor-grabbing"
    />
    <ZoomControls
      camera={cam.camera}
      isPortrait={isPortrait}
      onZoomIn={cam.zoomIn}
      onZoomOut={cam.zoomOut}
      onReset={cam.resetZoom}
    />
    {canRotate && <RotateControls isPortrait={isPortrait} onRotate={onRotate} />}
    {borderToast && <BorderCompleteToast />}
    {!borderToast && allPlacedUnsolved && <AllPlacedNotice />}
  </div>
);

const useTrayColorKeys = (
  sort: TraySort,
  pieceIds: readonly number[],
  homes: readonly Piece['home'][],
  picture: Picture
) =>
  useMemo(
    () => (sort === 'color' ? samplePieceColorKeys(pieceIds, homes, picture) : undefined),
    [sort, pieceIds, homes, picture]
  );

interface JigsawProps {
  modeSwitch: ReactNode;
  active: boolean;
  settings: JigsawSettings;
  onChangeSettings: (patch: Partial<JigsawSettings>) => void;
}

export const Jigsaw = ({ modeSwitch, active, settings, onChangeSettings: patchSettings }: JigsawProps) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const trayRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const isPortrait = useIsPortrait();
  const { width: vpWidth, height: vpHeight, dpr, measured } = useBoardSize(containerRef);
  const viewport = useMemo(() => ({ width: vpWidth, height: vpHeight }), [vpWidth, vpHeight]);

  const cam = useBoardCamera(viewport, settings.effects);
  const session = useJigsawSession(settings, patchSettings, vpWidth, vpHeight, measured, cam);
  const { puzzle, selectedId } = session;
  const { pieces, layout, trayFilter } = puzzle;

  const pic = useJigsawPicture(
    settings.picture,
    puzzle.baseHomes,
    puzzle.seed,
    Math.max(2, Math.min(4, Math.ceil(layout.scale * cam.camera.zoom * dpr)))
  );
  const [traySort, setTraySort] = useState<TraySort>('default');
  const [dropHighlight, setDropHighlight] = useState(false);
  const [overlay, setOverlay] = useState<'none' | 'settings' | 'help'>('none');

  const { placed, total } = progress(pieces);
  const solved = isSolved(pieces);
  const allPlacedUnsolved = isAllPlacedUnsolved(pieces);
  const colorKeys = useTrayColorKeys(traySort, puzzle.basePieceIds, puzzle.baseHomes, pic.picture);

  const { clearCustom } = pic;
  const selectPicture = useCallback(
    (style: PictureStyle) => {
      clearCustom();
      patchSettings({ picture: style });
    },
    [clearCustom, patchSettings]
  );
  const openSettings = useCallback(() => setOverlay('settings'), []);
  const openHelp = useCallback(() => setOverlay('help'), []);
  const closeOverlay = useCallback(() => setOverlay('none'), []);

  const handleStartFromTray = useTrayInteraction(
    canvasRef,
    trayRef,
    layout,
    viewport,
    cam.camera,
    isPortrait,
    settings.freePlacement,
    session.updatePieces,
    session.setSelectedId
  );
  const boardHandlers = useBoardPointers(
    trayRef,
    pieces,
    selectedId,
    layout,
    viewport,
    cam.camera,
    settings.freePlacement,
    cam.setCamera,
    session.updatePieces,
    session.setSelectedId,
    setDropHighlight
  );

  useKeyboardControls(session.rotate, undefined, active);
  useZoomKeys(cam.zoomIn, cam.zoomOut, cam.resetZoom, active);
  useWheelRotation(canvasRef, session.rotate, cam.zoomAt);
  usePreventSafariGesture(canvasRef);

  const pictureRect = useMemo(
    () => computePictureRect(pic.picture, puzzle.homeBounds),
    [pic.picture, puzzle.homeBounds]
  );
  const view = useMemo(
    () => ({ pieces, picture: pic.picture, settings, selectedId, board: layout.board }),
    [pieces, pic.picture, settings, selectedId, layout.board]
  );
  const puzzleKey = `${puzzle.seed}:${puzzle.size}:${puzzle.symmetric}:${settings.freePlacement}`;
  const { borderToast } = useJigsawRenderAndEffects(
    canvasRef,
    view,
    pictureRect,
    puzzle.borderLoops,
    puzzleKey,
    vpWidth,
    vpHeight,
    dpr,
    layout.scale,
    cam.camera,
    cam.animateToFit
  );

  const selectedPiece = pieces.find(p => p.id === selectedId);
  const canRotate = !!selectedPiece && !selectedPiece.locked && !selectedPiece.inTray;
  const pictureLabel = pic.isCustom ? 'custom' : settings.picture;

  return (
    <div className="w-full h-dvh overflow-hidden bg-slate-900 flex flex-col game-shell">
      <JigsawToolbar
        modeSwitch={modeSwitch}
        onNewPuzzle={session.restartPuzzle}
        picture={pictureLabel}
        onPicture={selectPicture}
        onChoosePicture={pic.chooseFile}
        placed={placed}
        total={total}
        solved={solved}
        onOpenSettings={openSettings}
        onOpenHelp={openHelp}
      />

      <div className={`flex-1 min-h-0 flex ${isPortrait ? 'flex-col' : 'flex-row'}`}>
        <JigsawBoardStage
          containerRef={containerRef}
          canvasRef={canvasRef}
          boardHandlers={boardHandlers}
          cam={cam}
          isPortrait={isPortrait}
          canRotate={canRotate}
          onRotate={session.rotate}
          borderToast={borderToast}
          allPlacedUnsolved={allPlacedUnsolved}
        />

        <JigsawTray
          trayRef={trayRef}
          allInTray={puzzle.trayAll}
          edgesInTray={puzzle.trayEdges}
          picture={pic.picture}
          pictureRect={pictureRect}
          showOutlines={settings.showOutlines}
          filter={trayFilter}
          onFilter={session.setTrayFilter}
          sort={traySort}
          onSort={setTraySort}
          colorKeys={colorKeys}
          isPortrait={isPortrait}
          dropHighlight={dropHighlight}
          onStartFromTray={handleStartFromTray}
        />
      </div>

      <JigsawOverlays
        overlay={overlay}
        settings={settings}
        onChange={patchSettings}
        onChangeSize={session.changeSize}
        onChangeSymmetric={session.changeSymmetric}
        onChangeFreePlacement={session.changeFreePlacement}
        getDebugInfo={() =>
          buildJigsawDebugInfo(puzzle, pictureLabel, settings, cam.camera, trayFilter, viewport, isPortrait, dpr)
        }
        onClose={closeOverlay}
      />
    </div>
  );
};
