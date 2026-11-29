// Free Placement mode rules for Jigsaw (spec section 9, issue #81).
// Plain geometry & state-transition helpers with no React, unit-tested in
// freePlacement.test.ts.
//
// In Free Placement mode:
//   - Any piece or loose group can place (`locked: true`) onto the board along
//     an outer puzzle border edge or snapped to any Penrose-legal edge of an
//     already-placed piece, provided every piece in the group stays inside the
//     solved puzzle's outline polygon and satisfies Penrose legality against all
//     placed pieces (no overlaps, matching vertex colors, no T-junctions).
//   - Loose groups can also snap to other loose groups along any Penrose-legal
//     edge anywhere on the board (zero true-neighbor spoilers).
//   - Any placed piece can be unplaced freely (`unplacePiece`).
//   - Winning (`isPieceAtHome` for every placed piece) requires every piece at
//     its true solved home.
import {
  centroidOf,
  checkEdgeContact,
  checkVertexMatching,
  edgesOf,
  getVertices,
  pointInTile,
  samePoint,
  tilesOverlap,
  toTriangles,
  VERTEX_EPS,
  type Edge,
  type Point,
  type Tile
} from './rules';
import { isAllPlacedUnsolved, isPieceAtHome, LOCK_RADIUS, pieceTile, turnGroupRaw, type Piece } from './jigsaw';

export { isAllPlacedUnsolved, isPieceAtHome };

interface BorderEdge {
  a: Point;
  b: Point;
  label: Edge['label'];
  insideSide: number;
}

const outlineBorderEdges = (pieces: readonly Piece[]): BorderEdge[] => {
  const out: BorderEdge[] = [];
  for (const p of pieces) {
    if (p.border.length === 0) continue;
    const verts = getVertices(p.home);
    const homeEdges = edgesOf(p.home);
    const c = centroidOf(verts);
    for (const k of p.border) {
      const e = homeEdges[k];
      const ex = e.b.x - e.a.x;
      const ey = e.b.y - e.a.y;
      const insideSide = ex * (c.y - e.a.y) - ey * (c.x - e.a.x);
      out.push({ a: e.a, b: e.b, label: e.label, insideSide });
    }
  }
  return out;
};

// True if segments a-b and c-d cross strictly in their interiors (shared
// endpoints or collinear overlaps do not count as crossing).
const segmentsStrictlyCross = (a: Point, b: Point, c: Point, d: Point): boolean => {
  if (samePoint(a, c) || samePoint(a, d) || samePoint(b, c) || samePoint(b, d)) return false;
  const cross = (u: Point, v: Point, w: Point) => (v.x - u.x) * (w.y - u.y) - (v.y - u.y) * (w.x - u.x);
  const d1 = cross(a, b, c);
  const d2 = cross(a, b, d);
  const d3 = cross(c, d, a);
  const d4 = cross(c, d, b);
  const eps = VERTEX_EPS * 2;
  return ((d1 > eps && d2 < -eps) || (d1 < -eps && d2 > eps)) && ((d3 > eps && d4 < -eps) || (d3 < -eps && d4 > eps));
};

const nudgeToward = (p: Point, target: Point, dist: number): Point => {
  const dx = target.x - p.x;
  const dy = target.y - p.y;
  const len = Math.hypot(dx, dy) || 1;
  const f = Math.min(0.45, dist / len);
  return { x: p.x + dx * f, y: p.y + dy * f };
};

const tileSamplePoints = (verts: readonly Point[]): Point[] => {
  const pts: Point[] = [];
  for (const [a, b, c] of toTriangles(verts)) {
    const tc = { x: (a.x + b.x + c.x) / 3, y: (a.y + b.y + c.y) / 3 };
    pts.push(tc);
    pts.push(nudgeToward(a, tc, 2), nudgeToward(b, tc, 2), nudgeToward(c, tc, 2));
    pts.push(
      nudgeToward({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, tc, 2),
      nudgeToward({ x: (b.x + c.x) / 2, y: (b.y + c.y) / 2 }, tc, 2),
      nudgeToward({ x: (c.x + a.x) / 2, y: (c.y + a.y) / 2 }, tc, 2)
    );
  }
  return pts;
};

// True if `candidate` lies completely inside the solved puzzle's outline union
// (allowing arbitrary Penrose-legal local arrangements such as flipped decagons
// inside the frame while blocking tiles that spill outside the border).
export const isTileInsideOutline = (
  candidate: Tile,
  homes: readonly Tile[],
  borders?: readonly Pick<BorderEdge, 'a' | 'b'>[]
): boolean => {
  if (homes.length === 0) return false;
  const verts = getVertices(candidate);
  for (const pt of tileSamplePoints(verts)) {
    if (!homes.some(h => pointInTile(pt, h))) return false;
  }
  if (borders) {
    for (let i = 0; i < 4; i++) {
      const a = verts[i];
      const b = verts[(i + 1) % 4];
      for (const be of borders) {
        if (segmentsStrictlyCross(a, b, be.a, be.b)) return false;
      }
    }
  }
  return true;
};

// Checks Penrose compatibility of a translated group `movedTiles` against a set
// of existing `targetTiles` (no overlaps, matching vertex colors wherever they
// touch, no T-junctions; optionally requires sharing at least one full edge).
const isGroupCompatibleWith = (
  movedTiles: readonly Tile[],
  targetTiles: readonly Tile[],
  requireSharedEdge: boolean
): boolean => {
  if (targetTiles.length === 0) return !requireSharedEdge;
  let sharedAnyEdge = false;
  for (const cand of movedTiles) {
    const cv = getVertices(cand);
    for (const other of targetTiles) {
      if (tilesOverlap(cv, getVertices(other))) return false;
    }
    const { colorsMatch } = checkVertexMatching(cand, targetTiles);
    if (!colorsMatch) return false;
    const { sharesEdge, tJunction } = checkEdgeContact(cand, targetTiles);
    if (tJunction) return false;
    if (sharesEdge) sharedAnyEdge = true;
  }
  return !requireSharedEdge || sharedAnyEdge;
};

const edgeSnapDelta = (c1: Point, c2: Point, t1: Point, t2: Point, maxDist: number): Point | null => {
  const dx = t1.x - c1.x;
  const dy = t1.y - c1.y;
  if (Math.hypot(c2.x + dx - t2.x, c2.y + dy - t2.y) > 2) return null;
  return Math.hypot(dx, dy) <= maxDist ? { x: dx, y: dy } : null;
};

interface SnapCandidate {
  dx: number;
  dy: number;
  dist: number;
}

interface DirectedTargetEdge {
  a: Point;
  b: Point;
  label: Edge['label'];
  // Reference side sign of `(b - a) x (ref - a)`: positive when the candidate
  // must sit on the opposite side of `a-b` (`sameSide = false`), or the same
  // side (`sameSide = true`, used for outline border edges).
  refSide: number;
  sameSide: boolean;
}

const forEachEdgeSnap = (
  memberTiles: readonly Tile[],
  targets: readonly DirectedTargetEdge[],
  visit: (dx: number, dy: number) => void
) => {
  const candidates = memberTiles.flatMap(mt => {
    const mc = centroidOf(getVertices(mt));
    return edgesOf(mt).map(ce => ({ ce, mc }));
  });
  for (const { ce, mc } of candidates) {
    for (const te of targets) {
      if (ce.label !== te.label) continue;
      for (const [t1, t2] of [
        [te.a, te.b],
        [te.b, te.a]
      ]) {
        const delta = edgeSnapDelta(ce.a, ce.b, t1, t2, LOCK_RADIUS);
        if (!delta) continue;
        const ex = te.b.x - te.a.x;
        const ey = te.b.y - te.a.y;
        const sideCand = ex * (mc.y + delta.y - te.a.y) - ey * (mc.x + delta.x - te.a.x);
        const sideOk = te.sameSide ? te.refSide * sideCand > 0 : te.refSide * sideCand < 0;
        if (sideOk) visit(delta.x, delta.y);
      }
    }
  }
};

const tileTargetEdges = (tiles: readonly Tile[]): DirectedTargetEdge[] =>
  tiles.flatMap(tile => {
    const tc = centroidOf(getVertices(tile));
    return edgesOf(tile).map(edge => ({
      a: edge.a,
      b: edge.b,
      label: edge.label,
      refSide: (edge.b.x - edge.a.x) * (tc.y - edge.a.y) - (edge.b.y - edge.a.y) * (tc.x - edge.a.x),
      sameSide: false
    }));
  });

const findBoardSnap = (
  members: readonly Piece[],
  homes: readonly Tile[],
  borders: readonly BorderEdge[],
  placedTiles: readonly Tile[]
): SnapCandidate | null => {
  const memberTiles = members.map(pieceTile);
  let best: SnapCandidate | null = null;

  const evaluateMove = (dx: number, dy: number, requirePlacedEdge: boolean) => {
    const dist = Math.hypot(dx, dy);
    if (dist > LOCK_RADIUS || (best && dist >= best.dist)) return;
    const moved = memberTiles.map(t => ({ ...t, x: t.x + dx, y: t.y + dy }));
    if (!moved.every(t => isTileInsideOutline(t, homes, borders))) return;
    if (!isGroupCompatibleWith(moved, placedTiles, requirePlacedEdge)) return;
    best = { dx, dy, dist };
  };

  forEachEdgeSnap(memberTiles, tileTargetEdges(placedTiles), (dx, dy) => evaluateMove(dx, dy, true));

  const borderTargets: DirectedTargetEdge[] = borders.map(be => ({
    a: be.a,
    b: be.b,
    label: be.label,
    refSide: be.insideSide,
    sameSide: true
  }));
  forEachEdgeSnap(memberTiles, borderTargets, (dx, dy) => evaluateMove(dx, dy, false));

  return best;
};

interface LooseSnapCandidate extends SnapCandidate {
  otherGroup: number;
}

const findPenroseLooseJoin = (
  pieces: readonly Piece[],
  group: number,
  members: readonly Piece[]
): LooseSnapCandidate | null => {
  const memberTiles = members.map(pieceTile);
  const otherGroups = new Map<number, Tile[]>();
  for (const p of pieces) {
    if (p.locked || p.inTray || p.group === group) continue;
    const t = pieceTile(p);
    const list = otherGroups.get(p.group);
    if (list) list.push(t);
    else otherGroups.set(p.group, [t]);
  }
  if (otherGroups.size === 0) return null;

  let best: LooseSnapCandidate | null = null;
  for (const [otherGroup, otherTiles] of otherGroups) {
    forEachEdgeSnap(memberTiles, tileTargetEdges(otherTiles), (dx, dy) => {
      const dist = Math.hypot(dx, dy);
      if (best && dist >= best.dist) return;
      const moved = memberTiles.map(t => ({ ...t, x: t.x + dx, y: t.y + dy }));
      if (isGroupCompatibleWith(moved, otherTiles, true)) best = { dx, dy, dist, otherGroup };
    });
  }
  return best;
};

// Free Placement settling (issue #81):
// 1. If the loose group can snap onto a placed piece's Penrose-legal edge or
//    an outer outline border edge while staying inside the puzzle outline and
//    Penrose-compatible with all placed pieces, seat and lock the whole group.
// 2. Otherwise, snap against any neighboring loose group on a Penrose-legal
//    edge into one movable group (repeating until nothing else snaps).
export const settleFreePlacementGroup = (pieces: readonly Piece[], id: number): Piece[] => {
  let current = [...pieces];
  const homes = current.map(p => p.home);
  const borders = outlineBorderEdges(current);

  for (let round = 0; round < current.length; round++) {
    const target = current.find(p => p.id === id);
    if (!target || target.locked || target.inTray) return current;
    const group = target.group;
    const members = current.filter(p => p.group === group && !p.inTray);
    if (members.length === 0 || members.some(p => p.locked)) return current;

    const placedTiles = current.filter(p => p.locked).map(pieceTile);
    const boardSnap = findBoardSnap(members, homes, borders, placedTiles);
    if (boardSnap) {
      return current.map(p =>
        p.group === group ? { ...p, x: p.x + boardSnap.dx, y: p.y + boardSnap.dy, locked: true, inTray: false } : p
      );
    }

    const join = findPenroseLooseJoin(current, group, members);
    if (!join) return current;
    const joined = Math.min(group, join.otherGroup);
    current = current.map(p => {
      if (p.group === group) return { ...p, x: p.x + join.dx, y: p.y + join.dy, group: joined };
      if (p.group === join.otherGroup) return { ...p, group: joined };
      return p;
    });
  }
  return current;
};

export const rotateFreePlacementGroup = (pieces: readonly Piece[], id: number, steps: number): Piece[] => {
  const pivot = pieces.find(p => p.id === id);
  if (!pivot || pivot.locked || pivot.inTray) return [...pieces];
  return settleFreePlacementGroup(turnGroupRaw(pieces, id, steps), id);
};

// Index of the topmost placed (`locked`) piece under `p`, or -1.
export const placedPieceAt = (pieces: readonly Piece[], p: Point): number => {
  for (let i = pieces.length - 1; i >= 0; i--) {
    if (pieces[i].locked && pointInTile(p, pieceTile(pieces[i]))) return i;
  }
  return -1;
};

// Unplaces a single placed (`locked`) piece into its own loose movable group
// at the top of the board stacking order (allowed freely for any placed piece).
export const unplacePiece = (pieces: readonly Piece[], id: number): Piece[] => {
  const idx = pieces.findIndex(p => p.id === id);
  if (idx < 0 || !pieces[idx].locked) return [...pieces];
  const target = pieces[idx];
  const usedGroups = new Set(pieces.filter((_, i) => i !== idx).map(p => p.group));
  const nextGroup = usedGroups.has(target.id) ? Math.max(...pieces.map(p => p.group), 0) + 1 : target.id;
  const lifted: Piece = { ...target, locked: false, inTray: false, group: nextGroup };
  return [...pieces.filter((_, i) => i !== idx), lifted];
};
