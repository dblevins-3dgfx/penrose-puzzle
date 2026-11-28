// Canvas drawing for the board (spec 7). No rules are decided here: what
// to draw comes from rules.ts, settings.ts, and pictures/penrose.ts.
import {
  DEFAULT_BOARD,
  findConnectedEdges,
  getVertexColors,
  getVertices,
  isOutsidePlayfield,
  type BoardSize,
  type Point,
  type Tile
} from '../rules';
import { arcsForTile, type CircularArc } from '../pictures/penrose';
import { DEFAULT_SANDBOX_INDICATORS, sandboxTileDecorations, type SandboxTileIndicators } from '../settings';

// Tile fills: kites and darts get their own colors so the pattern reads.
const TILE_STYLE = {
  kite: { fill: 'rgba(245, 158, 11, 0.65)', stroke: '#92400e' },
  dart: { fill: 'rgba(99, 102, 241, 0.65)', stroke: '#3730a3' }
};

const ARC_CASING = 'rgba(15, 23, 42, 0.78)';
const PRIMARY_ARC_COLOR = '#fef08a'; // warm gold (meets across long edges)
const SECONDARY_ARC_COLOR = '#67e8f9'; // aqua cyan (meets across short edges)
const ARC_CASING_WIDTH = 7;
const ARC_STROKE_WIDTH = 3.6;

const GRID_SPACING = 40;

const tracePolygon = (ctx: CanvasRenderingContext2D, vertices: Point[]) => {
  ctx.beginPath();
  ctx.moveTo(vertices[0].x, vertices[0].y);
  vertices.forEach(v => ctx.lineTo(v.x, v.y));
  ctx.closePath();
};

const drawGrid = (ctx: CanvasRenderingContext2D, board: BoardSize) => {
  ctx.strokeStyle = '#e5e7eb';
  ctx.lineWidth = 0.5;
  for (let i = 0; i < board.width; i += GRID_SPACING) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i, board.height);
    ctx.stroke();
  }
  for (let i = 0; i < board.height; i += GRID_SPACING) {
    ctx.beginPath();
    ctx.moveTo(0, i);
    ctx.lineTo(board.width, i);
    ctx.stroke();
  }
};

// Small tick marks at each edge midpoint (visual texture only; hidden when
// Conway matching arcs are enabled)
const drawEdgeTicks = (ctx: CanvasRenderingContext2D, vertices: Point[]) => {
  ctx.strokeStyle = '#000';
  ctx.lineWidth = 1;
  vertices.forEach((v1, i) => {
    const v2 = vertices[(i + 1) % vertices.length];
    const midX = (v1.x + v2.x) / 2;
    const midY = (v1.y + v2.y) / 2;
    const dx = v2.y - v1.y;
    const dy = v1.x - v2.x;
    const len = Math.sqrt(dx * dx + dy * dy) || 1;
    ctx.beginPath();
    ctx.moveTo(midX - (dx / len) * 3, midY - (dy / len) * 3);
    ctx.lineTo(midX + (dx / len) * 3, midY + (dy / len) * 3);
    ctx.stroke();
  });
};

const strokeCircularArc = (ctx: CanvasRenderingContext2D, arc: CircularArc, color: string, width: number) => {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.arc(arc.center.x, arc.center.y, arc.radius, arc.startAngle, arc.endAngle, arc.anticlockwise);
  ctx.stroke();
};

// Conway's two-family circular matching arcs clipped cleanly inside the tile
// polygon. Casings are stroked first so tangent arcs never cut each other.
const drawMatchingArcs = (ctx: CanvasRenderingContext2D, tile: Tile, vertices: Point[]) => {
  const [primary, secondary] = arcsForTile(tile);
  ctx.save();
  tracePolygon(ctx, vertices);
  ctx.clip();
  strokeCircularArc(ctx, primary, ARC_CASING, ARC_CASING_WIDTH);
  strokeCircularArc(ctx, secondary, ARC_CASING, ARC_CASING_WIDTH);
  strokeCircularArc(ctx, primary, PRIMARY_ARC_COLOR, ARC_STROKE_WIDTH);
  strokeCircularArc(ctx, secondary, SECONDARY_ARC_COLOR, ARC_STROKE_WIDTH);
  ctx.restore();
};

// Vertex colors (the Penrose matching labels): filled dots with a
// contrasting ring so both black and white read on any tile fill.
const drawVertexDots = (ctx: CanvasRenderingContext2D, tile: Tile, vertices: Point[]) => {
  const colors = getVertexColors(tile);
  vertices.forEach((v, i) => {
    const isBlack = colors[i] === 'black';
    ctx.beginPath();
    ctx.arc(v.x, v.y, 5, 0, Math.PI * 2);
    ctx.fillStyle = isBlack ? '#000' : '#fff';
    ctx.fill();
    ctx.strokeStyle = isBlack ? '#fff' : '#000';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  });
};

export const drawTile = (
  ctx: CanvasRenderingContext2D,
  tile: Tile,
  indicators: SandboxTileIndicators = DEFAULT_SANDBOX_INDICATORS
) => {
  const vertices = getVertices(tile);
  const style = TILE_STYLE[tile.type];
  const decorations = sandboxTileDecorations(indicators);

  tracePolygon(ctx, vertices);
  ctx.fillStyle = style.fill;
  ctx.fill();

  if (decorations.matchingArcs) drawMatchingArcs(ctx, tile, vertices);

  tracePolygon(ctx, vertices);
  ctx.strokeStyle = style.stroke;
  ctx.lineWidth = 2;
  ctx.stroke();

  if (decorations.edgeTicks) drawEdgeTicks(ctx, vertices);
  if (decorations.vertexDots) drawVertexDots(ctx, tile, vertices);
};

// Edges shared by two placed tiles with agreeing colors, in green
const drawConnectedEdges = (ctx: CanvasRenderingContext2D, tiles: Tile[]) => {
  ctx.save();
  ctx.strokeStyle = '#22c55e';
  ctx.lineWidth = 4;
  ctx.lineCap = 'round';
  findConnectedEdges(tiles).forEach(seg => {
    ctx.beginPath();
    ctx.moveTo(seg.x1, seg.y1);
    ctx.lineTo(seg.x2, seg.y2);
    ctx.stroke();
  });
  ctx.restore();
};

// The loose tile being dragged or adjusted: casts a soft shadow (matching
// Jigsaw), drawn translucent and outlined solid green when legal or dashed
// red when illegal, with a thick red world border when any corner is off-board.
const drawPreview = (
  ctx: CanvasRenderingContext2D,
  tile: Tile,
  valid: boolean,
  board: BoardSize,
  indicators: SandboxTileIndicators
) => {
  const vertices = getVertices(tile);
  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.28)';
  ctx.shadowBlur = 6;
  ctx.fillStyle = 'rgba(255, 255, 255, 0.45)';
  tracePolygon(ctx, vertices);
  ctx.fill();
  ctx.restore();

  ctx.save();
  ctx.globalAlpha = 0.72;
  drawTile(ctx, tile, indicators);
  ctx.restore();

  ctx.save();
  tracePolygon(ctx, vertices);
  ctx.strokeStyle = valid ? '#16a34a' : '#dc2626';
  ctx.lineWidth = 3;
  ctx.setLineDash(valid ? [] : [6, 4]);
  ctx.stroke();
  ctx.restore();

  if (isOutsidePlayfield(vertices, board)) {
    ctx.save();
    ctx.strokeStyle = '#dc2626';
    ctx.lineWidth = 8;
    ctx.strokeRect(4, 4, board.width - 8, board.height - 8);
    ctx.restore();
  }
};

export interface Preview {
  tile: Tile;
  valid: boolean;
}

// Draws everything that stays unchanged while dragging or rotating a loose
// preview tile: the playfield sheet, grid, perimeter, placed tiles, and green
// connected-edge highlights.
export const drawSandboxStaticLayer = (
  ctx: CanvasRenderingContext2D,
  tiles: Tile[],
  board: BoardSize = DEFAULT_BOARD,
  indicators: SandboxTileIndicators = DEFAULT_SANDBOX_INDICATORS
) => {
  // White world playfield sheet with subtle perimeter frame (so zooming out
  // clearly shows the bounds of the generous Sandbox canvas)
  ctx.save();
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, board.width, board.height);
  drawGrid(ctx, board);
  ctx.strokeStyle = '#cbd5e1';
  ctx.lineWidth = 2;
  ctx.strokeRect(1, 1, board.width - 2, board.height - 2);
  ctx.restore();

  tiles.forEach(tile => drawTile(ctx, tile, indicators));
  drawConnectedEdges(ctx, tiles);
};

export const drawSandboxPreview = (
  ctx: CanvasRenderingContext2D,
  preview: Preview | null,
  board: BoardSize = DEFAULT_BOARD,
  indicators: SandboxTileIndicators = DEFAULT_SANDBOX_INDICATORS
) => {
  if (preview) drawPreview(ctx, preview.tile, preview.valid, board, indicators);
};

export const drawBoard = (
  ctx: CanvasRenderingContext2D,
  tiles: Tile[],
  preview: Preview | null,
  board: BoardSize = DEFAULT_BOARD,
  indicators: SandboxTileIndicators = DEFAULT_SANDBOX_INDICATORS
) => {
  drawSandboxStaticLayer(ctx, tiles, board, indicators);
  drawSandboxPreview(ctx, preview, board, indicators);
};

// Draws a single Kite or Dart centered inside a square `size x size` tray icon.
export const drawSandboxTileThumb = (
  ctx: CanvasRenderingContext2D,
  type: Tile['type'],
  size: number,
  indicators: SandboxTileIndicators = DEFAULT_SANDBOX_INDICATORS
) => {
  ctx.clearRect(0, 0, size, size);
  const scale = size / 108;
  ctx.save();
  ctx.translate(size / 2, size / 2);
  ctx.scale(scale, scale);
  drawTile(ctx, { type, x: 0, y: 0, rotation: 270 }, indicators);
  ctx.restore();
};
