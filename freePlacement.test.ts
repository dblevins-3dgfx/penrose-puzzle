import { test } from 'node:test';
import assert from 'node:assert/strict';
import { centroidOf, edgesOf, getVertices, isLegalPlacement, sameEdge, type Point, type Tile } from './rules';
import {
  LOCK_RADIUS,
  TRAY_SPAWN_ROTATION,
  applyPlacePieceHint,
  bestAlignedRotation,
  detectCelebrations,
  isAllPlacedUnsolved,
  isEdgePiece,
  isFiveFoldOutline,
  isPieceAtHome,
  isPieceAtRotatedHome,
  isSolved,
  neighbors,
  newPuzzle,
  newPuzzleForViewport,
  pieceTile,
  repositionForViewport,
  rotatedHome,
  shareEdge,
  solvedRotation,
  takeFromTray,
  validSolutionRotations,
  type Piece
} from './jigsaw';
import {
  isTileInsideOutline,
  placedPieceAt,
  rotateFreePlacementGroup,
  settleFreePlacementGroup,
  unplacePiece
} from './freePlacement';
import { lockPulseVertices } from './ui/jigsawEffects';

const placeAt = (
  pieces: readonly Piece[],
  id: number,
  x: number,
  y: number,
  rotation: number,
  locked = false
): Piece[] => pieces.map(p => (p.id === id ? { ...p, x, y, rotation, locked, inTray: false } : p));

const mod360 = (a: number) => ((a % 360) + 360) % 360;

const neighborIds = (pieces: readonly Piece[], piece: Piece): number[] =>
  pieces.filter(q => q.id !== piece.id && neighbors(piece, q)).map(q => q.id);

// Returns candidate placements of `type` touching `anchor` along any matching-length
// edge on the opposite side from `anchor`'s centroid.
const edgeAttachmentsFor = (anchor: Tile, type: Tile['type']): Tile[] => {
  const anchorCentroid = centroidOf(getVertices(anchor));
  const out: Tile[] = [];
  const probes = Array.from({ length: 10 }, (_, k) => {
    const probe: Tile = { type, x: 0, y: 0, rotation: k * 36 };
    return { rot: k * 36, centroid: centroidOf(getVertices(probe)), edges: edgesOf(probe) };
  });
  for (const ae of edgesOf(anchor)) {
    const ax = ae.b.x - ae.a.x;
    const ay = ae.b.y - ae.a.y;
    const anchorSide = ax * (anchorCentroid.y - ae.a.y) - ay * (anchorCentroid.x - ae.a.x);
    const pairs: [Point, Point][] = [
      [ae.a, ae.b],
      [ae.b, ae.a]
    ];
    for (const { rot, centroid, edges } of probes) {
      for (const pe of edges) {
        if (pe.label !== ae.label) continue;
        const match = pairs.find(([t1, t2]) => {
          const dx = t1.x - pe.a.x;
          const dy = t1.y - pe.a.y;
          if (Math.hypot(pe.b.x + dx - t2.x, pe.b.y + dy - t2.y) > 1) return false;
          const candSide = ax * (centroid.y + dy - ae.a.y) - ay * (centroid.x + dx - ae.a.x);
          return anchorSide * candSide < 0;
        });
        if (match) out.push({ type, x: match[0].x - pe.a.x, y: match[0].y - pe.a.y, rotation: rot });
      }
    }
  }
  return out;
};

const findPenroseAttachment = (anchor: Tile, type: Tile['type']): Tile | null =>
  edgeAttachmentsFor(anchor, type).find(cand => isLegalPlacement([anchor], cand, true)) ?? null;

const findIllegalColorAttachment = (anchor: Tile, type: Tile['type']): Tile | null =>
  edgeAttachmentsFor(anchor, type).find(cand => !isLegalPlacement([anchor], cand, true)) ?? null;

// ---------------------------------------------------------------------
// Outline containment
// ---------------------------------------------------------------------

test('isTileInsideOutline accepts every true home tile and rejects tiles outside the outline', () => {
  for (const symmetric of [true, false]) {
    const pieces = newPuzzle('medium', 42, symmetric);
    const homes = pieces.map(p => p.home);
    for (const p of pieces) {
      assert.equal(isTileInsideOutline(p.home, homes), true, `home ${p.id} should lie inside outline`);
    }
    const edgePiece = pieces.find(isEdgePiece)!;
    const borderEdge = edgesOf(edgePiece.home)[edgePiece.border[0]];
    const c = centroidOf(getVertices(edgePiece.home));
    const mid: Point = { x: (borderEdge.a.x + borderEdge.b.x) / 2, y: (borderEdge.a.y + borderEdge.b.y) / 2 };
    // Push the tile outward across its border edge
    const out: Tile = {
      ...edgePiece.home,
      x: edgePiece.home.x + (mid.x - c.x) * 2.5,
      y: edgePiece.home.y + (mid.y - c.y) * 2.5
    };
    assert.equal(isTileInsideOutline(out, homes), false, 'tile shifted outside border must be rejected');
  }
});

test('isTileInsideOutline accepts an alternate local tiling inside a symmetric decagon outline', () => {
  // Build a 10-tile decagonal "star/sun" ring of 5 kites sharing the origin:
  // rotating the 5-kite sun by 36° covers a different set of rays (invalid),
  // while rotating by 72° covers the exact same outline polygon (valid).
  const sun: Tile[] = [0, 72, 144, 216, 288].map(rotation => ({ type: 'kite', x: 300, y: 300, rotation }));
  const rotated72: Tile = { type: 'kite', x: 300, y: 300, rotation: 72 };
  const rotated36: Tile = { type: 'kite', x: 300, y: 300, rotation: 36 };
  assert.equal(isTileInsideOutline(rotated72, sun), true);
  assert.equal(isTileInsideOutline(rotated36, sun), false);
});

// ---------------------------------------------------------------------
// Border & placed-piece snapping (Decision 1A)
// ---------------------------------------------------------------------

test('a wrong piece of the same shape locks onto an empty border slot in Free Placement', () => {
  const pieces = newPuzzle('small', 7, true);
  const edgeKite = pieces.find(p => isEdgePiece(p) && p.home.type === 'kite')!;
  const otherKite = pieces.find(p => p.id !== edgeKite.id && p.home.type === 'kite')!;
  assert.ok(edgeKite && otherKite);

  // Drop otherKite slightly offset from edgeKite's border home
  const moved = placeAt(
    pieces,
    otherKite.id,
    edgeKite.home.x + LOCK_RADIUS * 0.4,
    edgeKite.home.y - LOCK_RADIUS * 0.3,
    edgeKite.home.rotation
  );
  const settled = settleFreePlacementGroup(moved, otherKite.id);
  const placed = settled.find(p => p.id === otherKite.id)!;

  assert.equal(placed.locked, true);
  assert.equal(placed.inTray, false);
  assert.ok(Math.hypot(placed.x - edgeKite.home.x, placed.y - edgeKite.home.y) < 1e-4);
  assert.equal(isPieceAtHome(placed), false, 'misplaced kite should not count as at home');
});

test('a loose piece dropped in the interior with no placed neighbors stays loose', () => {
  const pieces = newPuzzle('medium', 12, true);
  const interior = pieces.find(p => !isEdgePiece(p))!;
  assert.ok(interior, 'medium puzzle should have interior pieces');

  const moved = placeAt(pieces, interior.id, interior.home.x + 2, interior.home.y - 2, interior.home.rotation);
  const settled = settleFreePlacementGroup(moved, interior.id);
  const after = settled.find(p => p.id === interior.id)!;
  assert.equal(after.locked, false);
});

test('a piece dropped next to a placed piece on a Penrose-legal edge inside the outline locks, even if not a true neighbor', () => {
  const pieces = newPuzzle('medium', 12, true);
  const edgeA = pieces.find(isEdgePiece)!;
  const adj = neighborIds(pieces, edgeA);
  const slotB = pieces.find(p => adj.includes(p.id))!;
  // Pick a different piece with the same shape as slotB that is NOT a true neighbor of edgeA
  const wrongB = pieces.find(
    p => p.id !== edgeA.id && p.id !== slotB.id && p.home.type === slotB.home.type && !adj.includes(p.id)
  )!;
  assert.ok(wrongB, 'should find another piece of the same shape that is not a true neighbor');

  let state = placeAt(pieces, edgeA.id, edgeA.home.x, edgeA.home.y, edgeA.home.rotation, true);
  state = placeAt(state, wrongB.id, slotB.home.x + 5, slotB.home.y - 4, slotB.home.rotation);

  const settled = settleFreePlacementGroup(state, wrongB.id);
  const placedB = settled.find(p => p.id === wrongB.id)!;
  assert.equal(placedB.locked, true);
  assert.ok(Math.hypot(placedB.x - slotB.home.x, placedB.y - slotB.home.y) < 1e-4);
  assert.equal(isPieceAtHome(placedB), false);
});

test('a piece with a Penrose vertex-color clash against a placed piece is rejected and stays loose', () => {
  const pieces = newPuzzle('medium', 12, true);
  const anchor = pieces.find(p => !isEdgePiece(p))!;
  const other = pieces.find(p => p.id !== anchor.id && p.home.type === 'kite')!;
  const illegal = findIllegalColorAttachment(anchor.home, other.home.type)!;
  assert.ok(illegal, 'should construct an illegal color-clashing attachment');

  let state = placeAt(pieces, anchor.id, anchor.home.x, anchor.home.y, anchor.home.rotation, true);
  state = placeAt(state, other.id, illegal.x + 2, illegal.y + 2, illegal.rotation);

  const settled = settleFreePlacementGroup(state, other.id);
  assert.equal(settled.find(p => p.id === other.id)!.locked, false);
});

test('a piece dropped outside the outer border along a border edge is rejected', () => {
  const pieces = newPuzzle('small', 7, true);
  const edgePiece = pieces.find(isEdgePiece)!;
  const other = pieces.find(p => p.id !== edgePiece.id && p.home.type === edgePiece.home.type)!;
  const borderEdge = edgesOf(edgePiece.home)[edgePiece.border[0]];
  const c = centroidOf(getVertices(edgePiece.home));
  const ax = borderEdge.b.x - borderEdge.a.x;
  const ay = borderEdge.b.y - borderEdge.a.y;
  const insideSide = ax * (c.y - borderEdge.a.y) - ay * (c.x - borderEdge.a.x);

  // Place `other` touching `borderEdge` on the OUTSIDE of the puzzle outline
  let outsideTile: Tile | null = null;
  for (let rot = 0; rot < 360 && !outsideTile; rot += 36) {
    const probe: Tile = { type: other.home.type, x: 0, y: 0, rotation: rot };
    const pc = centroidOf(getVertices(probe));
    for (const pe of edgesOf(probe)) {
      if (pe.label !== borderEdge.label) continue;
      for (const [t1, t2] of [
        [borderEdge.a, borderEdge.b],
        [borderEdge.b, borderEdge.a]
      ]) {
        const dx = t1.x - pe.a.x;
        const dy = t1.y - pe.a.y;
        if (Math.hypot(pe.b.x + dx - t2.x, pe.b.y + dy - t2.y) > 1) continue;
        const candSide = ax * (pc.y + dy - borderEdge.a.y) - ay * (pc.x + dx - borderEdge.a.x);
        if (insideSide * candSide < 0) {
          outsideTile = { type: other.home.type, x: dx, y: dy, rotation: rot };
          break;
        }
      }
      if (outsideTile) break;
    }
  }
  assert.ok(outsideTile, 'should find an outside placement along the border edge');

  const moved = placeAt(pieces, other.id, outsideTile.x, outsideTile.y, outsideTile.rotation);
  const settled = settleFreePlacementGroup(moved, other.id);
  assert.equal(settled.find(p => p.id === other.id)!.locked, false);
});

// ---------------------------------------------------------------------
// Loose-to-loose Penrose snapping & rotation (Decision 2B)
// ---------------------------------------------------------------------

test('non-neighbor loose pieces snap together on any Penrose-legal edge into a movable group', () => {
  const pieces = newPuzzle('medium', 19, true);
  const a = pieces[0];
  const aNeighbors = new Set(neighborIds(pieces, a));
  const b = pieces.find(p => p.id !== a.id && !aNeighbors.has(p.id))!;
  assert.ok(b, 'should find a non-neighbor piece');

  // Place `a` far away from the puzzle outline so board snapping cannot trigger
  const anchorTile: Tile = { type: a.home.type, x: -500, y: -500, rotation: 36 };
  const attached = findPenroseAttachment(anchorTile, b.home.type)!;
  assert.ok(attached, 'should find a Penrose-legal edge attachment for b against a');

  let state = placeAt(pieces, a.id, anchorTile.x, anchorTile.y, anchorTile.rotation);
  state = placeAt(state, b.id, attached.x + 6, attached.y - 5, attached.rotation);

  const settled = settleFreePlacementGroup(state, b.id);
  const pa = settled.find(p => p.id === a.id)!;
  const pb = settled.find(p => p.id === b.id)!;

  assert.equal(pa.locked, false);
  assert.equal(pb.locked, false);
  assert.equal(pa.group, pb.group, 'loose pieces should join into one movable group');
  assert.ok(isLegalPlacement([pieceTile(pa)], pieceTile(pb), true));
  assert.ok(
    edgesOf(pieceTile(pa)).some(ea => edgesOf(pieceTile(pb)).some(eb => sameEdge(ea, eb))),
    'snapped loose pieces must share a full edge'
  );
});

test('loose pieces with a Penrose vertex-color clash do not snap together', () => {
  const pieces = newPuzzle('medium', 19, true);
  const a = pieces[0];
  const b = pieces[1];
  const anchorTile: Tile = { type: a.home.type, x: -500, y: -500, rotation: 0 };
  const illegal = findIllegalColorAttachment(anchorTile, b.home.type)!;
  assert.ok(illegal);

  let state = placeAt(pieces, a.id, anchorTile.x, anchorTile.y, anchorTile.rotation);
  state = placeAt(state, b.id, illegal.x + 3, illegal.y - 2, illegal.rotation);

  const settled = settleFreePlacementGroup(state, b.id);
  assert.notEqual(settled.find(p => p.id === a.id)!.group, settled.find(p => p.id === b.id)!.group);
});

test('rotateFreePlacementGroup rotates a loose piece and snaps it into a border slot on alignment', () => {
  const pieces = newPuzzle('small', 7, true);
  const edge = pieces.find(isEdgePiece)!;
  const oneStepOff = mod360(edge.home.rotation - 36);
  const state = placeAt(pieces, edge.id, edge.home.x + 4, edge.home.y - 3, oneStepOff);

  const rotated = rotateFreePlacementGroup(state, edge.id, 1);
  const after = rotated.find(p => p.id === edge.id)!;
  assert.equal(after.locked, true);
  assert.ok(Math.hypot(after.x - edge.home.x, after.y - edge.home.y) < 1e-4);
  assert.equal(mod360(after.rotation), mod360(edge.home.rotation));
});

test('a loose Penrose-snapped pair places onto the board together when both fit inside the outline', () => {
  const pieces = newPuzzle('medium', 12, true);
  const edgeA = pieces.find(isEdgePiece)!;
  const neighborId = neighborIds(pieces, edgeA)[0];
  const slotB = pieces.find(p => p.id === neighborId)!;
  // Pick two swapped pieces of matching shapes
  const pA = pieces.find(p => p.id !== edgeA.id && p.home.type === edgeA.home.type)!;
  const pB = pieces.find(p => p.id !== pA.id && p.id !== slotB.id && p.home.type === slotB.home.type)!;
  assert.ok(pA && pB);

  // Place them as a loose group off-board, then move near edgeA/slotB
  let state = placeAt(pieces, pA.id, edgeA.home.x + 6, edgeA.home.y - 4, edgeA.home.rotation);
  state = placeAt(state, pB.id, slotB.home.x + 6, slotB.home.y - 4, slotB.home.rotation);
  state = state.map(p => (p.id === pB.id ? { ...p, group: pA.group } : p));

  const settled = settleFreePlacementGroup(state, pA.id);
  const afterA = settled.find(p => p.id === pA.id)!;
  const afterB = settled.find(p => p.id === pB.id)!;
  assert.equal(afterA.locked, true);
  assert.equal(afterB.locked, true);
  assert.ok(Math.hypot(afterA.x - edgeA.home.x, afterA.y - edgeA.home.y) < 1e-4);
  assert.ok(Math.hypot(afterB.x - slotB.home.x, afterB.y - slotB.home.y) < 1e-4);
});

// ---------------------------------------------------------------------
// Hit-testing & unplacing placed pieces (Decision 3A)
// ---------------------------------------------------------------------

test('placedPieceAt finds placed pieces and ignores loose and tray pieces', () => {
  const pieces = newPuzzle('small', 5, true);
  const p0 = pieces[0];
  const p1 = pieces[1];
  let state = placeAt(pieces, p0.id, p0.home.x, p0.home.y, p0.home.rotation, true);
  state = placeAt(state, p1.id, p1.home.x, p1.home.y, p1.home.rotation, false);

  const c0 = centroidOf(getVertices(p0.home));
  const c1 = centroidOf(getVertices(p1.home));
  assert.equal(state[placedPieceAt(state, c0)].id, p0.id);
  assert.equal(placedPieceAt(state, c1), -1, 'loose piece must not match placedPieceAt');
  assert.equal(placedPieceAt(state, { x: -9999, y: -9999 }), -1);
});

test('unplacePiece freely lifts any placed piece, including a bridge piece, into its own top-most loose group', () => {
  const pieces = newPuzzle('medium', 12, true);
  // Lock every piece (forming a fully connected board), then pick a piece with
  // at least 2 neighbors (a bridge/interior piece) and unplace it.
  const allPlaced = pieces.map(p => ({
    ...p,
    x: p.home.x,
    y: p.home.y,
    rotation: p.home.rotation,
    locked: true,
    inTray: false,
    group: 0
  }));
  const bridge = allPlaced.find(p => neighborIds(allPlaced, p).length >= 2)!;
  assert.ok(bridge);

  const after = unplacePiece(allPlaced, bridge.id);
  const lifted = after[after.length - 1];
  assert.equal(lifted.id, bridge.id, 'unplaced piece should move to top of stack');
  assert.equal(lifted.locked, false);
  assert.equal(lifted.inTray, false);
  assert.equal(
    after.filter(p => p.group === lifted.group).length,
    1,
    'unplaced piece must have its own unique group ID'
  );
  assert.equal(after.filter(p => p.locked).length, allPlaced.length - 1, 'all other placed pieces stay placed');
});

test('unplacePiece is a no-op for loose pieces and unknown IDs', () => {
  const pieces = newPuzzle('small', 3, true);
  assert.deepEqual(unplacePiece(pieces, pieces[0].id), pieces);
  assert.deepEqual(unplacePiece(pieces, 9999), pieces);
});

// ---------------------------------------------------------------------
// Win condition, isAllPlacedUnsolved, and non-spoiler celebrations
// ---------------------------------------------------------------------

test('swapping two identical shapes leaves isSolved false and isAllPlacedUnsolved true until fixed', () => {
  const pieces = newPuzzle('small', 7, true);
  const kites = pieces.filter(p => p.home.type === 'kite');
  assert.ok(kites.length >= 2);
  const [k1, k2] = kites;

  const swappedAllPlaced = pieces.map(p => {
    if (p.id === k1.id) {
      return { ...p, x: k2.home.x, y: k2.home.y, rotation: k2.home.rotation, locked: true, inTray: false };
    }
    if (p.id === k2.id) {
      return { ...p, x: k1.home.x, y: k1.home.y, rotation: k1.home.rotation, locked: true, inTray: false };
    }
    return { ...p, x: p.home.x, y: p.home.y, rotation: p.home.rotation, locked: true, inTray: false };
  });

  assert.equal(isPieceAtHome(swappedAllPlaced.find(p => p.id === k1.id)!), false);
  assert.equal(isSolved(swappedAllPlaced), false);
  assert.equal(isAllPlacedUnsolved(swappedAllPlaced), true);

  const solved = pieces.map(p => ({
    ...p,
    x: p.home.x,
    y: p.home.y,
    rotation: p.home.rotation,
    locked: true,
    inTray: false
  }));
  assert.equal(isSolved(solved), true);
  assert.equal(isAllPlacedUnsolved(solved), false);
});

test('detectCelebrations in Free Placement suppresses borderCompleted spoilers and emits neutral lock/solve cues', () => {
  const pieces = newPuzzle('medium', 12, true);
  const edges = pieces.filter(isEdgePiece);
  const lastEdge = edges[edges.length - 1];

  // All edge pieces except the last one are locked at home
  const almostBorder = pieces.map(p =>
    isEdgePiece(p) && p.id !== lastEdge.id
      ? { ...p, x: p.home.x, y: p.home.y, rotation: p.home.rotation, locked: true, inTray: false }
      : p
  );
  const fullBorder = almostBorder.map(p =>
    p.id === lastEdge.id
      ? { ...p, x: p.home.x, y: p.home.y, rotation: p.home.rotation, locked: true, inTray: false }
      : p
  );

  // Standard mode fires borderCompleted; Free Placement suppresses it
  assert.equal(detectCelebrations(almostBorder, fullBorder, false).borderCompleted, true);
  const fpBorder = detectCelebrations(almostBorder, fullBorder, true);
  assert.equal(fpBorder.borderCompleted, false);
  assert.deepEqual(fpBorder.newlyLockedIds, [lastEdge.id]);
  assert.equal(fpBorder.puzzleSolved, false);

  // Unplacing a placed piece fires no celebrations
  const unplaced = unplacePiece(fullBorder, lastEdge.id);
  const unplaceEvent = detectCelebrations(fullBorder, unplaced, true);
  assert.deepEqual(unplaceEvent.newlyLockedIds, []);
  assert.equal(unplaceEvent.borderCompleted, false);
  assert.equal(unplaceEvent.puzzleSolved, false);
  assert.deepEqual(unplaceEvent.joinedSeams, []);

  // Placing the last piece in a wrong spot does not trigger puzzleSolved
  const kites = pieces.filter(p => p.home.type === 'kite');
  const [k1, k2] = kites;
  const almostSwapped = pieces.map(p => {
    if (p.id === k1.id) {
      return { ...p, x: k2.home.x, y: k2.home.y, rotation: k2.home.rotation, locked: true, inTray: false };
    }
    if (p.id === k2.id) {
      return { ...p, x: k1.home.x + 10, y: k1.home.y, rotation: k1.home.rotation, locked: false, inTray: false };
    }
    return { ...p, x: p.home.x, y: p.home.y, rotation: p.home.rotation, locked: true, inTray: false };
  });
  const allPlacedWrong = almostSwapped.map(p =>
    p.id === k2.id ? { ...p, x: k1.home.x, y: k1.home.y, rotation: k1.home.rotation, locked: true } : p
  );
  const wrongFinish = detectCelebrations(almostSwapped, allPlacedWrong, true);
  assert.deepEqual(wrongFinish.newlyLockedIds, [k2.id]);
  assert.equal(wrongFinish.puzzleSolved, false);

  // Placing the final piece into its true home when all others are at home triggers puzzleSolved
  const almostSolved = pieces.map(p =>
    p.id === k2.id
      ? { ...p, x: k2.home.x + 10, y: k2.home.y, rotation: k2.home.rotation, locked: false, inTray: false }
      : { ...p, x: p.home.x, y: p.home.y, rotation: p.home.rotation, locked: true, inTray: false }
  );
  const fullySolved = almostSolved.map(p =>
    p.id === k2.id ? { ...p, x: k2.home.x, y: k2.home.y, rotation: k2.home.rotation, locked: true } : p
  );
  const trueFinish = detectCelebrations(almostSolved, fullySolved, true);
  assert.equal(trueFinish.puzzleSolved, true);
  assert.equal(trueFinish.borderCompleted, false);
});

test('detectCelebrations reports joinedSeams when non-neighbor loose pieces snap in Free Placement', () => {
  const pieces = newPuzzle('medium', 19, true);
  const a = pieces[0];
  const b = pieces.find(p => p.id !== a.id && !shareEdge(a.home, p.home))!;
  const anchorTile: Tile = { type: a.home.type, x: -500, y: -500, rotation: 36 };
  const attached = findPenroseAttachment(anchorTile, b.home.type)!;

  let prev = placeAt(pieces, a.id, anchorTile.x, anchorTile.y, anchorTile.rotation);
  prev = placeAt(prev, b.id, attached.x + 6, attached.y - 5, attached.rotation);
  const next = settleFreePlacementGroup(prev, b.id);

  const event = detectCelebrations(prev, next, true);
  assert.equal(event.joinedSeams.length, 1);
  assert.deepEqual(event.newlyLockedIds, []);
});

test('lockPulseVertices highlights a misplaced piece at its placed spot, never at its true home', () => {
  const pieces = newPuzzle('small', 7, true);
  const edgeKite = pieces.find(p => isEdgePiece(p) && p.home.type === 'kite')!;
  const otherKite = pieces.find(p => p.id !== edgeKite.id && p.home.type === 'kite')!;
  const moved = placeAt(pieces, otherKite.id, edgeKite.home.x + 4, edgeKite.home.y - 3, edgeKite.home.rotation);
  const settled = settleFreePlacementGroup(moved, otherKite.id);
  const placed = settled.find(p => p.id === otherKite.id)!;

  assert.equal(placed.locked, true);
  assert.equal(isPieceAtHome(placed), false);

  const pulseVerts = lockPulseVertices(placed);
  const placedVerts = getVertices(pieceTile(placed));
  const homeVerts = getVertices(placed.home);
  assert.deepEqual(pulseVerts, placedVerts);
  assert.notDeepEqual(pulseVerts, homeVerts);
});

// ---------------------------------------------------------------------
// 5-fold rotation-invariant win & Place-a-piece hint (#96)
// ---------------------------------------------------------------------

test('isFiveFoldOutline identifies symmetric D5 mandalas (and survives viewport resize) while rejecting D1 and asymmetric layouts', () => {
  const { pieces: largeSym } = newPuzzleForViewport('large', 11, { width: 1200, height: 800 }, true);
  assert.equal(isFiveFoldOutline(largeSym), true);
  assert.deepEqual(validSolutionRotations(largeSym).angles, [0, 72, 144, 216, 288]);

  const resized = repositionForViewport(largeSym, { width: 390, height: 640 }).pieces;
  assert.equal(isFiveFoldOutline(resized), true, '5-fold symmetry must survive viewport resize');

  const { pieces: medSym } = newPuzzleForViewport('medium', 11, { width: 1200, height: 800 }, true);
  assert.equal(isFiveFoldOutline(medSym), false, '24-piece D1 layout is not 5-fold rotationally symmetric');

  const { pieces: largeAsym } = newPuzzleForViewport('large', 11, { width: 1200, height: 800 }, false);
  assert.equal(isFiveFoldOutline(largeAsym), false, 'asymmetric large layout is not 5-fold symmetric');
});

test('a 5-fold D5 mandala assembled seamlessly at any 72°*k rotation counts as solved, while swaps still fail', () => {
  const { pieces } = newPuzzleForViewport('large', 23, { width: 1200, height: 800 }, true);
  const { center } = validSolutionRotations(pieces);

  for (const angle of [0, 72, 144, 216, 288]) {
    const assembled = pieces.map(p => {
      const target = rotatedHome(p, center, angle);
      return { ...p, x: target.x, y: target.y, rotation: target.rotation, locked: true, inTray: false };
    });
    assert.equal(solvedRotation(assembled), angle);
    assert.equal(isSolved(assembled), true);
    assert.equal(isAllPlacedUnsolved(assembled), false);
  }

  // Placing the final piece into the +144° solution triggers puzzleSolved
  const targetAngle = 144;
  const lastId = pieces[0].id;
  const almost144 = pieces.map(p => {
    const target = rotatedHome(p, center, targetAngle);
    return p.id === lastId
      ? { ...p, x: target.x + 12, y: target.y, rotation: target.rotation, locked: false, inTray: false }
      : { ...p, x: target.x, y: target.y, rotation: target.rotation, locked: true, inTray: false };
  });
  const done144 = almost144.map(p => {
    if (p.id !== lastId) return p;
    const target = rotatedHome(p, center, targetAngle);
    return { ...p, x: target.x, y: target.y, rotation: target.rotation, locked: true };
  });
  assert.equal(detectCelebrations(almost144, done144, true).puzzleSolved, true);

  // Swapping two kites within the +144° solution must NOT solve
  const kites = pieces.filter(p => p.home.type === 'kite');
  const [k1, k2] = kites;
  const t1 = rotatedHome(k1, center, targetAngle);
  const t2 = rotatedHome(k2, center, targetAngle);
  const swapped144 = done144.map(p => {
    if (p.id === k1.id) return { ...p, x: t2.x, y: t2.y, rotation: t2.rotation };
    if (p.id === k2.id) return { ...p, x: t1.x, y: t1.y, rotation: t1.rotation };
    return p;
  });
  assert.equal(solvedRotation(swapped144), null);
  assert.equal(isSolved(swapped144), false);
  assert.equal(isAllPlacedUnsolved(swapped144), true);
});

test('applyPlacePieceHint places a selected loose piece or best edge/neighbor piece and tracks the player 5-fold rotation', () => {
  const { pieces, layout } = newPuzzleForViewport('large', 17, { width: 1200, height: 800 }, true);
  const { center } = validSolutionRotations(pieces);

  // 1. Empty board with nothing selected -> places a multi-border edge piece at 0°
  const firstHint = applyPlacePieceHint(pieces, null, true)!;
  assert.ok(firstHint);
  assert.equal(firstHint.rotation, 0);
  const firstPlaced = firstHint.pieces.find(p => p.id === firstHint.placedId)!;
  assert.equal(firstPlaced.locked, true);
  assert.equal(firstPlaced.inTray, false);
  assert.equal(isEdgePiece(firstPlaced), true);
  assert.equal(isPieceAtHome(firstPlaced), true);

  // 2. With a specific loose piece selected -> places that exact piece
  const chosen = pieces.find(p => p.id !== firstHint.placedId)!;
  const withLoose = takeFromTray(firstHint.pieces, chosen.id, { x: 250, y: 250 }, layout.board);
  const selHint = applyPlacePieceHint(withLoose, chosen.id, true)!;
  assert.equal(selHint.placedId, chosen.id);
  assert.equal(isPieceAtHome(selHint.pieces.find(p => p.id === chosen.id)!), true);

  // 3. Player already built 3 pieces cleanly in the +216° rotated wedge -> Hint adopts 216° and picks an adjacent neighbor
  const seed = pieces.find(isEdgePiece)!;
  const adjIds = neighborIds(pieces, seed);
  const clusterIds = new Set([
    seed.id,
    adjIds[0],
    adjIds[1] ??
      neighborIds(
        pieces,
        pieces.find(p => p.id === adjIds[0])!
      )[0]
  ]);
  const partial216 = pieces.map(p => {
    if (!clusterIds.has(p.id)) return p;
    const t = rotatedHome(p, center, 216);
    return { ...p, x: t.x, y: t.y, rotation: t.rotation, locked: true, inTray: false };
  });
  assert.equal(bestAlignedRotation(partial216, true).angle, 216);
  const next216 = applyPlacePieceHint(partial216, null, true)!;
  assert.equal(next216.rotation, 216);
  const hinted216 = next216.pieces.find(p => p.id === next216.placedId)!;
  assert.equal(hinted216.locked, true);
  assert.equal(isPieceAtRotatedHome(hinted216, center, 216), true);
  assert.ok(
    [...clusterIds].some(cid =>
      neighbors(
        hinted216,
        pieces.find(p => p.id === cid)!
      )
    ),
    'auto-hint should pick an unplaced neighbor bordering the already-aligned cluster'
  );
});

test('applyPlacePieceHint evicts obstructing wrong pieces back to tray, highlights relocated locks, and solves when repeated', () => {
  const { pieces } = newPuzzleForViewport('small', 7, { width: 1000, height: 700 }, true);
  const kites = pieces.filter(p => p.home.type === 'kite');
  const [k1, k2] = kites;

  // All pieces locked, except k1 and k2 are swapped
  const swappedAll = pieces.map(p => {
    if (p.id === k1.id)
      return { ...p, x: k2.home.x, y: k2.home.y, rotation: k2.home.rotation, locked: true, inTray: false };
    if (p.id === k2.id)
      return { ...p, x: k1.home.x, y: k1.home.y, rotation: k1.home.rotation, locked: true, inTray: false };
    return { ...p, x: p.home.x, y: p.home.y, rotation: p.home.rotation, locked: true, inTray: false };
  });

  const fix1 = applyPlacePieceHint(swappedAll, null, true)!;
  assert.ok(fix1);
  const fixedPiece = fix1.pieces.find(p => p.id === fix1.placedId)!;
  const evictedId = fix1.placedId === k1.id ? k2.id : k1.id;
  const evicted = fix1.pieces.find(p => p.id === evictedId)!;
  assert.equal(isPieceAtHome(fixedPiece), true);
  assert.equal(evicted.locked, false);
  assert.equal(evicted.inTray, true);
  assert.equal(evicted.rotation, TRAY_SPAWN_ROTATION);

  // Relocating a misplaced locked piece via Hint still fires lock highlight on the placed piece
  const celeb1 = detectCelebrations(swappedAll, fix1.pieces, true);
  assert.deepEqual(celeb1.newlyLockedIds, [fix1.placedId]);
  assert.equal(celeb1.puzzleSolved, false);

  // One more hint places the evicted piece and solves the puzzle
  const fix2 = applyPlacePieceHint(fix1.pieces, null, true)!;
  assert.equal(isSolved(fix2.pieces), true);
  assert.equal(detectCelebrations(fix1.pieces, fix2.pieces, true).puzzleSolved, true);
  assert.equal(applyPlacePieceHint(fix2.pieces, null, true), null, 'solved puzzle returns null');
});
