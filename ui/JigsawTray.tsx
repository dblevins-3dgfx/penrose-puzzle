// Scrollable tray for unplaced jigsaw pieces (spec 9): right-hand sidebar in
// landscape, horizontal bottom strip in portrait, partitioned into upright
// Kites and Darts sections with All/Edges filtering, multi-border-first or
// dominant-color sorting, quick shape jumps, and returned-piece pinning.
import { memo, useEffect, useMemo, useRef, type PointerEvent, type RefObject } from 'react';
import { Palette } from 'lucide-react';
import {
  coverRect,
  isEdgePiece,
  organizeTrayPieces,
  type Piece,
  type PieceColorKey,
  type TrayFilter,
  type TraySort
} from '../jigsaw';
import { drawPieceThumb, type Picture } from './jigsawDraw';

interface Props {
  trayRef: RefObject<HTMLDivElement | null>;
  allInTray: Piece[];
  edgesInTray: Piece[];
  picture: Picture;
  pictureRect: ReturnType<typeof coverRect>;
  showOutlines: boolean;
  filter: TrayFilter;
  onFilter: (filter: TrayFilter) => void;
  sort: TraySort;
  onSort: (sort: TraySort) => void;
  colorKeys?: ReadonlyMap<number, PieceColorKey>;
  isPortrait: boolean;
  dropHighlight: boolean;
  onStartFromTray: (id: number, e: PointerEvent<HTMLButtonElement>) => void;
}

const THUMB_SIZE = 64;

interface ThumbProps {
  piece: Piece;
  picture: Picture;
  pictureRect: ReturnType<typeof coverRect>;
  showOutlines: boolean;
  isPortrait: boolean;
  onStart: (id: number, e: PointerEvent<HTMLButtonElement>) => void;
}

const PieceThumb = memo(({ piece, picture, pictureRect, showOutlines, isPortrait, onStart }: ThumbProps) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const dpr = Math.max(1, Math.min(2, window.devicePixelRatio || 1));
    const px = Math.round(THUMB_SIZE * dpr);
    if (canvas.width !== px || canvas.height !== px) {
      canvas.width = px;
      canvas.height = px;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawPieceThumb(ctx, piece, picture, pictureRect, THUMB_SIZE, showOutlines);
  }, [piece, picture, pictureRect, showOutlines]);

  const shapeLabel = piece.home.type === 'kite' ? 'Kite' : 'Dart';
  const edgeSuffix = isEdgePiece(piece) ? ' (edge)' : '';

  return (
    <button
      type="button"
      onPointerDown={e => onStart(piece.id, e)}
      aria-label={`${shapeLabel} piece ${piece.id + 1}${edgeSuffix}`}
      style={{ touchAction: isPortrait ? 'pan-x' : 'pan-y' }}
      className="relative shrink-0 w-16 h-16 rounded-md bg-slate-100 hover:bg-white shadow-sm hover:ring-2 hover:ring-sky-400 flex items-center justify-center cursor-grab active:cursor-grabbing select-none"
    >
      <canvas ref={canvasRef} className="w-16 h-16 pointer-events-none" />
      {piece.returned !== undefined && (
        <span
          aria-hidden="true"
          title="Returned from board"
          className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-sky-500"
        />
      )}
    </button>
  );
});

const FilterPills = ({
  filter,
  onFilter,
  allCount,
  edgeCount,
  fullWidth
}: {
  filter: TrayFilter;
  onFilter: (f: TrayFilter) => void;
  allCount: number;
  edgeCount: number;
  fullWidth: boolean;
}) => (
  <div
    className={`flex rounded-md bg-slate-900/70 p-0.5 text-xs ${fullWidth ? 'w-full' : ''}`}
    role="group"
    aria-label="Tray filter"
  >
    {(
      [
        ['all', `All (${allCount})`],
        ['edges', `Edges (${edgeCount})`]
      ] as const
    ).map(([key, label]) => (
      <button
        key={key}
        type="button"
        aria-pressed={filter === key}
        disabled={key === 'edges' && edgeCount === 0}
        onClick={() => onFilter(key)}
        className={`${fullWidth ? 'flex-1' : ''} px-2 py-0.5 rounded font-semibold whitespace-nowrap disabled:opacity-40 disabled:cursor-not-allowed ${
          filter === key ? 'bg-slate-600 text-white' : 'text-slate-400 hover:text-white'
        }`}
      >
        {label}
      </button>
    ))}
  </div>
);

const SortAndJumpControls = ({
  sort,
  onSort,
  showJump,
  onJumpKites,
  onJumpDarts
}: {
  sort: TraySort;
  onSort: (s: TraySort) => void;
  showJump: boolean;
  onJumpKites: () => void;
  onJumpDarts: () => void;
}) => (
  <div className="flex items-center justify-between gap-1">
    <button
      type="button"
      aria-pressed={sort === 'color'}
      title={sort === 'color' ? 'Sorted by dominant color (click for default order)' : 'Sort pieces by dominant color'}
      onClick={() => onSort(sort === 'color' ? 'default' : 'color')}
      className={`px-2 py-0.5 rounded text-[11px] font-semibold flex items-center gap-1 whitespace-nowrap transition-colors ${
        sort === 'color' ? 'bg-sky-600 text-white' : 'bg-slate-900/70 text-slate-300 hover:text-white'
      }`}
    >
      <Palette size={12} />
      Color
    </button>
    {showJump && (
      <div className="flex rounded bg-slate-900/70 p-0.5 text-[11px]" role="group" aria-label="Jump to shape">
        <button
          type="button"
          onClick={onJumpKites}
          className="px-1.5 py-0.5 rounded font-semibold text-slate-300 hover:text-white hover:bg-slate-700/80"
        >
          Kites
        </button>
        <button
          type="button"
          onClick={onJumpDarts}
          className="px-1.5 py-0.5 rounded font-semibold text-slate-300 hover:text-white hover:bg-slate-700/80"
        >
          Darts
        </button>
      </div>
    )}
  </div>
);

const SectionLabel = ({
  label,
  count,
  isPortrait,
  hasTopBorder,
  markerRef
}: {
  label: string;
  count: number;
  isPortrait: boolean;
  hasTopBorder: boolean;
  markerRef: RefObject<HTMLDivElement | null>;
}) =>
  isPortrait ? (
    <div
      ref={markerRef}
      className="shrink-0 h-16 px-1.5 rounded-md bg-slate-900/80 border border-slate-700/70 flex flex-col items-center justify-center text-[10px] font-semibold uppercase tracking-wide text-slate-300 leading-tight select-none"
    >
      <span>{label}</span>
      <span className="text-slate-400 font-normal mt-0.5">{count}</span>
    </div>
  ) : (
    <div
      ref={markerRef}
      className={`col-span-2 w-full flex items-center justify-between px-1 text-[11px] font-semibold uppercase tracking-wide text-slate-400 select-none ${
        hasTopBorder ? 'pt-2 mt-0.5 border-t border-slate-700/70' : 'pt-0.5'
      }`}
    >
      <span>{label}</span>
      <span className="text-slate-500">{count}</span>
    </div>
  );

export const JigsawTray = memo(
  ({
    trayRef,
    allInTray,
    edgesInTray,
    picture,
    pictureRect,
    showOutlines,
    filter,
    onFilter,
    sort,
    onSort,
    colorKeys,
    isPortrait,
    dropHighlight,
    onStartFromTray
  }: Props) => {
    const kitesRef = useRef<HTMLDivElement>(null);
    const dartsRef = useRef<HTMLDivElement>(null);

    const { kites, darts } = useMemo(
      () => organizeTrayPieces(filter === 'edges' ? edgesInTray : allInTray, filter, sort, colorKeys),
      [filter, edgesInTray, allInTray, sort, colorKeys]
    );

    const scrollTo = (target: RefObject<HTMLDivElement | null>) =>
      target.current?.scrollIntoView({ behavior: 'smooth', block: 'start', inline: 'start' });

    const containerClass = isPortrait
      ? 'shrink-0 border-t border-slate-700/70 flex flex-col'
      : 'w-[calc(10.5rem+env(safe-area-inset-right))] lg:w-[calc(11.5rem+env(safe-area-inset-right))] shrink-0 border-l border-slate-700/70 flex flex-col';

    const containerStyle = isPortrait
      ? {
          paddingBottom: 'env(safe-area-inset-bottom)',
          paddingLeft: 'env(safe-area-inset-left)',
          paddingRight: 'env(safe-area-inset-right)'
        }
      : {
          paddingRight: 'env(safe-area-inset-right)',
          paddingBottom: 'env(safe-area-inset-bottom)'
        };

    const listClass = isPortrait
      ? 'h-[76px] flex flex-row items-center gap-1.5 px-2 py-1 overflow-x-auto overflow-y-hidden overscroll-contain'
      : 'flex-1 min-h-0 grid grid-cols-2 content-start justify-items-center gap-1.5 p-1.5 overflow-y-auto overflow-x-hidden overscroll-contain';

    const showJump = kites.length > 0 && darts.length > 0;
    const shownCount = kites.length + darts.length;

    return (
      <aside
        ref={trayRef}
        aria-label="Piece tray"
        style={containerStyle}
        className={`${containerClass} ${
          dropHighlight ? 'bg-slate-800 ring-2 ring-inset ring-sky-400' : 'bg-slate-800/90'
        }`}
      >
        <div
          className={`px-2 py-1 border-b border-slate-700/60 shrink-0 ${
            isPortrait ? 'flex items-center justify-between gap-1.5' : 'flex flex-col gap-1'
          }`}
        >
          {dropHighlight ? (
            <span className="text-xs font-semibold text-sky-300 py-0.5">Drop to return to tray</span>
          ) : (
            <>
              <FilterPills
                filter={filter}
                onFilter={onFilter}
                allCount={allInTray.length}
                edgeCount={edgesInTray.length}
                fullWidth={!isPortrait}
              />
              <SortAndJumpControls
                sort={sort}
                onSort={onSort}
                showJump={showJump}
                onJumpKites={() => scrollTo(kitesRef)}
                onJumpDarts={() => scrollTo(dartsRef)}
              />
            </>
          )}
        </div>

        <div className={listClass} style={{ touchAction: isPortrait ? 'pan-x' : 'pan-y' }}>
          {shownCount > 0 ? (
            <>
              {kites.length > 0 && (
                <>
                  <SectionLabel
                    label="Kites"
                    count={kites.length}
                    isPortrait={isPortrait}
                    hasTopBorder={false}
                    markerRef={kitesRef}
                  />
                  {kites.map(p => (
                    <PieceThumb
                      key={p.id}
                      piece={p}
                      picture={picture}
                      pictureRect={pictureRect}
                      showOutlines={showOutlines}
                      isPortrait={isPortrait}
                      onStart={onStartFromTray}
                    />
                  ))}
                </>
              )}
              {darts.length > 0 && (
                <>
                  <SectionLabel
                    label="Darts"
                    count={darts.length}
                    isPortrait={isPortrait}
                    hasTopBorder={kites.length > 0}
                    markerRef={dartsRef}
                  />
                  {darts.map(p => (
                    <PieceThumb
                      key={p.id}
                      piece={p}
                      picture={picture}
                      pictureRect={pictureRect}
                      showOutlines={showOutlines}
                      isPortrait={isPortrait}
                      onStart={onStartFromTray}
                    />
                  ))}
                </>
              )}
            </>
          ) : (
            <div className="col-span-2 text-xs text-slate-400 text-center py-2 px-1">
              {allInTray.length === 0 ? (
                'All pieces on board'
              ) : (
                <button type="button" onClick={() => onFilter('all')} className="text-sky-300 hover:underline">
                  No edge pieces left — show all
                </button>
              )}
            </div>
          )}
        </div>
      </aside>
    );
  }
);
