// Canvas drawing for the jigsaw (spec 9). Where everything goes comes
// from jigsaw.ts; this only paints it.
import { DEFAULT_BOARD, getVertices, toTriangles, type BoardSize, type Point, type Tile } from '../rules';
import type { JigsawSettings } from '../settings';
import {
  TRAY_THUMB_ROTATION,
  accumulateColorKey,
  boundsOf,
  coverRect,
  drawLayers,
  pieceTile,
  pieceTransform,
  type Piece,
  type PieceColorKey
} from '../jigsaw';
import type { Picture } from '../pictures/types';

export type { Picture };

const tracePolygon = (ctx: CanvasRenderingContext2D, vertices: Point[]) => {
  ctx.moveTo(vertices[0].x, vertices[0].y);
  vertices.slice(1).forEach(v => ctx.lineTo(v.x, v.y));
  ctx.closePath();
};

// The picture drawn over the solved puzzle's box, clipped to `tiles`.
const drawPictureIn = (
  ctx: CanvasRenderingContext2D,
  picture: Picture,
  tiles: Tile[],
  rect: ReturnType<typeof coverRect>
) => {
  ctx.save();
  ctx.beginPath();
  tiles.forEach(t => tracePolygon(ctx, getVertices(t)));
  ctx.clip();
  ctx.drawImage(picture.image, rect.x, rect.y, rect.w, rect.h);
  ctx.restore();
};

// The outline of the solved puzzle: where the pieces go. With outlines
// on, each tile's edges are drawn; with them off, it is one gray shape.
const drawFrame = (ctx: CanvasRenderingContext2D, homes: Tile[], showOutlines: boolean) => {
  ctx.save();
  ctx.fillStyle = '#e2e8f0';
  ctx.beginPath();
  homes.forEach(t => tracePolygon(ctx, getVertices(t)));
  ctx.fill();
  if (showOutlines) {
    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 1;
    ctx.stroke();
  }
  ctx.restore();
};

const transformKey = (p: Piece): string => {
  const { angle, to, from } = pieceTransform(p);
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const tx = to.x - (from.x * cos - from.y * sin);
  const ty = to.y - (from.x * sin + from.y * cos);
  return `${Math.round((angle * 180) / Math.PI)}:${Math.round(tx * 2)}:${Math.round(ty * 2)}`;
};

const groupByTransform = (layer: Piece[]): Piece[][] => {
  if (layer.length <= 1) return [layer];
  const groups = new Map<string, Piece[]>();
  for (const p of layer) {
    const k = transformKey(p);
    const list = groups.get(k);
    if (list) list.push(p);
    else groups.set(k, [p]);
  }
  return [...groups.values()];
};

// One layer (see drawLayers): the pieces' part of the picture, moved and
// turned to where they are now, clipped together per shared rigid transform so
// true neighbors never show seams while misplaced pieces in Free Placement
// still carry their own artwork crop. Loose pieces cast a unified soft shadow.
const drawLayer = (
  ctx: CanvasRenderingContext2D,
  layer: Piece[],
  picture: Picture,
  rect: ReturnType<typeof coverRect>
) => {
  if (!layer[0].locked) {
    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.35)';
    ctx.shadowBlur = 4;
    ctx.fillStyle = '#fff';
    ctx.beginPath();
    layer.forEach(p => tracePolygon(ctx, getVertices(pieceTile(p))));
    ctx.fill();
    ctx.restore();
  }

  for (const sub of groupByTransform(layer)) {
    const { angle, to, from } = pieceTransform(sub[0]);
    ctx.save();
    ctx.translate(to.x, to.y);
    ctx.rotate(angle);
    ctx.translate(-from.x, -from.y);
    ctx.beginPath();
    sub.forEach(p => tracePolygon(ctx, getVertices(p.home)));
    ctx.clip();
    ctx.drawImage(picture.image, rect.x, rect.y, rect.w, rect.h);
    ctx.restore();
  }
};

// A piece's outline: dark (faint once locked) when outlines are on; the
// selected group's is always a thick blue.
const drawOutline = (ctx: CanvasRenderingContext2D, piece: Piece, selected: boolean, showOutlines: boolean) => {
  if (!selected && !showOutlines) return;
  ctx.save();
  ctx.beginPath();
  tracePolygon(ctx, getVertices(pieceTile(piece)));
  if (selected) {
    ctx.strokeStyle = '#2563eb';
    ctx.lineWidth = 3;
  } else if (piece.locked) {
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.25)';
    ctx.lineWidth = 0.75;
  } else {
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 1.25;
  }
  ctx.stroke();
  ctx.restore();
};

// The puzzle's outer border along a piece's border edges, so edge pieces
// stand out: a thick dark line with a gold stripe, which shows on light
// and dark parts of the picture alike. Drawn whatever the outline setting.
const BORDER_STYLES = [
  { color: '#0f172a', width: 5 },
  { color: '#fbbf24', width: 2 }
];

const drawBorder = (ctx: CanvasRenderingContext2D, piece: Piece) => {
  if (piece.border.length === 0) return;
  const v = getVertices(pieceTile(piece));
  ctx.save();
  ctx.lineCap = 'round';
  ctx.beginPath();
  piece.border.forEach(k => {
    ctx.moveTo(v[k].x, v[k].y);
    ctx.lineTo(v[(k + 1) % 4].x, v[(k + 1) % 4].y);
  });
  for (const { color, width } of BORDER_STYLES) {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.stroke();
  }
  ctx.restore();
};

// The same border around the gray outline of the solved puzzle.
const drawFrameBorder = (ctx: CanvasRenderingContext2D, pieces: Piece[]) => {
  ctx.save();
  ctx.lineCap = 'round';
  ctx.strokeStyle = '#64748b';
  ctx.lineWidth = 3;
  ctx.beginPath();
  pieces.forEach(p => {
    const v = getVertices(p.home);
    p.border.forEach(k => {
      ctx.moveTo(v[k].x, v[k].y);
      ctx.lineTo(v[(k + 1) % 4].x, v[(k + 1) % 4].y);
    });
  });
  ctx.stroke();
  ctx.restore();
};

export interface JigsawView {
  pieces: Piece[];
  picture: Picture;
  settings: JigsawSettings;
  selectedId: number | null;
  board?: BoardSize;
}

export const samePieceRefs = (a: readonly Piece[], b: readonly Piece[]): boolean =>
  a.length === b.length && a.every((p, i) => p === b[i]);

const resolvePictureRect = (
  pieces: readonly Piece[],
  picture: Picture,
  pictureRect?: ReturnType<typeof coverRect>
): ReturnType<typeof coverRect> =>
  pictureRect ?? coverRect(picture.width, picture.height, boundsOf(pieces.map(p => p.home)));

// Draws everything that stays unchanged while dragging loose pieces: the
// solved-puzzle outline frame, optional faint Show picture, outer frame border,
// and all locked pieces with their outlines and gold outer borders.
export const drawJigsawStaticLayer = (
  ctx: CanvasRenderingContext2D,
  { pieces, picture, settings, board = DEFAULT_BOARD }: Omit<JigsawView, 'selectedId'>,
  pictureRect?: ReturnType<typeof coverRect>
) => {
  ctx.clearRect(0, 0, board.width, board.height);
  if (pieces.length === 0) return;
  const homes = pieces.map(p => p.home);
  const rect = resolvePictureRect(pieces, picture, pictureRect);

  drawFrame(ctx, homes, settings.showOutlines);
  if (settings.showPicture) {
    ctx.save();
    ctx.globalAlpha = 0.3;
    drawPictureIn(ctx, picture, homes, rect);
    ctx.restore();
  }
  drawFrameBorder(ctx, pieces);

  const locked = pieces.filter(p => p.locked);
  if (locked.length > 0) {
    drawLayer(ctx, locked, picture, rect);
    locked.forEach(p => drawOutline(ctx, p, false, settings.showOutlines));
    locked.forEach(p => drawBorder(ctx, p));
  }
};

// Draws only the loose on-board groups (and their selection outlines / gold
// borders) on top of the static layer, plus a selection ring on a tapped
// placed piece in Free Placement mode.
export const drawJigsawLooseLayers = (
  ctx: CanvasRenderingContext2D,
  { pieces, picture, settings, selectedId }: JigsawView,
  pictureRect?: ReturnType<typeof coverRect>
) => {
  if (pieces.length === 0) return;
  const rect = resolvePictureRect(pieces, picture, pictureRect);
  const selected = pieces.find(p => p.id === selectedId);
  if (selected?.locked) {
    drawOutline(ctx, selected, true, settings.showOutlines);
  }
  // The selected loose piece's whole group is outlined in blue
  const selectedGroup = selected && !selected.locked ? selected.group : undefined;
  for (const layer of drawLayers(pieces)) {
    if (layer[0].locked) continue;
    drawLayer(ctx, layer, picture, rect);
    layer.forEach(p => drawOutline(ctx, p, p.group === selectedGroup, settings.showOutlines));
    layer.forEach(p => drawBorder(ctx, p));
  }
};

export const drawJigsaw = (ctx: CanvasRenderingContext2D, view: JigsawView) => {
  if (view.pieces.length === 0) {
    const board = view.board ?? DEFAULT_BOARD;
    ctx.clearRect(0, 0, board.width, board.height);
    return;
  }
  const rect = resolvePictureRect(view.pieces, view.picture);
  drawJigsawStaticLayer(ctx, view, rect);
  drawJigsawLooseLayers(ctx, view, rect);
};

const uprightMidY = (type: Tile['type']): number => {
  const ys = getVertices({ type, x: 0, y: 0, rotation: TRAY_THUMB_ROTATION }).map(v => v.y);
  return (Math.min(...ys) + Math.max(...ys)) / 2;
};

const UPRIGHT_MID_Y: Record<Tile['type'], number> = {
  kite: uprightMidY('kite'),
  dart: uprightMidY('dart')
};

// Draws a single tray piece thumbnail pointing straight upward (`90°`), centered
// inside a square `size x size` canvas, showing its picture crop and any gold
// outer border edges.
export const drawPieceThumb = (
  ctx: CanvasRenderingContext2D,
  piece: Piece,
  picture: Picture,
  pictureRect: ReturnType<typeof coverRect>,
  size: number,
  showOutlines: boolean
) => {
  ctx.clearRect(0, 0, size, size);
  const scale = size / 92;
  const upright: Piece = {
    ...piece,
    x: 0,
    y: -UPRIGHT_MID_Y[piece.home.type],
    rotation: TRAY_THUMB_ROTATION,
    locked: false
  };
  const { angle, to, from } = pieceTransform(upright);

  ctx.save();
  ctx.translate(size / 2, size / 2);
  ctx.scale(scale, scale);

  ctx.save();
  ctx.translate(to.x, to.y);
  ctx.rotate(angle);
  ctx.translate(-from.x, -from.y);
  ctx.beginPath();
  tracePolygon(ctx, getVertices(piece.home));
  ctx.clip();
  ctx.drawImage(picture.image, pictureRect.x, pictureRect.y, pictureRect.w, pictureRect.h);
  ctx.restore();

  if (showOutlines) {
    ctx.beginPath();
    tracePolygon(ctx, getVertices(pieceTile(upright)));
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }
  drawBorder(ctx, upright);
  ctx.restore();
};

const SAMPLE_DIM = 180;
const BARY_STEPS = 4;

// Samples dominant artwork hue & luminance for every piece in `homes` by
// rasterizing `picture.image` once onto a compact offscreen canvas and reading
// a uniform barycentric grid inside each tile's two triangles.
export const samplePieceColorKeys = (
  pieceIds: readonly number[],
  homes: readonly Tile[],
  picture: Picture
): Map<number, PieceColorKey> => {
  const result = new Map<number, PieceColorKey>();
  if (homes.length === 0 || typeof document === 'undefined') return result;
  const box = boundsOf(homes);
  if (box.w <= 0 || box.h <= 0) return result;
  const rect = coverRect(picture.width, picture.height, box);

  const canvas = document.createElement('canvas');
  canvas.width = SAMPLE_DIM;
  canvas.height = SAMPLE_DIM;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return result;
  ctx.drawImage(picture.image, 0, 0, SAMPLE_DIM, SAMPLE_DIM);
  const data = ctx.getImageData(0, 0, SAMPLE_DIM, SAMPLE_DIM).data;

  const sampleAt = (wx: number, wy: number) => {
    const u = Math.max(0, Math.min(1, (wx - rect.x) / rect.w));
    const v = Math.max(0, Math.min(1, (wy - rect.y) / rect.h));
    const px = Math.min(SAMPLE_DIM - 1, Math.floor(u * SAMPLE_DIM));
    const py = Math.min(SAMPLE_DIM - 1, Math.floor(v * SAMPLE_DIM));
    const idx = (py * SAMPLE_DIM + px) * 4;
    return { r: data[idx], g: data[idx + 1], b: data[idx + 2] };
  };

  for (let i = 0; i < homes.length; i++) {
    const samples: { r: number; g: number; b: number }[] = [];
    for (const [a, b, c] of toTriangles(getVertices(homes[i]))) {
      for (let r = 0; r < BARY_STEPS; r++) {
        for (let s = 0; s < BARY_STEPS - r; s++) {
          const u = (r + 1 / 3) / BARY_STEPS;
          const v = (s + 1 / 3) / BARY_STEPS;
          const w = 1 - u - v;
          samples.push(sampleAt(a.x * u + b.x * v + c.x * w, a.y * u + b.y * v + c.y * w));
        }
      }
    }
    result.set(pieceIds[i], accumulateColorKey(samples));
  }
  return result;
};
