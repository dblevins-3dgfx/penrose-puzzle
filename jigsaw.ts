// The jigsaw puzzle (spec section 9) as plain functions, with no React, so
// it can be unit-tested (jigsaw.test.ts). ui/Jigsaw.tsx only calls them.
//
// A puzzle is a patch of a real Penrose kite and dart tiling with a picture
// laid over it. Each tile is a piece; the pieces start scattered around the
// board at random angles, and each one locks into place when it is dropped
// near its home at its home angle.

import {
  DEFAULT_BOARD,
  EDGE_LENGTHS,
  ROTATION_STEP,
  TILE_SIZE,
  rotateBy,
  getVertices,
  pointInTile,
  sameEdge,
  samePoint,
  edgesOf,
  tilesOverlap,
  type BoardSize,
  type Point,
  type Tile
} from './rules';
import { TAP_MAX_MOVE } from './gestures';
import { generatePatch } from './penroseTiling';
import { boundsOf, coverRect, seededRandom } from './pictures/types';
import { PIECE_COUNTS, type PuzzleSize, type SoundCue } from './settings';

export { boundsOf, coverRect, seededRandom };

// ---------------------------------------------------------------------
// Choosing the puzzle
// ---------------------------------------------------------------------

// Where the solved puzzle sits: centered here, on the left of the board,
// leaving the right side and the margins for the loose pieces.
export const FRAME_CENTER: Point = { x: 270, y: 300 };

// Do two tiles share a full edge?
export const shareEdge = (s: Tile, t: Tile): boolean => {
  const te = edgesOf(t);
  return edgesOf(s).some(e => te.some(f => sameEdge(e, f)));
};

// `count` tiles of the patch forming one edge-connected group around
// `center`: starting from the tile nearest it, repeatedly add the
// neighboring tile nearest it.
export const choosePieces = (patch: readonly Tile[], center: Point, count: number): Tile[] => {
  const dist = (t: Tile) => Math.hypot(t.x - center.x, t.y - center.y);
  // Only tiles near the center can be chosen; keeps this fast
  const reach = TILE_SIZE * (2 + Math.sqrt(count));
  const pool = patch.filter(t => dist(t) <= reach).sort((s, t) => dist(s) - dist(t));
  if (pool.length === 0) return [];

  const chosen = [pool[0]];
  const rest = pool.slice(1);
  while (chosen.length < count) {
    const next = rest.findIndex(t => chosen.some(c => shareEdge(c, t)));
    if (next < 0) break;
    chosen.push(rest[next]);
    rest.splice(next, 1);
  }
  return chosen;
};

// Turns a tile about the origin by `steps` 36° steps, then moves it.
const turnAndMove = (t: Tile, steps: number, dx: number, dy: number): Tile => {
  const a = (steps * ROTATION_STEP * Math.PI) / 180;
  return {
    type: t.type,
    x: t.x * Math.cos(a) - t.y * Math.sin(a) + dx,
    y: t.x * Math.sin(a) + t.y * Math.cos(a) + dy,
    rotation: (t.rotation + steps * ROTATION_STEP) % 360
  };
};

// Responsive viewport layout for the jigsaw: since unplaced pieces live in a
// separate scrollable tray, the solved puzzle can expand to fill almost the
// entire board canvas, centered in both landscape and portrait orientations.
export interface ViewportLayout {
  board: BoardSize;
  // CSS pixels per world unit
  scale: number;
  frameCenter: Point;
}

const FRAME_PAD = 20;
const MIN_SCALE = 0.25;
const MAX_SCALE = 3.0;

export const computeViewportLayout = (
  box: { w: number; h: number },
  _count: number,
  viewport: BoardSize
): ViewportLayout => {
  const vw = Math.max(1, viewport.width);
  const vh = Math.max(1, viewport.height);
  const fitScale = Math.min((vw * 0.88) / (box.w + FRAME_PAD * 2), (vh * 0.88) / (box.h + FRAME_PAD * 2));
  const scale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, fitScale));
  const board: BoardSize = { width: vw / scale, height: vh / scale };
  const frameCenter: Point = { x: board.width / 2, y: board.height / 2 };
  return { board, scale, frameCenter };
};

const rotOrigin = (p: Point, deg: number): Point => {
  const a = (deg * Math.PI) / 180;
  return { x: p.x * Math.cos(a) - p.y * Math.sin(a), y: p.x * Math.sin(a) + p.y * Math.cos(a) };
};

const sameCentroid = (a: Point, b: Point): boolean => Math.hypot(a.x - b.x, a.y - b.y) < 1.5;

// Groups tiles in a D5-symmetric patch around (0, 0) into complete 5-tile
// (on-axis) and 10-tile (off-axis mirror pair) dihedral symmetry orbits.
const groupD5Orbits = (tiles: readonly Tile[]): Tile[][] => {
  const used = Array.from({ length: tiles.length }, () => false);
  const orbits: Tile[][] = [];
  for (let i = 0; i < tiles.length; i++) {
    if (used[i]) continue;
    const t = tiles[i];
    const targets: Point[] = [];
    for (let k = 0; k < 5; k++) {
      const r = rotOrigin(t, k * 72);
      targets.push(r, { x: r.x, y: -r.y });
    }
    const members: Tile[] = [];
    for (let j = i; j < tiles.length; j++) {
      if (!used[j] && tiles[j].type === t.type && targets.some(pt => sameCentroid(tiles[j], pt))) {
        used[j] = true;
        members.push(tiles[j]);
      }
    }
    if (members.length === 5 || members.length === 10) orbits.push(members);
  }
  return orbits;
};

// Groups tiles in a patch symmetric across y = 0 into complete bilateral
// mirror orbits (size 1 on the axis, size 2 mirror pairs).
const groupD1Orbits = (tiles: readonly Tile[]): Tile[][] => {
  const used = Array.from({ length: tiles.length }, () => false);
  const orbits: Tile[][] = [];
  for (let i = 0; i < tiles.length; i++) {
    if (used[i]) continue;
    used[i] = true;
    const t = tiles[i];
    const mirror = { x: t.x, y: -t.y };
    if (sameCentroid(t, mirror)) {
      orbits.push([t]);
      continue;
    }
    const j = tiles.findIndex((u, idx) => !used[idx] && u.type === t.type && sameCentroid(u, mirror));
    if (j >= 0) {
      used[j] = true;
      orbits.push([t, tiles[j]]);
    }
  }
  return orbits;
};

const orbitAdjacency = (orbits: readonly Tile[][]): number[][] => {
  const repEdges = orbits.map(o => edgesOf(o[0]));
  const allEdges = orbits.map(o => o.flatMap(edgesOf));
  return orbits.map((_, i) => {
    const list: number[] = [];
    for (let j = 0; j < orbits.length; j++) {
      if (i !== j && repEdges[i].some(e => allEdges[j].some(f => sameEdge(e, f)))) list.push(j);
    }
    return list;
  });
};

// Bounded randomized search selecting edge-connected complete symmetry orbits
// totaling exactly `count` tiles (keeps compact mandala/mirror outlines while
// varying frontier choices per seed).
const pickExactOrbits = (orbits: readonly Tile[][], startIdx: number, count: number, random: () => number): Tile[] => {
  if (startIdx < 0 || startIdx >= orbits.length) return [];
  const adj = orbitAdjacency(orbits);
  const chosen = new Set<number>([startIdx]);
  let total = orbits[startIdx].length;
  let attempts = 0;

  const dfs = (): boolean => {
    if (total === count) return true;
    if (++attempts > 300) return false;
    const rem = count - total;
    const frontier = new Set<number>();
    for (const u of chosen) {
      for (const v of adj[u]) {
        if (!chosen.has(v) && orbits[v].length <= rem) frontier.add(v);
      }
    }
    const sorted = [...frontier].sort((a, b) => a - b);
    const head = sorted.slice(0, 4);
    for (let i = head.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [head[i], head[j]] = [head[j], head[i]];
    }
    for (const next of [...head, ...sorted.slice(4)]) {
      chosen.add(next);
      total += orbits[next].length;
      if (dfs()) return true;
      chosen.delete(next);
      total -= orbits[next].length;
    }
    return false;
  };

  dfs();
  return [...chosen].flatMap(i => orbits[i]);
};

// Chooses `count` tiles forming a symmetric connected patch: exact 5-fold
// dihedral (D5) mandala when `count` is a multiple of 5, or exact bilateral
// mirror (D1) layout otherwise, falling back to `choosePieces` if needed.
export const chooseSymmetricPieces = (patch: readonly Tile[], count: number, random: () => number): Tile[] => {
  const reach = TILE_SIZE * (3 + Math.sqrt(count));
  if (count % 5 === 0) {
    const orbits = groupD5Orbits(patch.filter(t => Math.hypot(t.x, t.y) <= reach)).sort(
      (a, b) => Math.hypot(a[0].x, a[0].y) - Math.hypot(b[0].x, b[0].y)
    );
    const exact = pickExactOrbits(orbits, 0, count, random);
    if (exact.length === count) return exact;
  } else {
    const cx = (random() - 0.5) * TILE_SIZE * 6;
    const dist = (t: Tile) => Math.hypot(t.x - cx, t.y);
    const orbits = groupD1Orbits(patch.filter(t => dist(t) <= reach)).sort((a, b) => dist(a[0]) - dist(b[0]));
    const startIdx = orbits.findIndex(o => o.length === 1 || shareEdge(o[0], o[1]));
    const exact = pickExactOrbits(orbits, startIdx, count, random);
    if (exact.length === count) return exact;
  }
  return choosePieces(patch, { x: 0, y: 0 }, count);
};

// The solved puzzle: `count` pieces from the tiling, at a random one of its
// ten orientations, centered on `frameCenter`. When `symmetric` is true, picks
// an exact D5 mandala (multiples of 5) or D1 mirror layout from a sun or star.
export const solvedTiling = (
  count: number,
  random: () => number,
  frameCenter: Point = FRAME_CENTER,
  symmetric = true
): Tile[] => {
  let chosen: Tile[];
  if (symmetric) {
    const patch = generatePatch(6, random() < 0.5 ? 'sun' : 'star');
    chosen = chooseSymmetricPieces(patch, count, random);
  } else {
    const patch = generatePatch(6);
    // A random spot away from the sun at the patch center, so puzzles differ
    const r = TILE_SIZE * 6 * Math.sqrt(random());
    const a = random() * 2 * Math.PI;
    chosen = choosePieces(patch, { x: r * Math.cos(a), y: r * Math.sin(a) }, count);
  }

  const steps = Math.floor(random() * 10);
  const turned = chosen.map(t => turnAndMove(t, steps, 0, 0));
  const box = boundsOf(turned);
  const dx = frameCenter.x - (box.x + box.w / 2);
  const dy = frameCenter.y - (box.y + box.h / 2);
  return turned.map(t => turnAndMove(t, 0, dx, dy));
};

// ---------------------------------------------------------------------
// Pieces
// ---------------------------------------------------------------------

export interface Piece {
  id: number;
  // Where the piece belongs in the solved puzzle
  home: Tile;
  // Where it is now: its centroid and rotation
  x: number;
  y: number;
  rotation: number;
  locked: boolean;
  // True while the piece sits in the scrollable piece tray instead of on the board.
  inTray: boolean;
  // Pieces snapped together share a group and move as one. A piece on its
  // own is a group of one, numbered with its id.
  group: number;
  // Which of the piece's edges (by index: edge i runs from corner i to
  // corner i + 1) lie on the outer border of the solved puzzle. Empty for
  // an interior piece.
  border: number[];
}

// The piece as a tile where it is now.
export const pieceTile = (p: Piece): Tile => ({ type: p.home.type, x: p.x, y: p.y, rotation: p.rotation });

// For each tile, the indices of its edges that no other tile shares: the
// outer border of the solved puzzle (and of any hole in it).
export const borderEdges = (homes: readonly Tile[]): number[][] => {
  const edges = homes.map(edgesOf);
  return edges.map((own, i) =>
    own.flatMap((e, k) => (edges.some((other, j) => j !== i && other.some(f => sameEdge(e, f))) ? [] : [k]))
  );
};

export const isEdgePiece = (p: Piece): boolean => p.border.length > 0;

// Spacing of the spots where loose pieces start, and how far a spot's
// center stays from the board edge and the solved puzzle's box. A piece
// reaches at most about 40 units from its centroid.
export const SCATTER_SPACING = 72;
const SCATTER_MARGIN = 42;

// Spots on the board for loose pieces: a grid over the whole board, minus
// the area around the solved puzzle. Falls back to the full grid (or board
// center) if the board is too tight to leave clear spots outside the frame.
export const scatterSpots = (
  frame: { x: number; y: number; w: number; h: number },
  board: BoardSize = DEFAULT_BOARD
): Point[] => {
  const spots: Point[] = [];
  const allSpots: Point[] = [];
  for (let y = SCATTER_MARGIN; y <= board.height - SCATTER_MARGIN; y += SCATTER_SPACING) {
    for (let x = SCATTER_MARGIN; x <= board.width - SCATTER_MARGIN; x += SCATTER_SPACING) {
      allSpots.push({ x, y });
      const nearFrame =
        x > frame.x - SCATTER_MARGIN &&
        x < frame.x + frame.w + SCATTER_MARGIN &&
        y > frame.y - SCATTER_MARGIN &&
        y < frame.y + frame.h + SCATTER_MARGIN;
      if (!nearFrame) spots.push({ x, y });
    }
  }
  if (spots.length > 0) return spots;
  return allSpots.length > 0 ? allSpots : [{ x: board.width / 2, y: board.height / 2 }];
};

// Breaks the solved puzzle up: every piece goes to a random free spot
// (spots are reused, slightly offset, if there are more pieces than spots)
// at a random angle, in random order.
export const scatterPieces = (
  homes: readonly Tile[],
  random: () => number,
  board: BoardSize = DEFAULT_BOARD
): Piece[] => {
  const borders = borderEdges(homes);
  const spots = scatterSpots(boundsOf(homes), board);
  for (let i = spots.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [spots[i], spots[j]] = [spots[j], spots[i]];
  }
  const pieces = homes.map((home, id) => {
    const spot = spots[id % spots.length];
    const nudge = id >= spots.length ? SCATTER_SPACING / 4 : 0;
    return {
      id,
      home,
      x: Math.min(board.width - SCATTER_MARGIN / 2, spot.x + nudge),
      y: Math.min(board.height - SCATTER_MARGIN / 2, spot.y + nudge),
      rotation: Math.floor(random() * 10) * ROTATION_STEP,
      locked: false,
      inTray: false,
      group: id,
      border: borders[id]
    };
  });
  // Shuffle the stacking order too
  for (let i = pieces.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [pieces[i], pieces[j]] = [pieces[j], pieces[i]];
  }
  return pieces;
};

// The seed named by a page address's query string (`?seed=123`), so a
// puzzle can be shared or replayed; null if there is none or it isn't a
// whole number from 0 to 2^31 - 1.
export const seedFromQuery = (search: string): number | null => {
  const raw = new URLSearchParams(search).get('seed');
  if (raw === null || !/^\d+$/.test(raw)) return null;
  const n = Number(raw);
  return n < 2 ** 31 ? n : null;
};

// A new puzzle of the given size on the default 800 x 600 board (pieces loose on board).
export const newPuzzle = (size: PuzzleSize, seed: number, symmetric = true): Piece[] => {
  const random = seededRandom(seed);
  return scatterPieces(solvedTiling(PIECE_COUNTS[size], random, FRAME_CENTER, symmetric), random);
};

// A new puzzle sized and centered for the given CSS pixel viewport, with all
// pieces starting in the scrollable piece tray in shuffled order.
export const newPuzzleForViewport = (
  size: PuzzleSize,
  seed: number,
  viewport: BoardSize,
  symmetric = true
): { pieces: Piece[]; layout: ViewportLayout } => {
  const random = seededRandom(seed);
  const rawHomes = solvedTiling(PIECE_COUNTS[size], random, FRAME_CENTER, symmetric);
  const box = boundsOf(rawHomes);
  const layout = computeViewportLayout(box, rawHomes.length, viewport);
  const dx = layout.frameCenter.x - (box.x + box.w / 2);
  const dy = layout.frameCenter.y - (box.y + box.h / 2);
  const homes = rawHomes.map(t => ({ ...t, x: t.x + dx, y: t.y + dy }));
  const borders = borderEdges(homes);
  const pieces: Piece[] = homes.map((home, id) => ({
    id,
    home,
    x: layout.frameCenter.x,
    y: layout.frameCenter.y,
    rotation: TRAY_SPAWN_ROTATION,
    locked: false,
    inTray: true,
    group: id,
    border: borders[id]
  }));
  for (let i = pieces.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [pieces[i], pieces[j]] = [pieces[j], pieces[i]];
  }
  return { pieces, layout };
};

// ---------------------------------------------------------------------
// Moving pieces
// ---------------------------------------------------------------------

// Index of the loose on-board piece under p that is drawn on top (pieces later
// in the list are drawn over earlier ones), or -1. Locked and tray pieces can't
// be picked up on the board.
export const pieceAt = (pieces: readonly Piece[], p: Point): number => {
  for (let i = pieces.length - 1; i >= 0; i--) {
    if (!pieces[i].locked && !pieces[i].inTray && pointInTile(p, pieceTile(pieces[i]))) return i;
  }
  return -1;
};

// How close (in canvas units, centroid to centroid) a piece at the right
// angle must be dropped to lock into its home, or to join a neighbor.
export const LOCK_RADIUS = 20;

// How far a piece is turned from its home angle, in degrees [0, 360).
export const turnOf = (p: Piece): number => (((p.rotation - p.home.rotation) % 360) + 360) % 360;

// q turned by `degrees` (clockwise on screen) about `pivot`.
const turnAbout = (q: Point, pivot: Point, degrees: number): Point => {
  const a = (degrees * Math.PI) / 180;
  const dx = q.x - pivot.x,
    dy = q.y - pivot.y;
  return { x: pivot.x + dx * Math.cos(a) - dy * Math.sin(a), y: pivot.y + dx * Math.sin(a) + dy * Math.cos(a) };
};

// A dropped piece: locked into its exact home if it is at its home angle
// and within LOCK_RADIUS of it, otherwise unchanged.
export const dropPiece = (piece: Piece): Piece => {
  const near = Math.hypot(piece.x - piece.home.x, piece.y - piece.home.y) <= LOCK_RADIUS;
  if (turnOf(piece) !== 0 || !near) return piece;
  return { ...piece, x: piece.home.x, y: piece.home.y, rotation: piece.home.rotation, locked: true };
};

// Where piece m goes to sit against piece n as it does in the solved
// puzzle: m's home seen from n's home, turned as n is turned.
export const placeBeside = (n: Piece, m: Piece): Point =>
  turnAbout({ x: n.x + m.home.x - n.home.x, y: n.y + m.home.y - n.home.y }, n, turnOf(n));

// Do the two pieces border each other in the solved puzzle?
export const neighbors = (m: Piece, n: Piece): boolean => shareEdge(m.home, n.home);

// Moves the group of piece i to the end of the list (keeping its pieces'
// order), so it is drawn on top.
export const bringToFront = (pieces: readonly Piece[], i: number): Piece[] => {
  const group = pieces[i].group;
  return [...pieces.filter(p => p.group !== group), ...pieces.filter(p => p.group === group)];
};

const groupOf = (pieces: readonly Piece[], id: number) => {
  const piece = pieces.find(p => p.id === id);
  return piece ? piece.group : -1;
};

// The group of piece `id` dragged by (dx, dy). The move is cut short so
// every piece's center stays on the board. Locked and tray pieces don't move.
export const moveGroup = (
  pieces: readonly Piece[],
  id: number,
  dx: number,
  dy: number,
  board: BoardSize = DEFAULT_BOARD
): Piece[] => {
  const group = groupOf(pieces, id);
  const members = pieces.filter(p => p.group === group && !p.locked && !p.inTray);
  if (members.length === 0) return [...pieces];
  const cdx = Math.min(Math.max(dx, ...members.map(p => -p.x)), ...members.map(p => board.width - p.x));
  const cdy = Math.min(Math.max(dy, ...members.map(p => -p.y)), ...members.map(p => board.height - p.y));
  return pieces.map(p => (p.group === group && !p.locked && !p.inTray ? { ...p, x: p.x + cdx, y: p.y + cdy } : p));
};

// Clamps each loose on-board group so every member's center stays inside
// `board` (with a grab margin), moving snapped groups rigidly. Locked and tray
// pieces are untouched.
export const clampLoosePieces = (pieces: readonly Piece[], board: BoardSize): Piece[] => {
  const mx = Math.min(24, board.width / 4);
  const my = Math.min(24, board.height / 4);
  const shifts = new Map<number, Point>();
  const looseGroups = new Set(pieces.filter(p => !p.locked && !p.inTray).map(p => p.group));

  const clampAxis = (min: number, max: number, lo: number, hi: number): number => {
    if (max - min > hi - lo) return (lo + hi) / 2 - (min + max) / 2;
    if (min < lo) return lo - min;
    if (max > hi) return hi - max;
    return 0;
  };

  for (const g of looseGroups) {
    const members = pieces.filter(p => !p.locked && !p.inTray && p.group === g);
    const xs = members.map(p => p.x),
      ys = members.map(p => p.y);
    const dx = clampAxis(Math.min(...xs), Math.max(...xs), mx, board.width - mx);
    const dy = clampAxis(Math.min(...ys), Math.max(...ys), my, board.height - my);
    if (dx !== 0 || dy !== 0) shifts.set(g, { x: dx, y: dy });
  }
  if (shifts.size === 0) return [...pieces];
  return pieces.map(p => {
    if (p.locked || p.inTray) return p;
    const s = shifts.get(p.group);
    return s ? { ...p, x: p.x + s.x, y: p.y + s.y } : p;
  });
};

// Reflows an in-progress puzzle when the viewport resizes: re-fits the frame,
// shifts homes and on-board pieces together, and clamps loose pieces inside
// the new board.
export const repositionForViewport = (
  pieces: readonly Piece[],
  viewport: BoardSize
): { pieces: Piece[]; layout: ViewportLayout } => {
  if (pieces.length === 0) {
    return {
      pieces: [],
      layout: { board: viewport, scale: 1, frameCenter: { x: viewport.width / 2, y: viewport.height / 2 } }
    };
  }
  const box = boundsOf(pieces.map(p => p.home));
  const layout = computeViewportLayout(box, pieces.length, viewport);
  const dx = layout.frameCenter.x - (box.x + box.w / 2);
  const dy = layout.frameCenter.y - (box.y + box.h / 2);
  const shifted = pieces.map(p => ({
    ...p,
    home: { ...p.home, x: p.home.x + dx, y: p.home.y + dy },
    x: p.inTray ? p.x : p.x + dx,
    y: p.inTray ? p.y : p.y + dy
  }));
  return { pieces: clampLoosePieces(shifted, layout.board), layout };
};

// ---------------------------------------------------------------------
// Piece tray
// ---------------------------------------------------------------------

// Every tray thumbnail renders with its 72° apex pointing straight upward (90°).
// On the board, pieces must sit at a multiple of 36°, so lifting a piece from
// the tray spawns it at 72° (18° from upright) to avoid a jarring flip while
// keeping every home angle reachable in 36° steps.
export const TRAY_THUMB_ROTATION = 90;
export const TRAY_SPAWN_ROTATION = 72;

export type TrayFilter = 'all' | 'edges';

export interface TraySections {
  kites: Piece[];
  darts: Piece[];
}

export const trayPieces = (pieces: readonly Piece[], filter: TrayFilter = 'all'): Piece[] =>
  pieces.filter(p => p.inTray && !p.locked && (filter === 'all' || isEdgePiece(p)));

// Compares two pieces by their outer-border signature so tray sections order
// strictly by total border length (long = L, short = L / phi):
//   2L+1S > 1L+2S > 2L > 1L+1S > 2S > 1L > 1S > interior
// Ties with the same length mix (for example left-long vs right-long) are
// grouped by edge bitmask so matching border silhouettes sit together while
// preserving shuffled order within each silhouette.
export const compareBorderSignature = (a: Piece, b: Piece): number => {
  const countDiff = b.border.length - a.border.length;
  if (countDiff !== 0) return countDiff;
  const longCount = (p: Piece) => p.border.filter(k => EDGE_LENGTHS[k] === 'long').length;
  const longDiff = longCount(b) - longCount(a);
  if (longDiff !== 0) return longDiff;
  const mask = (p: Piece) => p.border.reduce((m, k) => m | (1 << k), 0);
  return mask(a) - mask(b);
};

// Partitions visible tray pieces into Kites and Darts sections, ordered by
// border signature (count, long edges before short, then matching silhouette).
export const organizeTrayPieces = (pieces: readonly Piece[], filter: TrayFilter): TraySections => {
  const visible = trayPieces(pieces, filter);
  return {
    kites: visible.filter(p => p.home.type === 'kite').sort(compareBorderSignature),
    darts: visible.filter(p => p.home.type === 'dart').sort(compareBorderSignature)
  };
};

// Automatically switches the tray filter from 'edges' back to 'all' once no
// edge pieces remain in the tray.
export const resolveTrayFilter = (pieces: readonly Piece[], filter: TrayFilter): TrayFilter =>
  filter === 'edges' && trayPieces(pieces, 'edges').length === 0 ? 'all' : filter;

// Moves a piece out of the tray onto the board at `at` (clamped inside `board`),
// placing it at the top of the board stacking order.
export const takeFromTray = (
  pieces: readonly Piece[],
  id: number,
  at: Point,
  board: BoardSize = DEFAULT_BOARD
): Piece[] => {
  const i = pieces.findIndex(p => p.id === id);
  if (i < 0 || pieces[i].locked || !pieces[i].inTray) return [...pieces];
  const x = Math.max(0, Math.min(board.width, at.x));
  const y = Math.max(0, Math.min(board.height, at.y));
  const taken: Piece = { ...pieces[i], inTray: false, x, y };
  return [...pieces.filter((_, idx) => idx !== i), taken];
};

// Where a tapped tray piece lands on the board: staggered around `anchor`
// (default: board center, or the visible center of the zoomed camera) so
// tapping several pieces in a row fans them out cleanly inside the board.
export const popSpotOnBoard = (
  pieces: readonly Piece[],
  board: BoardSize,
  anchor: Point = { x: board.width / 2, y: board.height / 2 }
): Point => {
  const onBoardLoose = pieces.filter(p => !p.locked && !p.inTray).length;
  const angle = (onBoardLoose * 137.5 * Math.PI) / 180;
  const radius = onBoardLoose === 0 ? 0 : Math.min(48, 18 + (onBoardLoose % 5) * 8);
  const mx = Math.min(36, board.width / 4);
  const my = Math.min(36, board.height / 4);
  return {
    x: Math.max(mx, Math.min(board.width - mx, anchor.x + radius * Math.cos(angle))),
    y: Math.max(my, Math.min(board.height - my, anchor.y + radius * Math.sin(angle)))
  };
};

// Only a single ungrouped loose on-board piece can be returned to the tray
// (multi-piece groups stay on the board so they aren't accidentally broken up).
export const canReturnToTray = (pieces: readonly Piece[], id: number): boolean => {
  const piece = pieces.find(p => p.id === id);
  if (!piece || piece.locked || piece.inTray) return false;
  return pieces.filter(p => p.group === piece.group).length === 1;
};

// Returns a single ungrouped loose piece back to the tray with its spawn
// rotation reset to near-upright (preserving border-count sorting in the tray).
export const returnToTray = (pieces: readonly Piece[], id: number): Piece[] => {
  if (!canReturnToTray(pieces, id)) return [...pieces];
  const piece = pieces.find(p => p.id === id)!;
  return [{ ...piece, inTray: true, rotation: TRAY_SPAWN_ROTATION }, ...pieces.filter(p => p.id !== id)];
};

// The best loose neighbor for the group to join: a loose piece outside the
// group, bordering one of its pieces in the solved puzzle, turned the same way,
// with that piece within LOCK_RADIUS of where it would sit against it.
// Returns the move that puts it there, or null.
const nearestJoin = (pieces: readonly Piece[], group: number) => {
  let best: { dx: number; dy: number; dist: number; other: Piece } | null = null;
  for (const m of pieces.filter(p => p.group === group && !p.inTray)) {
    for (const n of pieces) {
      if (n.inTray || n.locked || n.group === group || turnOf(n) !== turnOf(m) || !neighbors(m, n)) continue;
      const at = placeBeside(n, m);
      const dist = Math.hypot(at.x - m.x, at.y - m.y);
      if (dist <= LOCK_RADIUS && (!best || dist < best.dist)) best = { dx: at.x - m.x, dy: at.y - m.y, dist, other: n };
    }
  }
  return best;
};

// True if a loose group is anchored to the board and allowed to lock into its
// home: at least one member either lies on the puzzle's outer border or shares
// a full edge with an already-locked piece.
export const canLockGroup = (pieces: readonly Piece[], group: number): boolean => {
  const members = pieces.filter(p => p.group === group && !p.inTray && !p.locked);
  if (members.length === 0) return false;
  if (members.some(isEdgePiece)) return true;
  const locked = pieces.filter(p => p.locked);
  return members.some(m => locked.some(l => neighbors(m, l)));
};

const lockGroup = (pieces: readonly Piece[], group: number): Piece[] =>
  pieces.map(p =>
    p.group === group ? { ...p, x: p.home.x, y: p.home.y, rotation: p.home.rotation, locked: true, inTray: false } : p
  );

// A group just dropped or turned: locks into place if it is at its home
// angle near its home AND anchored to the outer border or an already-locked
// neighbor (`canLockGroup`), locking the whole group; otherwise snaps against
// the nearest matching loose neighbor (see nearestJoin) and joins its group.
// Repeats until nothing more snaps, since a snap can bring another neighbor
// into reach or merge with an anchored group at home so the combined group
// locks on the next round.
export const settleGroup = (pieces: readonly Piece[], id: number): Piece[] => {
  let current = [...pieces];
  for (let round = 0; round < current.length; round++) {
    const group = groupOf(current, id);
    const members = current.filter(p => p.group === group && !p.inTray);
    if (members.length === 0 || members.some(p => p.locked)) return current;
    if (dropPiece(members[0]).locked && canLockGroup(current, group)) return lockGroup(current, group);

    const join = nearestJoin(current, group);
    if (!join) return current;
    const joined = Math.min(group, join.other.group);
    current = current.map(p => {
      if (p.group === group) return { ...p, x: p.x + join.dx, y: p.y + join.dy, group: joined };
      if (p.group === join.other.group) return { ...p, group: joined };
      return p;
    });
  }
  return current;
};

// True if `pieceId` is a loose on-board piece belonging to the same group as
// `selectedId` (so tapping any piece in an already-selected group rotates it).
export const isGroupSelected = (pieces: readonly Piece[], selectedId: number | null, pieceId: number): boolean => {
  if (selectedId === null) return false;
  const sel = pieces.find(p => p.id === selectedId);
  const target = pieces.find(p => p.id === pieceId);
  if (!sel || !target || sel.locked || sel.inTray || target.locked || target.inTray) return false;
  return sel.group === target.group;
};

// First tap on a loose piece selects it; subsequent taps on an already-selected
// group (with pointer travel within TAP_MAX_MOVE) rotate it 36°.
export const shouldTapRotate = (wasSelected: boolean, moveDistPx: number): boolean =>
  wasSelected && moveDistPx <= TAP_MAX_MOVE;

// Rotates the loose group of piece `id` by `steps` 36° steps about that
// piece's center without settling (shared by standard and Free Placement modes).
export const turnGroupRaw = (pieces: readonly Piece[], id: number, steps: number): Piece[] => {
  const pivot = pieces.find(p => p.id === id);
  if (!pivot || pivot.locked || pivot.inTray) return [...pieces];
  return pieces.map(p => {
    if (p.group !== pivot.group) return p;
    const at = turnAbout(p, pivot, steps * ROTATION_STEP);
    return { ...p, x: at.x, y: at.y, rotation: rotateBy(p.rotation, steps) };
  });
};

// The group of piece `id` turned `steps` 36° steps (positive = clockwise)
// about that piece's center, then settled as if dropped.
export const rotateGroup = (pieces: readonly Piece[], id: number, steps: number): Piece[] => {
  const pivot = pieces.find(p => p.id === id);
  if (!pivot || pivot.locked || pivot.inTray) return [...pieces];
  return settleGroup(turnGroupRaw(pieces, id, steps), id);
};

// The pieces in the layers they are drawn in, bottom first: all locked
// pieces together, then each loose on-board group, ordered by where its topmost
// piece is in the stacking order. Pieces still in the tray are omitted.
export const drawLayers = (pieces: readonly Piece[]): Piece[][] => {
  const locked = pieces.filter(p => p.locked);
  const loose = pieces.filter(p => !p.locked && !p.inTray);
  const top = new Map<number, number>();
  loose.forEach((p, i) => top.set(p.group, i));
  const groups = [...top.keys()].sort((g, h) => (top.get(g) ?? 0) - (top.get(h) ?? 0));
  const layers = groups.map(g => loose.filter(p => p.group === g));
  return locked.length ? [locked, ...layers] : layers;
};

// ---------------------------------------------------------------------
// Progress, 5-fold rotation-invariant solve, and Place-a-piece hint (#96)
// ---------------------------------------------------------------------

export const progress = (pieces: readonly Piece[]) => ({
  placed: pieces.filter(p => p.locked).length,
  total: pieces.length
});

const FIVE_FOLD_ANGLES = [0, 72, 144, 216, 288] as const;

const outlineSymmetryCenter = (pieces: readonly Piece[]): Point => {
  const n = pieces.length || 1;
  let sx = 0;
  let sy = 0;
  for (const p of pieces) {
    sx += p.home.x;
    sy += p.home.y;
  }
  return { x: sx / n, y: sy / n };
};

// A piece's home rotated by `angleDeg` (clockwise) around `center`.
export const rotatedHome = (piece: Piece, center: Point, angleDeg: number): Tile => {
  if (((angleDeg % 360) + 360) % 360 === 0) return piece.home;
  const at = turnAbout(piece.home, center, angleDeg);
  return {
    type: piece.home.type,
    x: at.x,
    y: at.y,
    rotation: (((piece.home.rotation + angleDeg) % 360) + 360) % 360
  };
};

// True if rotating every home tile by +72° around the mean home centroid maps
// the tiling onto itself (exact 5-fold D5 rotational symmetry).
export const isFiveFoldOutline = (pieces: readonly Piece[]): boolean => {
  if (pieces.length === 0 || pieces.length % 5 !== 0) return false;
  const center = outlineSymmetryCenter(pieces);
  return pieces.every(p => {
    const rot = rotatedHome(p, center, 72);
    return pieces.some(
      q =>
        q.home.type === rot.type &&
        (((q.home.rotation - rot.rotation) % 360) + 360) % 360 === 0 &&
        Math.hypot(q.home.x - rot.x, q.home.y - rot.y) <= 1.5
    );
  });
};

export const validSolutionRotations = (pieces: readonly Piece[]): { center: Point; angles: readonly number[] } => ({
  center: outlineSymmetryCenter(pieces),
  angles: isFiveFoldOutline(pieces) ? FIVE_FOLD_ANGLES : [0]
});

export const isPieceAtRotatedHome = (piece: Piece, center: Point, angleDeg: number): boolean => {
  const target = rotatedHome(piece, center, angleDeg);
  return (
    (((piece.rotation - target.rotation) % 360) + 360) % 360 === 0 &&
    Math.hypot(piece.x - target.x, piece.y - target.y) <= 1.5
  );
};

// True if `piece` sits at its canonical (0°) solved home position and angle.
export const isPieceAtHome = (piece: Piece): boolean =>
  turnOf(piece) === 0 && Math.hypot(piece.x - piece.home.x, piece.y - piece.home.y) <= 1.5;

// Returns the valid solution rotation angle (0, or 72*k on a 5-fold D5 outline)
// matched by all locked pieces, or null if not yet solved.
export const solvedRotation = (pieces: readonly Piece[]): number | null => {
  if (pieces.length === 0 || !pieces.every(p => p.locked)) return null;
  const { center, angles } = validSolutionRotations(pieces);
  for (const angle of angles) {
    if (pieces.every(p => isPieceAtRotatedHome(p, center, angle))) return angle;
  }
  return null;
};

export const isSolved = (pieces: readonly Piece[]): boolean => solvedRotation(pieces) !== null;

// True when every piece is placed on the board yet at least one piece is not
// aligned with any valid solution rotation (only reachable in Free Placement).
export const isAllPlacedUnsolved = (pieces: readonly Piece[]): boolean =>
  pieces.length > 0 && pieces.every(p => p.locked) && !isSolved(pieces);

// Picks the valid solution rotation (0 in standard mode; best-matching 72*k in
// Free Placement on a 5-fold outline) with the most already-aligned placed
// pieces, breaking ties in favor of 0°.
export const bestAlignedRotation = (
  pieces: readonly Piece[],
  freePlacement: boolean
): { center: Point; angle: number } => {
  const { center, angles } = validSolutionRotations(pieces);
  if (!freePlacement || angles.length === 1) return { center, angle: 0 };
  let bestAngle = 0;
  let bestCount = -1;
  for (const angle of angles) {
    const count = pieces.filter(p => p.locked && isPieceAtRotatedHome(p, center, angle)).length;
    if (count > bestCount) {
      bestCount = count;
      bestAngle = angle;
    }
  }
  return { center, angle: bestAngle };
};

export interface HintResult {
  pieces: Piece[];
  placedId: number;
  rotation: number;
}

const isSlotClearFor = (pieces: readonly Piece[], cand: Piece, target: Tile): boolean => {
  const candVerts = getVertices(target);
  return !pieces.some(
    other => other.id !== cand.id && other.locked && tilesOverlap(candVerts, getVertices(pieceTile(other)))
  );
};

const pickHintCandidate = (
  pieces: readonly Piece[],
  selectedId: number | null,
  center: Point,
  angle: number
): Piece | null => {
  const aligned = pieces.filter(p => p.locked && isPieceAtRotatedHome(p, center, angle));
  const alignedIds = new Set(aligned.map(p => p.id));

  // 1. Honor a currently selected loose on-board piece
  if (selectedId !== null) {
    const sel = pieces.find(p => p.id === selectedId);
    if (sel && !sel.locked && !sel.inTray) return sel;
  }

  const unplaced = pieces.filter(p => !p.locked);
  const clearUnplaced = unplaced.filter(p => isSlotClearFor(pieces, p, rotatedHome(p, center, angle)));

  // 2. Prefer an unplaced piece with a clear slot bordering an aligned placed piece
  if (aligned.length > 0) {
    const adj = clearUnplaced.filter(p => aligned.some(a => neighbors(p, a))).sort(compareBorderSignature);
    if (adj.length > 0) return adj[0];
  }
  // 3. Otherwise pick the best multi-border edge / unplaced piece with a clear slot
  if (clearUnplaced.length > 0) {
    return [...clearUnplaced].sort(compareBorderSignature)[0];
  }
  // 4. Fallback when every remaining target slot is occupied by a wrong piece:
  //    prefer unplaced pieces first, then misplaced locked pieces.
  if (unplaced.length > 0) return [...unplaced].sort(compareBorderSignature)[0];
  const misplaced = pieces.filter(p => !alignedIds.has(p.id)).sort(compareBorderSignature);
  return misplaced[0] ?? null;
};

// "Place a piece" hint (issue #96): places either the selected loose piece or
// the most helpful unplaced edge/neighbor piece into its true home (respecting
// the player's current 5-fold rotation in Free Placement). Any wrong placed
// piece obstructing the target slot is returned cleanly to the tray.
export const applyPlacePieceHint = (
  pieces: readonly Piece[],
  selectedId: number | null,
  freePlacement: boolean
): HintResult | null => {
  if (pieces.length === 0 || isSolved(pieces)) return null;
  const { center, angle } = bestAlignedRotation(pieces, freePlacement);
  const chosen = pickHintCandidate(pieces, selectedId, center, angle);
  if (!chosen) return null;

  const target = rotatedHome(chosen, center, angle);
  const targetVerts = getVertices(target);
  const usedGroups = new Set(pieces.map(p => p.group));
  let nextFreeGroup = Math.max(...pieces.map(p => p.group), 0) + 1;
  const freshGroup = (preferred: number): number => {
    if (!usedGroups.has(preferred)) {
      usedGroups.add(preferred);
      return preferred;
    }
    const g = nextFreeGroup++;
    usedGroups.add(g);
    return g;
  };

  const next = pieces.map(p => {
    if (p.id === chosen.id) {
      return {
        ...p,
        x: target.x,
        y: target.y,
        rotation: target.rotation,
        locked: true,
        inTray: false,
        group: freshGroup(p.id)
      };
    }
    if (p.locked && tilesOverlap(targetVerts, getVertices(pieceTile(p)))) {
      return {
        ...p,
        locked: false,
        inTray: true,
        rotation: TRAY_SPAWN_ROTATION,
        group: freshGroup(p.id)
      };
    }
    return p;
  });

  return { pieces: next, placedId: chosen.id, rotation: angle };
};

// True once the puzzle has at least one edge piece and every edge piece is locked.
export const isBorderComplete = (pieces: readonly Piece[]): boolean => {
  const edges = pieces.filter(isEdgePiece);
  return edges.length > 0 && edges.every(p => p.locked);
};

export interface JoinedSeam {
  // One of the two newly merged loose pieces, and its shared neighbor
  pieceId: number;
  partnerId: number;
  // Edge index (0..3) on `pieceId` running from corner k to corner (k + 1) % 4
  edgeIndex: number;
}

export interface CelebrationEvents {
  // Piece IDs that transitioned from unlocked to locked on this update
  newlyLockedIds: number[];
  // Shared edges newly formed by loose pieces/groups snapping together
  joinedSeams: JoinedSeam[];
  // True on the exact update that completes the outer border (suppressed if
  // that same update also solves the entire puzzle, so the solve finale wins)
  borderCompleted: boolean;
  // True on the exact update that solves the entire puzzle
  puzzleSolved: boolean;
}

const NO_CELEBRATIONS: CelebrationEvents = {
  newlyLockedIds: [],
  joinedSeams: [],
  borderCompleted: false,
  puzzleSolved: false
};

const sharedEdgeIndex = (a: Piece, b: Piece): number => {
  const eb = edgesOf(pieceTile(b));
  return edgesOf(pieceTile(a)).findIndex(e => eb.some(f => sameEdge(e, f)));
};

const findJoinedSeams = (prevById: ReadonlyMap<number, Piece>, next: readonly Piece[]): JoinedSeam[] => {
  const byGroup = new Map<number, Piece[]>();
  for (const p of next) {
    if (p.locked || p.inTray) continue;
    const list = byGroup.get(p.group);
    if (list) list.push(p);
    else byGroup.set(p.group, [p]);
  }

  const seams: JoinedSeam[] = [];
  for (const members of byGroup.values()) {
    if (members.length < 2) continue;
    for (let i = 0; i < members.length; i++) {
      const a = members[i];
      const prevGroupA = prevById.get(a.id)!.group;
      for (let j = i + 1; j < members.length; j++) {
        const b = members[j];
        if (prevGroupA === prevById.get(b.id)!.group) continue;
        const edgeIndex = sharedEdgeIndex(a, b);
        if (edgeIndex >= 0) seams.push({ pieceId: a.id, partnerId: b.id, edgeIndex });
      }
    }
  }
  return seams;
};

// Detects celebratory milestones between two states of the same puzzle.
// Returns no events if the puzzle was reset/resized or if a piece was manually
// unplaced without any piece locking. In Free Placement mode, border completion
// is suppressed to avoid spoiling whether border pieces are in their true homes.
export const detectCelebrations = (
  prev: readonly Piece[],
  next: readonly Piece[],
  freePlacement = false
): CelebrationEvents => {
  if (prev.length === 0 || prev.length !== next.length) return NO_CELEBRATIONS;
  const prevById = new Map<number, Piece>();
  for (const p of prev) prevById.set(p.id, p);

  const newlyLockedIds: number[] = [];
  for (const p of next) {
    const before = prevById.get(p.id);
    if (!before || Math.hypot(before.home.x - p.home.x, before.home.y - p.home.y) > 0.5) return NO_CELEBRATIONS;
    const lockedNow = !before.locked && p.locked;
    const relocatedLock =
      before.locked &&
      p.locked &&
      (Math.hypot(p.x - before.x, p.y - before.y) > 1.5 || (((p.rotation - before.rotation) % 360) + 360) % 360 !== 0);
    if (lockedNow || relocatedLock) newlyLockedIds.push(p.id);
  }
  const joinedSeams = findJoinedSeams(prevById, next);
  if (newlyLockedIds.length === 0 && joinedSeams.length === 0) return NO_CELEBRATIONS;

  const puzzleSolved = !isSolved(prev) && isSolved(next);
  const borderCompleted = !freePlacement && !puzzleSolved && !isBorderComplete(prev) && isBorderComplete(next);
  return { newlyLockedIds, joinedSeams, borderCompleted, puzzleSolved };
};

// Picks the single highest-priority sound cue for a celebratory transition so
// simultaneous milestones (for example locking the final piece) never stack
// overlapping chimes.
export const soundCueFor = (events: CelebrationEvents): SoundCue | null => {
  if (events.puzzleSolved) return 'solve';
  if (events.borderCompleted) return 'border';
  if (events.newlyLockedIds.length > 0) return 'lock';
  if (events.joinedSeams.length > 0) return 'snap';
  return null;
};

// Traces the solved puzzle's outer border (and any hole borders) into ordered
// closed vertex loops so visual effects can animate smoothly along the edge.
export const orderedBorderLoops = (pieces: readonly Piece[]): Point[][] => {
  interface Seg {
    a: Point;
    b: Point;
    used: boolean;
  }
  const segments: Seg[] = [];
  for (const p of pieces) {
    if (p.border.length === 0) continue;
    const v = getVertices(p.home);
    for (const k of p.border) segments.push({ a: v[k], b: v[(k + 1) % 4], used: false });
  }

  const loops: Point[][] = [];
  for (const start of segments) {
    if (start.used) continue;
    start.used = true;
    const loop: Point[] = [start.a, start.b];
    let cur = start.b;
    while (!samePoint(cur, start.a)) {
      const next = segments.find(s => !s.used && (samePoint(s.a, cur) || samePoint(s.b, cur)));
      if (!next) break;
      next.used = true;
      cur = samePoint(next.a, cur) ? next.b : next.a;
      if (!samePoint(cur, start.a)) loop.push(cur);
    }
    if (loop.length >= 3) loops.push(loop);
  }
  return loops;
};

// ---------------------------------------------------------------------
// The picture
// ---------------------------------------------------------------------

// The canvas transform that carries a piece's part of the picture from its
// home to where the piece is now: translate to the piece, turn by the
// difference in angle, translate back from home.
export const pieceTransform = (p: Piece) => ({
  angle: (((((p.rotation - p.home.rotation) % 360) + 360) % 360) * Math.PI) / 180,
  to: { x: p.x, y: p.y },
  from: { x: p.home.x, y: p.home.y }
});

// Applies pieceTransform to a point (for tests and hit-testing).
export const transformPoint = (p: Piece, q: Point): Point => {
  const { angle, to, from } = pieceTransform(p);
  const dx = q.x - from.x,
    dy = q.y - from.y;
  return {
    x: to.x + dx * Math.cos(angle) - dy * Math.sin(angle),
    y: to.y + dx * Math.sin(angle) + dy * Math.cos(angle)
  };
};
