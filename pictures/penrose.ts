// Penrose tiling picture plugins for Jigsaw (spec section 9) plus shared
// Conway circular matching-arc math (`tileArcs`, `arcsForTile`, also used by
// Sandbox). Pure geometry/palette math is unit-tested in pictures/penrose.test.ts;
// `makePenrosePicture` paints onto an offscreen canvas in the browser.

import { PHI, TILE_SIZE, getVertices, type Point, type Tile } from '../rules';
import { deflateNTimes, joinToTiling, splitTile, sunHalves, type TilingTile } from '../penroseTiling';
import { boundsOf, coverRect, seededRandom, type Box, type Picture, type PicturePlugin, type RGB } from './types';

export type { RGB, TilingTile };
export type PenrosePictureStyle = 'subdivided' | 'matching' | 'independent';
export const PENROSE_PICTURE_STYLES: readonly PenrosePictureStyle[] = ['subdivided', 'matching', 'independent'];

export interface CircularArc {
  center: Point;
  radius: number;
  startAngle: number;
  endAngle: number;
  anticlockwise: boolean;
  family: 'primary' | 'secondary';
}

export interface ArcRef {
  tileIndex: number;
  arc: CircularArc;
}

export interface ArcLoop {
  id: number;
  family: CircularArc['family'];
  closed: boolean;
  arcs: ArcRef[];
}

// 24 high-contrast luminous jewel tones tuned for dark slate stained-glass
// backgrounds: first 12 span the full hue wheel at peak chroma, followed by 12
// distinct luminous companion tones for dense Giant subdivided tilings.
export const ARC_LOOP_PALETTE: readonly RGB[] = [
  [255, 107, 107], // coral red
  [255, 159, 67], // tangerine
  [254, 211, 48], // bright gold
  [208, 240, 78], // lime chartreuse
  [72, 222, 128], // emerald green
  [45, 224, 198], // turquoise mint
  [56, 208, 255], // electric sky
  [104, 162, 255], // bright cobalt
  [162, 136, 255], // luminous violet
  [216, 120, 255], // neon orchid
  [255, 104, 204], // vivid magenta
  [255, 114, 154], // rose pink
  [255, 192, 120], // warm peach
  [255, 242, 134], // sunlit lemon
  [146, 240, 112], // spring green
  [104, 242, 220], // seafoam aqua
  [136, 228, 255], // ice cyan
  [152, 198, 255], // periwinkle
  [200, 174, 255], // soft lavender
  [248, 166, 244], // pastel orchid
  [255, 168, 188], // blush rose
  [255, 130, 84], // vermilion
  [52, 204, 160], // jade teal
  [238, 242, 250] // luminous pearl
];

// Redmean weighted RGB perceptual distance (0 = identical, ~765 = max).
export const perceptualColorDistance = (a: RGB, b: RGB): number => {
  const rMean = (a[0] + b[0]) * 0.5;
  const dr = a[0] - b[0];
  const dg = a[1] - b[1];
  const db = a[2] - b[2];
  return Math.sqrt((2 + rMean / 256) * dr * dr + 4 * dg * dg + (2 + (255 - rMean) / 256) * db * db);
};

const PALETTE_DIST: number[][] = ARC_LOOP_PALETTE.map(a => ARC_LOOP_PALETTE.map(b => perceptualColorDistance(a, b)));

export const SUBDIVIDE_DEPTH = 2;
export const INDEPENDENT_TILE_SIZE = 38;

// ---------------------------------------------------------------------
// Conway's circular matching arcs
//
// Each kite and dart carries two circular arcs centered at its symmetry-axis
// vertices, with golden-ratio radii L/phi, L/phi^2, L/phi^3:
//   - Primary:   kite O (r = L/phi)    <-> dart M (r = L/phi^2)   on long edges
//   - Secondary: kite C (r = L/phi^2)  <-> dart A' (r = L/phi^3)  on short edges
// Every arc meets both adjacent edges at 90 degrees and joins smoothly across
// every legal Penrose edge (L/phi + L/phi^2 = L, L/phi^2 + L/phi^3 = L/phi).
// ---------------------------------------------------------------------

const angleTo = (from: Point, to: Point): number => Math.atan2(to.y - from.y, to.x - from.x);

export const tileArcs = (tile: TilingTile): [CircularArc, CircularArc] => {
  const [v0, v1, v2, v3] = tile.vertices;
  const L = tile.longEdge;
  const rPrimary = tile.type === 'kite' ? L / PHI : L / (PHI * PHI);
  const rSecondary = tile.type === 'kite' ? L / (PHI * PHI) : L / (PHI * PHI * PHI);
  return [
    {
      center: v0,
      radius: rPrimary,
      startAngle: angleTo(v0, v3),
      endAngle: angleTo(v0, v1),
      anticlockwise: false,
      family: 'primary'
    },
    {
      center: v2,
      radius: rSecondary,
      startAngle: angleTo(v2, v1),
      endAngle: angleTo(v2, v3),
      anticlockwise: false,
      family: 'secondary'
    }
  ];
};

const toTilingTile = (tile: Tile): TilingTile => {
  const [v0, v1, v2, v3] = getVertices(tile);
  return { type: tile.type, vertices: [v0, v1, v2, v3], longEdge: TILE_SIZE };
};

// Conway's circular matching arcs for a single board Tile (used by Sandbox).
export const arcsForTile = (tile: Tile): [CircularArc, CircularArc] => tileArcs(toTilingTile(tile));

// ---------------------------------------------------------------------
// The three Penrose tiling pictures
// ---------------------------------------------------------------------

// 1. Matching tiling: aligns 1:1 with the puzzle's solved tiles.
export const matchingTiling = (homes: readonly Tile[]): TilingTile[] => homes.map(toTilingTile);

// 2. Subdivided tiling: deflates the puzzle's tiles `depth` times (default 2).
// Boundary halves are completed by reflection so child tiles straddling the
// puzzle's outer edge render completely up to the piece border.
export const subdividedTiling = (homes: readonly Tile[], depth = SUBDIVIDE_DEPTH): TilingTile[] => {
  const halves = deflateNTimes(homes.flatMap(splitTile), depth);
  return joinToTiling(halves, TILE_SIZE / PHI ** depth, true);
};

const transformPoint2D = (p: Point, cos: number, sin: number, dx: number, dy: number): Point => ({
  x: p.x * cos - p.y * sin + dx,
  y: p.x * sin + p.y * cos + dy
});

const tileIntersectsBox = (t: TilingTile, box: Box, pad: number): boolean => {
  let minX = Infinity,
    maxX = -Infinity,
    minY = Infinity,
    maxY = -Infinity;
  for (const v of t.vertices) {
    if (v.x < minX) minX = v.x;
    if (v.x > maxX) maxX = v.x;
    if (v.y < minY) minY = v.y;
    if (v.y > maxY) maxY = v.y;
  }
  return maxX >= box.x - pad && minX <= box.x + box.w + pad && maxY >= box.y - pad && minY <= box.y + box.h + pad;
};

// 3. Independent tiling: a separate Penrose tiling from a derived seed, at
// INDEPENDENT_TILE_SIZE and an independent angle and offset, covering `box`.
export const independentTiling = (box: Box, seed: number): TilingTile[] => {
  const depth = 6;
  const halves = deflateNTimes(sunHalves(INDEPENDENT_TILE_SIZE * PHI ** depth), depth);
  const raw = joinToTiling(halves, INDEPENDENT_TILE_SIZE, false);

  const random = seededRandom((seed ^ 0x5f3759df) >>> 0);
  const angle = random() * 2 * Math.PI;
  const cos = Math.cos(angle),
    sin = Math.sin(angle);
  const offsetR = INDEPENDENT_TILE_SIZE * 4 * Math.sqrt(random());
  const offsetA = random() * 2 * Math.PI;
  const cx = box.x + box.w / 2 - offsetR * Math.cos(offsetA);
  const cy = box.y + box.h / 2 - offsetR * Math.sin(offsetA);

  const placed: TilingTile[] = [];
  for (const t of raw) {
    const verts = t.vertices.map(v => transformPoint2D(v, cos, sin, cx, cy)) as [Point, Point, Point, Point];
    const moved: TilingTile = { type: t.type, vertices: verts, longEdge: t.longEdge };
    if (tileIntersectsBox(moved, box, INDEPENDENT_TILE_SIZE)) placed.push(moved);
  }
  return placed;
};

export const PENROSE_TILING_GENERATORS: Record<
  PenrosePictureStyle,
  (homes: readonly Tile[], seed: number) => TilingTile[]
> = {
  matching: homes => matchingTiling(homes),
  subdivided: homes => subdividedTiling(homes, SUBDIVIDE_DEPTH),
  independent: (homes, seed) => independentTiling(boundsOf(homes), seed)
};

export const pictureTiles = (style: PenrosePictureStyle, homes: readonly Tile[], seed: number): TilingTile[] =>
  homes.length === 0 ? [] : PENROSE_TILING_GENERATORS[style](homes, seed);

// ---------------------------------------------------------------------
// Connected arc loop tracing & perceptually distinct loop coloring
// ---------------------------------------------------------------------

const makeDisjointSet = (n: number) => {
  const parent = Int32Array.from({ length: n }, (_, i) => i);
  const find = (x: number): number => {
    let r = x;
    while (parent[r] !== r) r = parent[r];
    let c = x;
    while (parent[c] !== r) {
      const next = parent[c];
      parent[c] = r;
      c = next;
    }
    return r;
  };
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb);
  };
  return { find, union };
};

const gridKey = (cx: number, cy: number): string => `${cx},${cy}`;

const forEachGridNeighbor = <T>(
  buckets: ReadonlyMap<string, T[]>,
  cx: number,
  cy: number,
  visit: (item: T) => void
) => {
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      const list = buckets.get(gridKey(cx + dx, cy + dy));
      if (list) for (const item of list) visit(item);
    }
  }
};

const addGridEntry = <T>(buckets: Map<string, T[]>, cx: number, cy: number, entry: T) => {
  const key = gridKey(cx, cy);
  const existing = buckets.get(key);
  if (existing) existing.push(entry);
  else buckets.set(key, [entry]);
};

const arcEndpoint = (arc: CircularArc, angle: number): Point => ({
  x: arc.center.x + arc.radius * Math.cos(angle),
  y: arc.center.y + arc.radius * Math.sin(angle)
});

// Connects all Conway circular arcs across shared tile edges (matching
// endpoints within tolerance, same arc family) into continuous closed loops
// and open border-to-border strands, ordered deterministically.
export const traceArcLoops = (tiles: readonly TilingTile[]): ArcLoop[] => {
  if (tiles.length === 0) return [];
  const longEdge = tiles[0].longEdge;
  const cell = Math.max(0.1, longEdge * 0.02);
  const tol = Math.max(0.02, longEdge * 0.005);
  const tol2 = tol * tol;

  const arcRefs: ArcRef[] = [];
  for (let ti = 0; ti < tiles.length; ti++) {
    const [p, s] = tileArcs(tiles[ti]);
    arcRefs.push({ tileIndex: ti, arc: p }, { tileIndex: ti, arc: s });
  }

  const dsu = makeDisjointSet(arcRefs.length);
  const matched = new Uint8Array(arcRefs.length);
  const buckets = new Map<string, { arcIdx: number; x: number; y: number; family: CircularArc['family'] }[]>();

  const registerEndpoint = (arcIdx: number, pt: Point, family: CircularArc['family']) => {
    const cx = Math.floor(pt.x / cell);
    const cy = Math.floor(pt.y / cell);
    forEachGridNeighbor(buckets, cx, cy, other => {
      if (other.family !== family || other.arcIdx === arcIdx) return;
      const ex = pt.x - other.x;
      const ey = pt.y - other.y;
      if (ex * ex + ey * ey <= tol2) {
        dsu.union(arcIdx, other.arcIdx);
        matched[arcIdx]++;
        matched[other.arcIdx]++;
      }
    });
    addGridEntry(buckets, cx, cy, { arcIdx, x: pt.x, y: pt.y, family });
  };

  for (let i = 0; i < arcRefs.length; i++) {
    const { arc } = arcRefs[i];
    registerEndpoint(i, arcEndpoint(arc, arc.startAngle), arc.family);
    registerEndpoint(i, arcEndpoint(arc, arc.endAngle), arc.family);
  }

  const byRoot = new Map<number, number[]>();
  for (let i = 0; i < arcRefs.length; i++) {
    const root = dsu.find(i);
    const list = byRoot.get(root);
    if (list) list.push(i);
    else byRoot.set(root, [i]);
  }

  const loops: ArcLoop[] = [];
  for (const indices of byRoot.values()) {
    const closed = indices.every(i => matched[i] >= 2);
    loops.push({
      id: loops.length,
      family: arcRefs[indices[0]].arc.family,
      closed,
      arcs: indices.map(i => arcRefs[i])
    });
  }
  return loops;
};

interface LoopAdjacency {
  // Loops that meet tangentially on the exact same tile (strongest contrast).
  direct: Set<number>[];
  // Loops passing through tiles that share a vertex (nearby ring contrast).
  near: Set<number>[];
}

const buildLoopAdjacency = (tiles: readonly TilingTile[], loops: readonly ArcLoop[]): LoopAdjacency => {
  const n = loops.length;
  const direct = Array.from({ length: n }, () => new Set<number>());
  const near = Array.from({ length: n }, () => new Set<number>());
  const tileLoops: [number, number][] = Array.from({ length: tiles.length }, () => [-1, -1]);

  for (const loop of loops) {
    const slot = loop.family === 'primary' ? 0 : 1;
    for (const ref of loop.arcs) {
      if (ref.tileIndex >= 0 && ref.tileIndex < tiles.length) tileLoops[ref.tileIndex][slot] = loop.id;
    }
  }

  for (const [pLoop, sLoop] of tileLoops) {
    if (pLoop >= 0 && sLoop >= 0 && pLoop !== sLoop) {
      direct[pLoop].add(sLoop);
      direct[sLoop].add(pLoop);
    }
  }

  if (tiles.length === 0) return { direct, near };
  const cell = Math.max(0.2, tiles[0].longEdge * 0.05);
  const tol = Math.max(0.05, tiles[0].longEdge * 0.01);
  const tol2 = tol * tol;
  const vertBuckets = new Map<string, { tileIndex: number; x: number; y: number }[]>();

  const linkNearTiles = (ti: number, tj: number) => {
    for (const u of tileLoops[ti]) {
      if (u < 0) continue;
      for (const v of tileLoops[tj]) {
        if (v >= 0 && u !== v && !direct[u].has(v)) {
          near[u].add(v);
          near[v].add(u);
        }
      }
    }
  };

  for (let ti = 0; ti < tiles.length; ti++) {
    for (const v of tiles[ti].vertices) {
      const cx = Math.floor(v.x / cell);
      const cy = Math.floor(v.y / cell);
      forEachGridNeighbor(vertBuckets, cx, cy, other => {
        if (other.tileIndex === ti) return;
        const ex = v.x - other.x;
        const ey = v.y - other.y;
        if (ex * ex + ey * ey <= tol2) linkNearTiles(ti, other.tileIndex);
      });
      addGridEntry(vertBuckets, cx, cy, { tileIndex: ti, x: v.x, y: v.y });
    }
  }

  return { direct, near };
};

const pickBestPaletteIndex = (
  direct: ReadonlySet<number>,
  near: ReadonlySet<number>,
  assigned: Int16Array,
  usage: Uint16Array,
  jitter: readonly number[]
): number => {
  const paletteSize = ARC_LOOP_PALETTE.length;
  let bestIdx = 0;
  let bestScore = -Infinity;

  for (let ci = 0; ci < paletteSize; ci++) {
    let minDirect = 765;
    for (const nb of direct) {
      const nci = assigned[nb];
      if (nci >= 0) {
        const d = PALETTE_DIST[ci][nci];
        if (d < minDirect) minDirect = d;
      }
    }
    let minNear = 765;
    for (const nb of near) {
      const nci = assigned[nb];
      if (nci >= 0) {
        const d = PALETTE_DIST[ci][nci];
        if (d < minNear) minNear = d;
      }
    }
    // Strongly avoid repeating or closely matching any tangent or nearby loop,
    // while preferring unused palette entries so smaller puzzles stay 100% unique.
    const unusedBonus = usage[ci] === 0 ? 55 : -usage[ci] * 14;
    const score = Math.min(minDirect, minNear * 0.9) + minDirect * 0.45 + unusedBonus + jitter[ci];
    if (score > bestScore) {
      bestScore = score;
      bestIdx = ci;
    }
  }
  return bestIdx;
};

// Assigns each connected arc loop a deterministic vivid RGB color that
// maximizes perceptual separation across tangent and neighboring loops.
export const colorArcLoops = (tiles: readonly TilingTile[], loops: readonly ArcLoop[], seed: number): RGB[] => {
  if (loops.length === 0) return [];
  const { direct, near } = buildLoopAdjacency(tiles, loops);
  const random = seededRandom((seed ^ 0x9e3779b9) >>> 0);
  const tie = loops.map(() => random());
  const order = loops
    .map((_, i) => i)
    .sort((a, b) => {
      const degDiff = direct[b].size + near[b].size - (direct[a].size + near[a].size);
      if (degDiff !== 0) return degDiff;
      const lenDiff = loops[b].arcs.length - loops[a].arcs.length;
      return lenDiff !== 0 ? lenDiff : tie[a] - tie[b];
    });

  const assigned = new Int16Array(loops.length).fill(-1);
  const usage = new Uint16Array(ARC_LOOP_PALETTE.length);

  for (const loopId of order) {
    const jitter = ARC_LOOP_PALETTE.map(() => random() * 14);
    const chosen = pickBestPaletteIndex(direct[loopId], near[loopId], assigned, usage, jitter);
    assigned[loopId] = chosen;
    usage[chosen]++;
  }

  return Array.from(assigned, ci => [...ARC_LOOP_PALETTE[ci]] as RGB);
};

// ---------------------------------------------------------------------
// Canvas painting & plugin descriptors
// ---------------------------------------------------------------------

const BG_COLOR = '#0b1120';
const KITE_SLATE_FILL = '#26344a';
const DART_SLATE_FILL = '#172133';
const LEAD_COLOR = 'rgba(7, 11, 20, 0.72)';
const ARC_CASING = 'rgba(8, 13, 24, 0.92)';

const RENDER_SCALE = 2;

const rgbToCss = ([r, g, b]: RGB): string => `rgb(${r}, ${g}, ${b})`;

const traceTile = (ctx: CanvasRenderingContext2D, tile: TilingTile) => {
  const [v0, v1, v2, v3] = tile.vertices;
  ctx.beginPath();
  ctx.moveTo(v0.x, v0.y);
  ctx.lineTo(v1.x, v1.y);
  ctx.lineTo(v2.x, v2.y);
  ctx.lineTo(v3.x, v3.y);
  ctx.closePath();
};

const strokeArcs = (ctx: CanvasRenderingContext2D, arcs: readonly CircularArc[], color: string, width: number) => {
  if (arcs.length === 0) return;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.beginPath();
  for (const a of arcs) {
    ctx.moveTo(a.center.x + a.radius * Math.cos(a.startAngle), a.center.y + a.radius * Math.sin(a.startAngle));
    ctx.arc(a.center.x, a.center.y, a.radius, a.startAngle, a.endAngle, a.anticlockwise);
  }
  ctx.stroke();
  ctx.restore();
};

export const makePenrosePicture = (
  style: PenrosePictureStyle,
  homes: readonly Tile[],
  seed: number,
  pixelScale = RENDER_SCALE
): Picture => {
  const canvas = document.createElement('canvas');
  if (homes.length === 0) {
    canvas.width = 1;
    canvas.height = 1;
    return { image: canvas, width: 1, height: 1 };
  }

  const box = boundsOf(homes);
  const scale = Math.max(RENDER_SCALE, Math.min(4, Math.ceil(pixelScale)));
  canvas.width = Math.max(1, Math.round(box.w * scale));
  canvas.height = Math.max(1, Math.round(box.h * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) return { image: canvas, width: canvas.width, height: canvas.height };

  // Align board coordinates to the exact rect drawJigsaw will map this canvas onto.
  const rect = coverRect(canvas.width, canvas.height, box);
  ctx.fillStyle = BG_COLOR;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  ctx.save();
  ctx.scale(canvas.width / rect.w, canvas.height / rect.h);
  ctx.translate(-rect.x, -rect.y);

  const tiles = pictureTiles(style, homes, seed);
  const longEdge = tiles[0]?.longEdge ?? 40;

  // 1. Calm dark slate stained-glass tiles (subtle kite/dart contrast + dark lead)
  ctx.strokeStyle = LEAD_COLOR;
  ctx.lineWidth = Math.max(0.8, longEdge * 0.034);
  ctx.lineJoin = 'round';
  for (const tile of tiles) {
    traceTile(ctx, tile);
    ctx.fillStyle = tile.type === 'kite' ? KITE_SLATE_FILL : DART_SLATE_FILL;
    ctx.fill();
    ctx.stroke();
  }

  // 2. Uniquely colored Conway circular matching-arc loops: paint dark casings
  // first so tangent arcs never cut each other, then colored ribbons (primary
  // arcs slightly bolder than secondary arcs).
  const loops = traceArcLoops(tiles);
  const loopColors = colorArcLoops(tiles, loops, seed);
  const primaryWidth = Math.max(2.0, longEdge * 0.095);
  const secondaryWidth = Math.max(1.5, longEdge * 0.072);
  const primaryCasing = primaryWidth + Math.max(1.8, longEdge * 0.075);
  const secondaryCasing = secondaryWidth + Math.max(1.6, longEdge * 0.068);

  const primaryArcs: CircularArc[] = [];
  const secondaryArcs: CircularArc[] = [];
  for (const loop of loops) {
    const target = loop.family === 'primary' ? primaryArcs : secondaryArcs;
    for (const ref of loop.arcs) target.push(ref.arc);
  }
  strokeArcs(ctx, secondaryArcs, ARC_CASING, secondaryCasing);
  strokeArcs(ctx, primaryArcs, ARC_CASING, primaryCasing);

  for (const family of ['secondary', 'primary'] as const) {
    const width = family === 'primary' ? primaryWidth : secondaryWidth;
    for (const loop of loops) {
      if (loop.family !== family) continue;
      strokeArcs(
        ctx,
        loop.arcs.map(r => r.arc),
        rgbToCss(loopColors[loop.id]),
        width
      );
    }
  }

  ctx.restore();
  return { image: canvas, width: canvas.width, height: canvas.height };
};

const penrosePlugin = <const Id extends PenrosePictureStyle>(id: Id, label: string): PicturePlugin<Id> => ({
  id,
  label,
  render: ({ homes, seed, pixelScale }) => makePenrosePicture(id, homes, seed, pixelScale)
});

export const PENROSE_PICTURE_PLUGINS = [
  penrosePlugin('subdivided', 'Penrose (Subdivided)'),
  penrosePlugin('matching', 'Penrose (Matching)'),
  penrosePlugin('independent', 'Penrose (Independent)')
] as const;
