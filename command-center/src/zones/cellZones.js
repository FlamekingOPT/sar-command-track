import * as turf from '@turf/turf';
import { handOverThinStrips, wallPoints } from './thinStrips.js';

// PROTOTYPE — the live build never runs this file. Production zone generation
// is grid.js; SearchDetail.jsx reaches this only in a VITE_ZONE_TEST=1 build
// (the test site). Do not enable it on the live site until it has been
// field-tested on the test version (Jack, 2026-11-15).
//
// Cell-based zone generation. Every earlier street-aware generator turned
// street LINES into block POLYGONS (turf.polygonize) and then merged blocks;
// gaps, overlaps, slivers and freeway-straddling zones all came from that one
// step. This generator never polygonizes streets:
//
//   1. tile the boundary with small hexagons
//   2. give each hexagon a search effort (street metres inside it + an
//      open-ground allowance)
//   3. cut the link between two neighbouring hexagons wherever a barrier line
//      (freeway, river) passes between their centres
//   4. cluster hexagons into compact, effort-balanced zones, one barrier-
//      separated compartment at a time
//   5. trace each cluster's outline, slide its corners onto the nearest
//      street so zone edges follow streets, and clip it to the boundary
//
// Zones are unions of disjoint hexagons, so they cannot overlap, and every
// hexagon belongs to exactly one zone, so there are no holes.

export const OPEN_GROUND_M_PER_M2 = 0.018; // same allowance zoneGenerator.js uses
export const CELLS_PER_ZONE = 60;
export const MIN_CELL_RADIUS_M = 15;
export const MAX_CELL_RADIUS_M = 150;
export const MAX_CELLS = 20000;
// A barrier-walled pocket holding less than this share of one zone's effort
// is folded into its neighbour rather than becoming a starved zone of its own
// (freeway medians, ramp gores).
export const MIN_COMPARTMENT_SHARE = 0.4;
const KMEANS_ITERATIONS = 80;
// Street snapping: a zone corner moves to the nearest street/barrier point
// within this many cell radii. Corners farther from any street stay put.
export const SNAP_RADIUS_CELLS = 1;
// Two zone edges that do not share a corner must stay this far apart after
// snapping; a snap that breaks this is undone.
const SNAP_MIN_GAP_M = 1.5;
// A corner this close to the straight line between its two neighbours is
// dropped (it adds nothing but an extra drag handle).
const SNAP_COLLINEAR_M = 0.75;
const SNAP_MAX_PASSES = 60;
// Border refinement (before snapping): a border link with no street between
// the two cells costs 1, one with a street costs this much (so borders still
// prefer to be short). Cells swap zones while that lowers the total cost.
const STREET_BORDER_COST = 0.15;
// A swap may not push a zone's effort outside this band around its target
// (unless it moves the zone back toward the band).
const REFINE_EFFORT_BAND = 0.08;
const REFINE_PASSES = 12;
// Moving borders onto streets shifts work between zones. The generator
// measures each finished zone, hands a strip of cells from a heavy zone to a
// lighter neighbour, and redraws — keeping the most even result.
const BALANCE_ROUNDS = 30;
const BALANCE_STALL = 6;          // rounds without improvement before stopping
const BALANCE_GOOD_ENOUGH = 1.1;  // max ÷ min effort at which it stops early
const BALANCE_MIN_GAP = 0.06;     // neighbours closer than this share of a fair load are left alone
// Main roads (lines with properties.major — primary/secondary streets). A
// team should not have to cross one inside its zone. When cells are grouped
// into zones, a cell on the far side of a main road counts as this many mean
// zone radii farther from the zone's centre — so a border settles on a main
// road whenever one runs near where an even split would put it, and zones
// stay evenly loaded (unlike freeways, main roads are not hard walls).
const MAJOR_CROSS_ZONE_RADII = 0.8;
const GEO_ITERATIONS = 30;
const MAJOR_TOLL_STEPS = [1, 0.6, 0.35, 0.2];
// How hard to hold zone borders to main roads, strongest first. Jack,
// 2026-12-12: zones may be up to 1.5 times uneven to keep borders on main
// roads. So the generator tries the strongest setting first and steps down
// until the finished zones are within the allowed spread (cellZones below).
//   toll      — main-road crossing toll, in mean zone radii
//   tolerance — how uneven the cell grouping may be before the toll is eased
//   leftover  — the part of a zone cut off from its bulk by a main road is
//               handed to the neighbour on its own side of the road when it
//               holds no more than this share of a fair load (zone notes
//               2026-12-12: "zone 42 should have stopped at Pico, no reason
//               for this small area above Pico")
//   low, high — a hand-over may not leave the giving zone below, or the
//               taking zone above, this band around a fair load
//   straighten — when two interlocking zones are split again by a straight
//               line (straightenPairs), both stay inside this band
export const MAIN_ROAD_PROFILES = [
  // Straight cuts along the street grid (gridCuts) instead of grouping cells
  // around centres. cutUneven: how uneven one cut may leave its two sides.
  // trade: whether blocks may be traded between zones afterwards to even the
  // load — that leaves steps in the borders, so the first two go without, and
  // the third trades only until the allowed spread is reached.
  // Main-road blocks first (roadBlocks): every area enclosed by main roads
  // gets a whole number of zones, so no zone has to cross one. Review
  // 2026-12-13: with straight cuts alone 71 of 100 zones had a main road
  // running through them ("still crossing major streets", zone note 4).
  { name: 'blocks', method: 'blocks', cutUneven: 1.12, trade: 'never', tolerance: 0.2, leftover: 0.3, low: 0.8, high: 1.2, straighten: [0.88, 1.12] },
  { name: 'blocks-traded', method: 'blocks', cutUneven: 1.12, trade: 'to-limit', tolerance: 0.2, leftover: 0.3, low: 0.8, high: 1.2, straighten: [0.88, 1.12] },
  // The same without telling primary roads from secondary ones (smallerRoads,
  // see roadBlocks): that can come out more even.
  { name: 'blocks-any', method: 'blocks', smallerRoads: false, cutUneven: 1.12, trade: 'never', tolerance: 0.2, leftover: 0.3, low: 0.8, high: 1.2, straighten: [0.88, 1.12] },
  { name: 'blocks-any-traded', method: 'blocks', smallerRoads: false, cutUneven: 1.12, trade: 'to-limit', tolerance: 0.2, leftover: 0.3, low: 0.8, high: 1.2, straighten: [0.88, 1.12] },
  { name: 'blocks-even', method: 'blocks', smallerRoads: false, bandShare: 0.72, cutUneven: 1.06, trade: 'never', tolerance: 0.2, leftover: 0.3, low: 0.8, high: 1.2, straighten: [0.9, 1.1] },
  { name: 'grid', method: 'grid', cutUneven: 1.12, trade: 'never', tolerance: 0.2, leftover: 0.3, low: 0.8, high: 1.2, straighten: [0.88, 1.12] },
  { name: 'grid-even', method: 'grid', cutUneven: 1.05, trade: 'never', tolerance: 0.2, leftover: 0.3, low: 0.8, high: 1.2, straighten: [0.9, 1.1] },
  { name: 'grid-traded', method: 'grid', cutUneven: 1.05, trade: 'to-limit', tolerance: 0.2, leftover: 0.3, low: 0.8, high: 1.2, straighten: [0.9, 1.1] },
  { name: 'hard', toll: 2.5, tolerance: 0.25, leftover: 0.5, low: 0.7, high: 1.3, straighten: [0.85, 1.15] },
  { name: 'firm', toll: 2.5, tolerance: 0.2, leftover: 0.4, low: 0.75, high: 1.25, straighten: [0.85, 1.15] },
  { name: 'medium', toll: 2.5, tolerance: 0.2, leftover: 0.3, low: 0.8, high: 1.2, straighten: [0.88, 1.12] },
  { name: 'gentle', toll: MAJOR_CROSS_ZONE_RADII, tolerance: 0.12, leftover: 0.3, low: 0.8, high: 1.2, straighten: [0.9, 1.1] },
  { name: 'even', toll: MAJOR_CROSS_ZONE_RADII, tolerance: 0.12, leftover: 0.3, low: 0.85, high: 1.15, straighten: [0.93, 1.07] },
];
// Jack, 2026-12-13: 1.7 (was 1.5) — square zones on the Beverly Hills flats
// came out 1.64 times uneven and were "best looking zones so far".
export const DEFAULT_MAX_SPREAD = 1.7;
const BLOCKS_ANY_EDGE = 0.9;
const NO_MAIN_ROADS = { name: 'off', low: 0.8, high: 1.2, straighten: [0.9, 1.1] };
// Slivers (zone notes 2026-12-12: "unnecessary sliver"): a part of a zone no
// more than two cells wide that sticks out of its bulk is handed to the
// neighbour it touches most, when it holds no more than this share of a fair load.
const SLIVER_SHARE = 0.3;
// Fine-tuning a border: a link on a main road costs this (an ordinary
// street: STREET_BORDER_COST), so borders slide onto main roads first.
const MAJOR_BORDER_COST = 0.03;
// Street paths: a metre along a main road or barrier counts as this much.
const MAJOR_ROUTE_WEIGHT = 0.6;
// Street paths: every turn costs this many cell radii of extra street, so a
// border stays on one street instead of stair-stepping block by block.
const TURN_PENALTY_CELLS = 2.5;
const TURN_ANGLE = Math.PI / 6;
// Shape floor: zone area ÷ area of the circle around its two farthest points
// (a square scores 0.64, a 1-by-3 strip 0.38). Evening out the workload may
// not push a zone below this, nor make an already thin zone thinner.
export const SHAPE_FLOOR = 0.36;

const SQRT3 = Math.sqrt(3);
// Edge i runs from vertex i to vertex i+1 (vertices at 0°, 60°, …); the
// neighbour across it lies at 30° + 60°·i: NE, N, NW, SW, S, SE.
const NEIGHBOR_EVEN = [[1, 0], [0, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
const NEIGHBOR_ODD = [[1, 1], [0, 1], [-1, 1], [-1, 0], [0, -1], [1, 0]];
// Hex vertices on an integer lattice (x in R/2 units, y in √3·R/2 units), so
// two cells sharing a corner compute the IDENTICAL key — no float matching.
const VERTEX_OFFSETS = [[2, 0], [1, 1], [-1, 1], [-2, 0], [-1, -1], [1, -1]];

function makeProjection(boundary) {
  const [west, south, east, north] = turf.bbox(boundary);
  const lng0 = (west + east) / 2;
  const lat0 = (south + north) / 2;
  const kx = 111320 * Math.cos((lat0 * Math.PI) / 180);
  const ky = 110574;
  return {
    toXY: ([lng, lat]) => [(lng - lng0) * kx, (lat - lat0) * ky],
    toLngLat: ([x, y]) => [x / kx + lng0, y / ky + lat0],
  };
}

function polygonsOf(feature) {
  const g = feature.geometry ?? feature;
  return g.type === 'MultiPolygon' ? g.coordinates : [g.coordinates];
}

function inRing(x, y, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function inPolygons(x, y, polys) {
  for (const rings of polys) {
    if (!inRing(x, y, rings[0])) continue;
    let inHole = false;
    for (let h = 1; h < rings.length; h++) if (inRing(x, y, rings[h])) { inHole = true; break; }
    if (!inHole) return true;
  }
  return false;
}

function segmentsCross(ax, ay, bx, by, cx, cy, dx, dy) {
  const d1 = (dx - cx) * (ay - cy) - (dy - cy) * (ax - cx);
  const d2 = (dx - cx) * (by - cy) - (dy - cy) * (bx - cx);
  const d3 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  const d4 = (bx - ax) * (dy - ay) - (by - ay) * (dx - ax);
  return ((d1 > 0) !== (d2 > 0)) && ((d3 > 0) !== (d4 > 0));
}

function lineCoords(line) {
  const g = line.geometry ?? line;
  return g.type === 'MultiLineString' ? g.coordinates : [g.coordinates];
}

// Sum-exact largest-remainder split with a floor of 1 per compartment.
function allocate(total, weights) {
  const n = weights.length;
  const sum = weights.reduce((s, w) => s + w, 0) || 1;
  const alloc = new Array(n).fill(1);
  let left = total - n;
  if (left <= 0) return alloc;
  const raw = weights.map(w => (w / sum) * total);
  const extra = raw.map(r => Math.max(0, Math.floor(r) - 1));
  let used = extra.reduce((s, e) => s + e, 0);
  if (used > left) { // floors over-spent: trim from the smallest remainders
    const order = extra.map((e, i) => i).sort((a, b) => raw[a] - raw[b]);
    for (const i of order) { while (extra[i] > 0 && used > left) { extra[i]--; used--; } }
  }
  for (let i = 0; i < n; i++) alloc[i] += extra[i];
  left -= used;
  const order = raw.map((r, i) => i).sort((a, b) => (raw[b] - alloc[b]) - (raw[a] - alloc[a]));
  for (let k = 0; left > 0; k = (k + 1) % n) { alloc[order[k]]++; left--; }
  return alloc;
}

/**
 * @param boundary  GeoJSON Polygon/MultiPolygon Feature
 * @param zoneCount requested number of zones
 * @param streetLines  LineString features — every street that counts as search effort
 * @param barrierLines LineString features zones must not straddle (freeways, rivers)
 * @param snapToStreets move zone corners onto nearby streets (default on)
 * @returns {{ zones: Feature[], stats: object }}
 */
// Zones for one boundary. `mainRoads` is the workload spread (heaviest zone ÷
// lightest) allowed in exchange for keeping borders on main roads: a number,
// 'balanced' (1.7), 'strict' (2) or 'off' (main roads ignored).
export function cellZones(boundary, zoneCount, options = {}) {
  // `shape`: 'square' tries main-road blocks, then straight cuts along the
  // street grid; 'grid' only the straight cuts (square zones everywhere, but
  // main roads off the grid end up inside zones); 'roads' groups blocks
  // around centres and holds borders to main roads (zones can interlock).
  const { mainRoads = 'balanced', snapToStreets = true, shape = 'square' } = options;
  // Last step, on the outlines: strips narrower than a block (too thin for
  // the cell grid to see) go to the zone they run alongside — never across
  // a barrier or a main road.
  const finish = run => {
    const { streetLines = [], barrierLines = [] } = options;
    if (!snapToStreets || !streetLines.length) return run;
    const walls = wallPoints([...barrierLines, ...(mainRoads === 'off' ? [] : streetLines.filter(l => l.properties && l.properties.major))]);
    for (let pass = 0; pass < 2; pass++) {
      const moved = handOverThinStrips(run.zones, { walls });
      run.stats.thinStripsHandedOver += moved;
      if (!moved) break;
    }
    return run;
  };
  if (mainRoads === 'off') return finish(buildZones(boundary, zoneCount, options, NO_MAIN_ROADS));
  const maxSpread = typeof mainRoads === 'number' ? mainRoads : mainRoads === 'strict' ? 2 : DEFAULT_MAX_SPREAD;
  // Without street snapping there is nothing to trade off: one gentle run.
  // `onlyProfile` (zone lab): run just the named setting, whatever spread it gives.
  const profiles = options.onlyProfile ? MAIN_ROAD_PROFILES.filter(p => p.name === options.onlyProfile)
    : !snapToStreets ? MAIN_ROAD_PROFILES.slice(-1)
    : shape === 'roads' ? MAIN_ROAD_PROFILES.filter(p => !p.method)
    : shape === 'grid' ? MAIN_ROAD_PROFILES.filter(p => p.method !== 'blocks') : MAIN_ROAD_PROFILES;
  // The first setting whose zones come out within the spread wins — except
  // that main-road blocks are checked against the first of the other
  // settings that also holds, and the one leaving less main road inside
  // zones is kept (blocks lose where freeways already cut the area up).
  // Blocks are tried both ways (smallerRoads on and off); primary road inside
  // a zone counts double. Giving way across the smaller road is what the
  // zone notes asked for, so it is kept unless the other way is clearly
  // better (BLOCKS_ANY_EDGE) — a near-tie must not flip on a few streets.
  const cost = run => run.stats.majorInsideM + (run.stats.primaryInsideM ?? 0);
  const familyOf = p => (p.method !== 'blocks' ? null : p.smallerRoads === false ? 'any' : 'smaller');
  const done = new Set();
  let best = null, byBlocks = null, smaller = null, any = null, tried = 0;
  for (let t = 0; t < profiles.length; t++) {
    const family = familyOf(profiles[t]);
    if (family && done.has(family)) continue;
    const run = buildZones(boundary, zoneCount, options, { ...profiles[t], maxSpread });
    tried++;
    run.stats.mainRoadProfile = profiles[t].name;
    run.stats.maxSpreadAllowed = maxSpread;
    if (run.stats.effortSpread <= maxSpread) {
      if (family) {
        done.add(family);
        if (family === 'smaller') smaller = run; else any = run;
        byBlocks = any && (!smaller || cost(any) < BLOCKS_ANY_EDGE * cost(smaller)) ? any : smaller;
        continue;
      }
      // Against the other settings every block run counts, not only the preferred one.
      const blocksRun = byBlocks && cost(byBlocks) > cost(run) && any && cost(any) <= cost(run) ? any : byBlocks;
      best = blocksRun && cost(blocksRun) <= cost(run) ? blocksRun : run;
      best.stats.profilesTried = tried;
      return finish(best);
    }
    if (!best || run.stats.effortSpread < best.stats.effortSpread) best = run;
  }
  if (byBlocks) best = byBlocks;
  best.stats.profilesTried = tried;
  return finish(best);
}

function buildZones(boundary, zoneCount, {
  streetLines = [], barrierLines = [], cellsPerZone = CELLS_PER_ZONE, snapToStreets = true,
}, profile) {
  const count = Math.max(1, Math.floor(zoneCount));
  const unevenTolerance = profile.tolerance;
  const isMajor = line => unevenTolerance !== undefined && !!(line.properties && line.properties.major);
  const { toXY, toLngLat } = makeProjection(boundary);
  const polys = polygonsOf(boundary).map(rings => rings.map(ring => ring.map(toXY)));
  const areaM2 = turf.area(boundary);

  // ---- 1. hex grid -------------------------------------------------------
  let R = Math.sqrt(areaM2 / (count * cellsPerZone) / (1.5 * SQRT3));
  R = Math.min(MAX_CELL_RADIUS_M, Math.max(MIN_CELL_RADIUS_M, R));
  const minRForCap = Math.sqrt(areaM2 / MAX_CELLS / (1.5 * SQRT3));
  if (R < minRForCap) R = minRForCap;
  const cellArea = 1.5 * SQRT3 * R * R;

  const centerOf = (q, r) => [1.5 * R * q, SQRT3 * R * (r + 0.5 * (q & 1))];
  const cellAt = (x, y) => {
    const q0 = Math.round(x / (1.5 * R));
    let best = null;
    let bestD = Infinity;
    for (let q = q0 - 1; q <= q0 + 1; q++) {
      const r0 = Math.round(y / (SQRT3 * R) - 0.5 * (q & 1));
      for (let r = r0 - 1; r <= r0 + 1; r++) {
        const [cx, cy] = centerOf(q, r);
        const d = (cx - x) ** 2 + (cy - y) ** 2;
        if (d < bestD) { bestD = d; best = [q, r]; }
      }
    }
    return best;
  };

  const index = new Map(); // "q,r" -> cell index
  const cells = [];        // { q, r, x, y, inside (0..1), effort, zone }
  const addCell = (q, r) => {
    const key = `${q},${r}`;
    if (index.has(key)) return;
    const [x, y] = centerOf(q, r);
    let hits = inPolygons(x, y, polys) ? 1 : 0;
    for (let i = 0; i < 6; i++) {
      const a = (Math.PI / 3) * i;
      if (inPolygons(x + R * Math.cos(a), y + R * Math.sin(a), polys)) hits++;
    }
    index.set(key, cells.length);
    cells.push({ q, r, x, y, inside: hits / 7, effort: 0, zone: -1 });
  };

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const rings of polys) for (const [x, y] of rings[0]) {
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
  }
  const q0 = Math.floor(minX / (1.5 * R)) - 1, q1 = Math.ceil(maxX / (1.5 * R)) + 1;
  const r0 = Math.floor(minY / (SQRT3 * R)) - 2, r1 = Math.ceil(maxY / (SQRT3 * R)) + 1;
  for (let q = q0; q <= q1; q++) {
    for (let r = r0; r <= r1; r++) {
      const [x, y] = centerOf(q, r);
      let touches = inPolygons(x, y, polys);
      for (let i = 0; i < 6 && !touches; i++) {
        const a = (Math.PI / 3) * i;
        touches = inPolygons(x + R * Math.cos(a), y + R * Math.sin(a), polys);
      }
      if (touches) addCell(q, r);
    }
  }
  // A boundary spike thinner than one hexagon can slip between every centre
  // and corner; walking the outline itself guarantees those are covered too.
  for (const rings of polys) for (const ring of rings) {
    for (let i = 0; i + 1 < ring.length; i++) {
      const [ax, ay] = ring[i], [bx, by] = ring[i + 1];
      const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / (R / 2)));
      for (let s = 0; s <= steps; s++) {
        const [q, r] = cellAt(ax + ((bx - ax) * s) / steps, ay + ((by - ay) * s) / steps);
        addCell(q, r);
      }
    }
  }
  const n = cells.length;

  // ---- 2. effort ---------------------------------------------------------
  for (const c of cells) c.effort = OPEN_GROUND_M_PER_M2 * cellArea * Math.max(c.inside, 1 / 7);
  const step = Math.max(5, R / 3);
  const samples = []; // x, y, metres, cell index — one per short piece of street
  for (const line of streetLines) {
    for (const coords of lineCoords(line)) {
      for (let i = 0; i + 1 < coords.length; i++) {
        const [ax, ay] = toXY(coords[i]), [bx, by] = toXY(coords[i + 1]);
        const len = Math.hypot(bx - ax, by - ay);
        if (!len) continue;
        const parts = Math.max(1, Math.round(len / step));
        for (let s = 0; s < parts; s++) {
          const t = (s + 0.5) / parts;
          const x = ax + (bx - ax) * t, y = ay + (by - ay) * t;
          if (x < minX - R || x > maxX + R || y < minY - R || y > maxY + R) continue;
          if (!inPolygons(x, y, polys)) continue;
          const [q, r] = cellAt(x, y);
          const ci = index.get(`${q},${r}`);
          if (ci !== undefined) { cells[ci].effort += len / parts; samples.push(x, y, len / parts, ci); }
        }
      }
    }
  }

  // ---- 3. adjacency, with barrier-crossing links cut -----------------------
  const nb = new Int32Array(n * 6).fill(-1);
  for (let i = 0; i < n; i++) {
    const { q, r } = cells[i];
    const offs = q & 1 ? NEIGHBOR_ODD : NEIGHBOR_EVEN;
    for (let d = 0; d < 6; d++) {
      const j = index.get(`${q + offs[d][0]},${r + offs[d][1]}`);
      if (j !== undefined) nb[i * 6 + d] = j;
    }
  }
  const blocked = new Uint8Array(n * 6);
  const B = 3 * R;
  const buckets = new Map();
  for (const line of barrierLines) {
    for (const coords of lineCoords(line)) {
      for (let i = 0; i + 1 < coords.length; i++) {
        const [ax, ay] = toXY(coords[i]), [bx, by] = toXY(coords[i + 1]);
        if (Math.max(ax, bx) < minX - B || Math.min(ax, bx) > maxX + B
          || Math.max(ay, by) < minY - B || Math.min(ay, by) > maxY + B) continue;
        const seg = [ax, ay, bx, by];
        const gx0 = Math.floor(Math.min(ax, bx) / B), gx1 = Math.floor(Math.max(ax, bx) / B);
        const gy0 = Math.floor(Math.min(ay, by) / B), gy1 = Math.floor(Math.max(ay, by) / B);
        for (let gx = gx0; gx <= gx1; gx++) for (let gy = gy0; gy <= gy1; gy++) {
          const key = `${gx},${gy}`;
          let list = buckets.get(key);
          if (!list) buckets.set(key, (list = []));
          list.push(seg);
        }
      }
    }
  }
  let cutLinks = 0;
  if (buckets.size) {
    for (let i = 0; i < n; i++) {
      for (let d = 0; d < 3; d++) { // each undirected link once (d and d+3 are opposites)
        const j = nb[i * 6 + d];
        if (j < 0) continue;
        const a = cells[i], b = cells[j];
        const gx0 = Math.floor(Math.min(a.x, b.x) / B), gx1 = Math.floor(Math.max(a.x, b.x) / B);
        const gy0 = Math.floor(Math.min(a.y, b.y) / B), gy1 = Math.floor(Math.max(a.y, b.y) / B);
        let cut = false;
        for (let gx = gx0; gx <= gx1 && !cut; gx++) for (let gy = gy0; gy <= gy1 && !cut; gy++) {
          const list = buckets.get(`${gx},${gy}`);
          if (!list) continue;
          for (const s of list) {
            if (segmentsCross(a.x, a.y, b.x, b.y, s[0], s[1], s[2], s[3])) { cut = true; break; }
          }
        }
        if (cut) { blocked[i * 6 + d] = 1; blocked[j * 6 + d + 3] = 1; cutLinks++; }
      }
    }
  }

  // Links with a street (or barrier) running between the two cell centres:
  // the places a zone border can sit on a street.
  const streetLink = new Uint8Array(n * 6);
  const majorLink = new Uint8Array(n * 6); // a main road runs between the two cells
  // Which way the streets between the two cells run: one bit per 15° of
  // direction (gridCuts: a cut is only on a street that runs along it).
  const linkDirs = new Uint16Array(n * 6);
  const majorRank = new Uint8Array(n * 6); // how big that main road is: 2 primary, 1 secondary, 0 none
  const snapSegs = []; // every street + barrier segment near the boundary, in metres
  if (snapToStreets) {
    const sb = new Map();
    const barrierSet = new Set(barrierLines);
    for (const line of [...streetLines, ...barrierLines]) {
      const major = isMajor(line);
      const weight = major || barrierSet.has(line) ? MAJOR_ROUTE_WEIGHT : 1;
      for (const coords of lineCoords(line)) {
        for (let i = 0; i + 1 < coords.length; i++) {
          const [ax, ay] = toXY(coords[i]), [bx, by] = toXY(coords[i + 1]);
          if (Math.max(ax, bx) < minX - B || Math.min(ax, bx) > maxX + B
            || Math.max(ay, by) < minY - B || Math.min(ay, by) > maxY + B) continue;
          const seg = [ax, ay, bx, by, weight, major ? (line.properties.rank === 2 ? 2 : 1) : 0];
          snapSegs.push(seg);
          const gx0 = Math.floor(Math.min(ax, bx) / B), gx1 = Math.floor(Math.max(ax, bx) / B);
          const gy0 = Math.floor(Math.min(ay, by) / B), gy1 = Math.floor(Math.max(ay, by) / B);
          for (let gx = gx0; gx <= gx1; gx++) for (let gy = gy0; gy <= gy1; gy++) {
            const key = `${gx},${gy}`;
            let list = sb.get(key);
            if (!list) sb.set(key, (list = []));
            list.push(seg);
          }
        }
      }
    }
    for (let i = 0; i < n && sb.size; i++) {
      for (let d = 0; d < 3; d++) {
        const j = nb[i * 6 + d];
        if (j < 0) continue;
        const a = cells[i], b = cells[j];
        const gx0 = Math.floor(Math.min(a.x, b.x) / B), gx1 = Math.floor(Math.max(a.x, b.x) / B);
        const gy0 = Math.floor(Math.min(a.y, b.y) / B), gy1 = Math.floor(Math.max(a.y, b.y) / B);
        let hit = false, big = 0, dirs = 0;
        for (let gx = gx0; gx <= gx1; gx++) for (let gy = gy0; gy <= gy1; gy++) {
          const list = sb.get(`${gx},${gy}`);
          if (!list) continue;
          for (const sg of list) {
            if (!segmentsCross(a.x, a.y, b.x, b.y, sg[0], sg[1], sg[2], sg[3])) continue;
            hit = true;
            if (sg[5] > big) big = sg[5];
            dirs |= 1 << dirBin(Math.atan2(sg[3] - sg[1], sg[2] - sg[0]));
          }
        }
        linkDirs[i * 6 + d] = dirs; linkDirs[j * 6 + d + 3] = dirs;
        if (hit) { streetLink[i * 6 + d] = 1; streetLink[j * 6 + d + 3] = 1; }
        if (big) { majorLink[i * 6 + d] = 1; majorLink[j * 6 + d + 3] = 1; majorRank[i * 6 + d] = big; majorRank[j * 6 + d + 3] = big; }
      }
    }
  }

  const majorLinkAll = majorLink.slice(); // for the scorecard: roadBlocks may stop counting some
  // ---- 4. compartments ----------------------------------------------------
  const comp = new Int32Array(n).fill(-1);
  let compCount = 0;
  for (let s = 0; s < n; s++) {
    if (comp[s] >= 0) continue;
    const stack = [s];
    comp[s] = compCount;
    while (stack.length) {
      const i = stack.pop();
      for (let d = 0; d < 6; d++) {
        const j = nb[i * 6 + d];
        if (j >= 0 && !blocked[i * 6 + d] && comp[j] < 0) { comp[j] = compCount; stack.push(j); }
      }
    }
    compCount++;
  }
  const totalEffort = cells.reduce((s, c) => s + c.effort, 0);
  const fairShare = totalEffort / count;
  let mergedAcrossBarrier = 0;
  for (;;) {
    const effort = new Map();
    for (let i = 0; i < n; i++) effort.set(comp[i], (effort.get(comp[i]) ?? 0) + cells[i].effort);
    if (effort.size <= 1) break;
    const ids = [...effort.keys()].sort((a, b) => effort.get(a) - effort.get(b));
    const tooMany = effort.size > count;
    let merged = false;
    for (const id of ids) {
      if (!tooMany && effort.get(id) >= MIN_COMPARTMENT_SHARE * fairShare) break;
      const contact = new Map(); // neighbouring compartment -> shared link count
      for (let i = 0; i < n; i++) {
        if (comp[i] !== id) continue;
        for (let d = 0; d < 6; d++) {
          const j = nb[i * 6 + d];
          if (j >= 0 && comp[j] !== id) contact.set(comp[j], (contact.get(comp[j]) ?? 0) + 1);
        }
      }
      if (!contact.size) continue; // a true island: stays its own compartment
      const into = [...contact.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0];
      for (let i = 0; i < n; i++) {
        if (comp[i] !== id) continue;
        for (let d = 0; d < 6; d++) {
          const j = nb[i * 6 + d];
          if (j >= 0 && comp[j] === into) { blocked[i * 6 + d] = 0; blocked[j * 6 + ((d + 3) % 6)] = 0; }
        }
      }
      for (let i = 0; i < n; i++) if (comp[i] === id) comp[i] = into;
      mergedAcrossBarrier++;
      merged = true;
      break;
    }
    if (!merged) break;
  }
  const members = new Map();
  for (let i = 0; i < n; i++) {
    if (!members.has(comp[i])) members.set(comp[i], []);
    members.get(comp[i]).push(i);
  }
  const compList = [...members.values()];
  const compEffort = compList.map(list => list.reduce((s, i) => s + cells[i].effort, 0));
  const alloc = allocate(Math.max(count, compList.length), compEffort);

  // ---- 5. balanced clustering per compartment -----------------------------
  // The cell each street segment's middle lies in (-1: none), for gridCuts.
  const segCell = Int32Array.from(snapSegs, g => { const [q, r] = cellAt((g[0] + g[2]) / 2, (g[1] + g[3]) / 2); return index.get(`${q},${r}`) ?? -1; });
  let zoneTotal = 0;
  const zoneTarget = []; // fair effort share of each zone within its compartment
  const blockStats = { blocks: 0, merged: 0 };
  compList.forEach((list, ci) => {
    const k = Math.min(alloc[ci], list.length);
    let targets = new Array(k).fill(compEffort[ci] / k);
    const gridCtx = { nb, blocked, streetLink, majorLink, majorRank, linkDirs, segs: snapSegs, segCell, cellArea, uneven: profile.cutUneven };
    let byBlocks = null;
    if (k > 1 && profile.method === 'blocks' && snapToStreets && snapSegs.length) {
      byBlocks = roadBlocks(list, cells, k, gridCtx, { spread: profile.maxSpread, bandShare: profile.bandShare, smallerRoads: profile.smallerRoads });
      targets = byBlocks.targets;
      blockStats.blocks += byBlocks.blocks; blockStats.merged += byBlocks.merged;
    }
    zoneTarget.push(...targets);
    const labels = k <= 1 ? new Int32Array(list.length)
      : byBlocks ? byBlocks.labels
      : profile.method === 'grid' && snapToStreets && snapSegs.length
        ? gridCuts(list, cells, k, gridCtx)
        : clusterBalanced(list, cells, k, targets, cellArea, { nb, blocked, majorLink, R, unevenTolerance, tollRadii: profile.toll });
    list.forEach((i, m) => { cells[i].zone = zoneTotal + labels[m]; });
    zoneTotal += targets.length;
  });
  repairContiguity(cells, nb, blocked);
  // Zones cut inside one block share its load evenly again (a straight cut
  // through an L-shaped block leaves pieces that repairContiguity moved).
  if (blockStats.blocks && evenOutCells(cells, nb, blocked, majorLink, zoneTarget)) repairContiguity(cells, nb, blocked);
  let refineMoves = 0;
  if (snapToStreets && snapSegs.length) {
    refineMoves = refineBordersToStreets(cells, nb, blocked, streetLink, majorLink, zoneTarget);
    if (refineMoves) repairContiguity(cells, nb, blocked);
  }
  const tidy = { leftovers: 0, slivers: 0 };
  // Blocks give zones unequal targets already; tabs are judged against the fair load itself.
  const fairTarget = zoneTarget.map(() => fairShare);
  if (snapToStreets && snapSegs.length) {
    for (let pass = 0; pass < 3; pass++) {
      // Blocks method: main roads inside a joined block no longer count as
      // walls (majorLink), but a small piece of a zone across one still reads
      // as a tab stuck on the zone (zone review 2026-12-13: "bad shapes").
      // Judge leftovers there by every main road, with more room for unevenness.
      const a = !profile.leftover ? 0
        : blockStats.blocks ? handOverLeftovers(cells, nb, blocked, majorLinkAll, fairTarget, BLOCK_LEFTOVER_SHARE, BLOCK_LEFTOVER_BAND)
        : handOverLeftovers(cells, nb, blocked, majorLink, zoneTarget, profile.leftover, profile);
      // (Lab, 2026-12-13: also handing over block-wide lobes, width 2, put
      // more main road inside zones and did not make zones squarer.)
      const b = handOverSlivers(cells, nb, blocked, majorLink, zoneTarget, SLIVER_SHARE, profile);
      tidy.leftovers += a; tidy.slivers += b;
      if (!a && !b) break;
      repairContiguity(cells, nb, blocked);
    }
    // Hand-overs leave some zones light and others heavy: even that out again
    // across ordinary streets, then tidy the borders that moved.
    if (tidy.leftovers || tidy.slivers) {
      tidy.evenedCells = evenOutCells(cells, nb, blocked, majorLink, zoneTarget);
      repairContiguity(cells, nb, blocked);
      if (refineBordersToStreets(cells, nb, blocked, streetLink, majorLink, zoneTarget)) repairContiguity(cells, nb, blocked);
    }
    // Straight borders: two zones that interlock are split again by one
    // straight line along the street grid.
    if (profile.straighten) {
      tidy.straightened = straightenPairs(cells, nb, blocked, streetLink, majorLink, zoneTarget, profile.straighten, streetGridAngle(snapSegs), snapSegs, segCell, linkDirs);
      if (tidy.straightened) repairContiguity(cells, nb, blocked);
    }
  }
  const openGround = cells.map(c => OPEN_GROUND_M_PER_M2 * cellArea * Math.max(c.inside, 1 / 7));

  // The search boundary, for running borders straight out to it (snapCorners).
  const ringEdges = [];
  for (const rings of polys) for (const ring of rings) {
    for (let i = 0; i + 1 < ring.length; i++) ringEdges.push([ring[i][0], ring[i][1], ring[i + 1][0], ring[i + 1][1]]);
  }
  const searchEdge = {
    inside: (x, y) => inPolygons(x, y, polys),
    // Distance along the ray from (x, y) in direction (dx, dy) to the boundary, or null.
    exit: (x, y, dx, dy) => {
      let best = null;
      for (const [ax, ay, bx, by] of ringEdges) {
        const ex = bx - ax, ey = by - ay;
        const den = dx * ey - dy * ex;
        if (Math.abs(den) < 1e-12) continue;
        const t = ((ax - x) * ey - (ay - y) * ex) / den;
        const u = ((ax - x) * dy - (ay - y) * dx) / den;
        if (t > 1e-6 && u >= 0 && u <= 1 && (best === null || t < best)) best = t;
      }
      return best;
    },
    nearest: (x, y) => {
      let best = null, bd = Infinity;
      for (const [ax, ay, bx, by] of ringEdges) {
        const c = closestOnSegment(x, y, ax, ay, bx, by);
        if (c[2] < bd) { bd = c[2]; best = c; }
      }
      return best;
    },
    crosses: (a, b) => ringEdges.some(e => segmentsCross(a[0], a[1], b[0], b[1], e[0], e[1], e[2], e[3])),
  };

  // ---- 6. outlines ---------------------------------------------------------
  const outline = () => {
    const byZone = new Map();
    for (let i = 0; i < n; i++) {
      if (!byZone.has(cells[i].zone)) byZone.set(cells[i].zone, []);
      byZone.get(cells[i].zone).push(i);
    }
    // Corners live on a shared integer lattice, so one position per corner key
    // moves every zone that uses it: snapping cannot open a gap or an overlap
    // between neighbours as long as no two edges end up crossing.
    const graph = { pos: new Map(), adj: new Map(), outer: new Set(), across: new Map() };
    const traced = [...byZone.entries()].map(([id, list]) => ({ id, list, rings: traceRings(list, cells, index, R, graph) }));
    let snap = { place: null, via: null, snapped: 0, undone: 0, dropped: 0, routed: 0 };
    if (snapToStreets && snapSegs.length) snap = snapCorners(graph, snapSegs, SNAP_RADIUS_CELLS * R, R, searchEdge);
    const zones = [], ids = [];
    for (const { id, list, rings } of traced) {
      const geometry = ringsToGeometry(rings, graph.pos, snap.place, snap.via, toLngLat);
      if (!geometry) continue;
      let clipped = null;
      try { clipped = turf.intersect(turf.feature(geometry), boundary); } catch { clipped = null; }
      if (!clipped || turf.area(clipped) < 1) continue;
      clipped.properties = { effort: 0, cells: list.length };
      zones.push(clipped);
      ids.push(id);
    }
    const reattached = reattachFragments(zones);
    const run = {
      zones, ids,
      cellZone: Int32Array.from(cells, c => c.zone),
      stats: {
        corners: graph.pos.size,
        snappedCorners: snap.snapped,
        snapsUndone: snap.undone,
        droppedCorners: snap.dropped,
        routedEdges: snap.routed,
        runOuts: snap.runOuts ?? 0,
        reattachedFragments: reattached,
      },
      offStreetM: snap.offStreetM ?? 0,
    };
    run.effort = measure(run);
    run.shape = run.zones.map(z => shapeScore(z, toXY));
    return run;
  };
  // True when `next` leaves some zone thinner than the shape floor and thinner
  // than it was in `cur`.
  const thinner = (next, cur) => {
    const before = new Map(cur.ids.map((id, zi) => [id, cur.shape[zi]]));
    return next.shape.some((v, zi) => v < SHAPE_FLOOR && v < (before.get(next.ids[zi]) ?? Infinity) * 0.98);
  };

  // Effort inside each finished zone outline: street metres plus the open-
  // ground allowance of the cells whose centre it holds.
  const measure = run => {
    const shapes = run.zones.map(z => {
      const p = polygonsOf(z).map(rings => rings.map(ring => ring.map(toXY)));
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const rings of p) for (const [x, y] of rings[0]) {
        if (x < x0) x0 = x; if (x > x1) x1 = x;
        if (y < y0) y0 = y; if (y > y1) y1 = y;
      }
      return { p, x0, y0, x1, y1 };
    });
    const slot = new Map(run.ids.map((id, zi) => [id, zi]));
    const holds = (zi, x, y) => {
      const sh = shapes[zi];
      return x >= sh.x0 && x <= sh.x1 && y >= sh.y0 && y <= sh.y1 && inPolygons(x, y, sh.p);
    };
    const find = (x, y, ci) => {
      const home = slot.get(run.cellZone[ci]);
      if (home !== undefined && holds(home, x, y)) return home;
      for (let zi = 0; zi < shapes.length; zi++) if (zi !== home && holds(zi, x, y)) return zi;
      return home ?? -1;
    };
    const effort = new Float64Array(run.zones.length);
    for (let t = 0; t < samples.length; t += 4) {
      const zi = find(samples[t], samples[t + 1], samples[t + 3]);
      if (zi >= 0) effort[zi] += samples[t + 2];
    }
    for (let i = 0; i < n; i++) {
      const zi = find(cells[i].x, cells[i].y, i);
      if (zi >= 0) effort[zi] += openGround[i];
    }
    return effort;
  };
  const spreadOf = effort => {
    let lo = Infinity, hi = 0;
    for (const e of effort) { if (e < lo) lo = e; if (e > hi) hi = e; }
    return lo > 0 ? hi / lo : Infinity;
  };
  const unevenness = effort => {
    const mean = effort.reduce((t, e) => t + e, 0) / effort.length;
    return effort.reduce((t, e) => t + (e - mean) ** 2, 0);
  };

  // ---- 7. even out the workload --------------------------------------------
  let best = outline();
  let balanceRounds = 0;
  if (snapToStreets && snapSegs.length && best.zones.length > 1) {
    let cur = best;
    let stall = 0;
    const offStreetLimit = best.offStreetM * 1.1 + 2 * R;
    const tabu = new Set();
    // Several pairs of zones trade at once until a round goes wrong; after
    // that one pair at a time, so a bad trade is not blamed on good ones.
    let single = false;
    while (balanceRounds < (profile.trade === 'to-limit' ? 2 * BALANCE_ROUNDS : BALANCE_ROUNDS) && stall < BALANCE_STALL && profile.trade !== 'never'
      && spreadOf(best.effort) > (profile.trade === 'to-limit' ? 0.97 * profile.maxSpread : BALANCE_GOOD_ENOUGH)) {
      const effortOf = new Map(cur.ids.map((id, zi) => [id, cur.effort[zi]]));
      const fair = cur.effort.reduce((t, e) => t + e, 0) / cur.effort.length;
      const size = new Map();
      for (const c of cells) size.set(c.zone, (size.get(c.zone) ?? 0) + 1);
      // Cells of a heavier zone that touch a lighter one, per pair of zones.
      const pairs = new Map();
      for (let i = 0; i < n; i++) {
        const A = cells[i].zone;
        const eA = effortOf.get(A);
        if (eA === undefined) continue;
        const seen = [];
        for (let d = 0; d < 6; d++) {
          const j = nb[i * 6 + d];
          // …nor across a main road: that border is where it should be.
          if (j < 0 || blocked[i * 6 + d] || majorLink[i * 6 + d]) continue;
          const Bz = cells[j].zone;
          if (Bz === A || seen.includes(Bz)) continue;
          const eB = effortOf.get(Bz);
          if (eB === undefined || eA - eB < BALANCE_MIN_GAP * fair) continue;
          seen.push(Bz);
          const key = `${A}|${Bz}`;
          if (tabu.has(key)) continue;
          if (!pairs.has(key)) pairs.set(key, { A, B: Bz, gap: eA - eB, list: [] });
          pairs.get(key).list.push(i);
        }
      }
      const order = [...pairs.values()].sort((p, q) => q.gap - p.gap || p.A - q.A || p.B - q.B);
      const busy = new Set();
      const tried = [];
      let movedCells = 0;
      for (const p of order) {
        if (busy.has(p.A) || busy.has(p.B)) continue;
        let budget = p.gap / 2, taken = 0;
        for (const i of p.list) {
          if (size.get(p.A) - taken <= 3) break;
          if (cells[i].effort > budget) continue;
          budget -= cells[i].effort;
          cells[i].zone = p.B;
          taken++;
        }
        if (!taken) continue;
        movedCells += taken;
        busy.add(p.A); busy.add(p.B);
        tried.push(`${p.A}|${p.B}`);
        if (single) break;
      }
      if (!movedCells) break;
      repairContiguity(cells, nb, blocked);
      const next = outline();
      balanceRounds++;
      // Balance never buys itself with border pulled off the streets.
      // …nor with a zone squeezed into a strip.
      const worse = next.zones.length < cur.zones.length || next.offStreetM > offStreetLimit
        || unevenness(next.effort) > unevenness(cur.effort) * 1.0001 || thinner(next, cur);
      if (worse) {
        for (let i = 0; i < n; i++) cells[i].zone = cur.cellZone[i];
        if (single || tried.length === 1) { for (const key of tried) tabu.add(key); stall++; }
        single = true;
        continue;
      }
      cur = next;
      if (cur.zones.length >= best.zones.length && unevenness(cur.effort) < unevenness(best.effort) * 0.9999) { best = cur; stall = 0; }
      else if (unevenness(cur.effort) > unevenness(best.effort) * 1.0001) stall++;
    }
  }
  const zones = best.zones;
  zones.forEach((z, zi) => { z.properties.effort = Math.round(best.effort[zi]); });
  const multipart = zones.filter(z => z.geometry.type === 'MultiPolygon').length;
  // Scorecard. Main road left inside zones: every same-zone pair of cells
  // with a main road between them stands for about one cell radius of road.
  const majorIn = new Map();
  let primaryIn = 0; // the part of it that is primary road
  for (let i = 0; i < n; i++) {
    for (let d = 0; d < 3; d++) {
      const j = nb[i * 6 + d];
      if (j < 0 || !majorLinkAll[i * 6 + d] || best.cellZone[i] !== best.cellZone[j]) continue;
      majorIn.set(best.cellZone[i], (majorIn.get(best.cellZone[i]) ?? 0) + R);
      if (majorRank[i * 6 + d] > 1) primaryIn += R;
    }
  }
  const shapes = [...best.shape].sort((a, b) => a - b);
  const turnCount = zones.reduce((t, z) => t + countTurns(z, toXY), 0);

  return {
    zones,
    stats: {
      cellRadiusM: Math.round(R * 10) / 10,
      cells: n,
      compartments: compList.length,
      cutLinks,
      mergedAcrossBarrier,
      leftoversHandedOver: tidy.leftovers,
      sliversHandedOver: tidy.slivers,
      bordersStraightened: tidy.straightened ?? 0,
      mainRoadBlocks: blockStats.blocks,
      mainRoadBlocksMerged: blockStats.merged,
      thinStripsHandedOver: 0,
      majorInsideM: Math.round([...majorIn.values()].reduce((t, v) => t + v, 0)),
      primaryInsideM: Math.round(primaryIn),
      zonesCutByMajor: [...majorIn.values()].filter(v => v >= 150).length,
      shapeWorst: shapes.length ? Math.round(shapes[0] * 100) / 100 : 0,
      shapeMedian: shapes.length ? Math.round(shapes[shapes.length >> 1] * 100) / 100 : 0,
      zonesBelowShapeFloor: shapes.filter(v => v < SHAPE_FLOOR).length,
      turnsPerZone: zones.length ? Math.round((10 * turnCount) / zones.length) / 10 : 0,
      multipart,
      refineMoves,
      ...best.stats,
      balanceRounds,
      offStreetM: Math.round(best.offStreetM),
      effortSpread: Math.round(spreadOf(best.effort) * 100) / 100,
    },
  };
}

// Compactness of a zone, 0..1: its area ÷ the area of the circle spanning its
// two farthest corners. Unlike perimeter-based scores it does not punish a
// border for following a winding street.
export function shapeScore(zone, toXY) {
  const pts = [];
  for (const rings of polygonsOf(zone)) for (const p of rings[0]) pts.push(toXY(p));
  const stride = Math.max(1, Math.ceil(pts.length / 120));
  let d2 = 0;
  for (let i = 0; i < pts.length; i += stride) {
    for (let j = i + stride; j < pts.length; j += stride) {
      const d = (pts[i][0] - pts[j][0]) ** 2 + (pts[i][1] - pts[j][1]) ** 2;
      if (d > d2) d2 = d;
    }
  }
  return d2 ? Math.min(1, turf.area(zone) / ((Math.PI * d2) / 4)) : 0;
}

// Corners of a zone outline: places where it turns by more than TURN_ANGLE.
function countTurns(zone, toXY) {
  let turns = 0;
  for (const rings of polygonsOf(zone)) {
    for (const ring of rings) {
      const p = simplifyLine(ring.map(toXY), 2);
      const m = p.length - 1; // closed ring: last point repeats the first
      for (let i = 0; i < m; i++) {
        const a = p[(i + m - 1) % m], b = p[i], c = p[(i + 1) % m];
        const ux = b[0] - a[0], uy = b[1] - a[1], vx = c[0] - b[0], vy = c[1] - b[1];
        const lu = Math.hypot(ux, uy), lv = Math.hypot(vx, vy);
        if (lu > 0.5 && lv > 0.5 && (ux * vx + uy * vy) / (lu * lv) < Math.cos(TURN_ANGLE)) turns++;
      }
    }
  }
  return turns;
}

// Capacity-constrained k-means (a power diagram): each cell joins the centre
// minimising dist² − λ. λ rises for clusters under their effort target and
// falls for those over, so clusters end up effort-balanced while staying
// near-convex. Deterministic — farthest-point seeding, no Math.random.
function clusterBalanced(list, cells, k, targets, cellArea, grid = null) {
  const m = list.length;
  const xs = list.map(i => cells[i].x), ys = list.map(i => cells[i].y), es = list.map(i => cells[i].effort);
  const scale = (m * cellArea) / k / Math.PI; // mean cluster radius²

  let mx = 0, my = 0;
  for (let i = 0; i < m; i++) { mx += xs[i]; my += ys[i]; }
  mx /= m; my /= m;
  const cx = [], cy = [];
  const dist = new Float64Array(m).fill(Infinity);
  let seed = 0, far = -1;
  for (let i = 0; i < m; i++) {
    const d = (xs[i] - mx) ** 2 + (ys[i] - my) ** 2;
    if (d > far) { far = d; seed = i; }
  }
  for (let c = 0; c < k; c++) {
    cx.push(xs[seed]); cy.push(ys[seed]);
    far = -1;
    let next = 0;
    for (let i = 0; i < m; i++) {
      const d = (xs[i] - cx[c]) ** 2 + (ys[i] - cy[c]) ** 2;
      if (d < dist[i]) dist[i] = d;
      if (dist[i] > far) { far = dist[i]; next = i; }
    }
    seed = next;
  }

  const lambda = new Float64Array(k);
  const labels = new Int32Array(m);
  let best = null, bestScore = Infinity;
  let eta = 0.5;
  for (let it = 0; it < KMEANS_ITERATIONS; it++) {
    const load = new Float64Array(k), sx = new Float64Array(k), sy = new Float64Array(k), cnt = new Int32Array(k);
    for (let i = 0; i < m; i++) {
      let bc = 0, bd = Infinity;
      for (let c = 0; c < k; c++) {
        const d = (xs[i] - cx[c]) ** 2 + (ys[i] - cy[c]) ** 2 - lambda[c];
        if (d < bd) { bd = d; bc = c; }
      }
      labels[i] = bc;
      load[bc] += es[i]; sx[bc] += xs[i]; sy[bc] += ys[i]; cnt[bc]++;
    }
    let score = 0;
    for (let c = 0; c < k; c++) score = Math.max(score, Math.abs(load[c] - targets[c]) / targets[c]);
    // Favour later (more geometrically settled) iterations on near-ties.
    if (score < bestScore - 1e-9 || (it > KMEANS_ITERATIONS / 2 && score <= bestScore * 1.05)) {
      bestScore = Math.min(score, bestScore);
      best = Int32Array.from(labels);
    }
    for (let c = 0; c < k; c++) {
      if (cnt[c]) { cx[c] = sx[c] / cnt[c]; cy[c] = sy[c] / cnt[c]; }
      lambda[c] += eta * scale * Math.max(-1, Math.min(1, (targets[c] - load[c]) / targets[c]));
    }
    eta = Math.max(0.05, eta * 0.97);
  }
  if (!grid) return best ?? labels;

  // ---- second phase: main roads -------------------------------------------
  // Same balancing, but distance is now measured through the cells: straight-
  // line distance plus whatever the cheapest cell-to-cell path adds on top of
  // a free straight run — a toll for each main road crossed, or the detour
  // around a barrier. Starts from the centres the first phase settled on.
  const { nb, blocked, majorLink, R, unevenTolerance, tollRadii } = grid;
  const local = new Map(list.map((g, t) => [g, t]));
  const adj = new Int32Array(m * 6).fill(-1);
  const toll = new Uint8Array(m * 6);
  let anyToll = false;
  for (let t = 0; t < m; t++) {
    const g = list[t];
    for (let d = 0; d < 6; d++) {
      const j = nb[g * 6 + d];
      if (j < 0 || blocked[g * 6 + d]) continue;
      const lj = local.get(j);
      if (lj === undefined) continue;
      adj[t * 6 + d] = lj;
      if (majorLink[g * 6 + d]) { toll[t * 6 + d] = 1; anyToll = true; }
    }
  }
  if (!anyToll) return best ?? labels;
  const spacing = SQRT3 * R;
  const fullToll = tollRadii * Math.sqrt(scale);
  // Cube coordinates of the "odd-q" hexagon layout, for free-run distances.
  const hx = list.map(i => cells[i].q);
  const hz = list.map(i => cells[i].r - (cells[i].q - (cells[i].q & 1)) / 2);
  const hexSteps = (a, b) => {
    const dx = hx[a] - hx[b], dz = hz[a] - hz[b];
    return Math.max(Math.abs(dx), Math.abs(dz), Math.abs(dx + dz));
  };
  if (best) labels.set(best);
  const D = new Float64Array(k * m);
  const geo = new Float64Array(m);
  const doneSrc = new Int32Array(k).fill(-1); // centre cell each row of D was built from
  let doneToll = -1;
  // The toll is eased, step by step, only if the zones cannot be made even
  // enough with it: main roads matter, but not more than a fair workload.
  let chosen = null, chosenScore = Infinity;
  for (const ease of MAJOR_TOLL_STEPS) {
  const tollM = fullToll * ease;
  let bestGeo = null, bestGeoScore = Infinity;
  eta = 0.2;
  for (let it = 0; it < GEO_ITERATIONS; it++) {
    for (let c = 0; c < k; c++) {
      // Centre cell: the member nearest the cluster's centre of gravity.
      let src = -1, sd = Infinity, any = 0, ad = Infinity;
      for (let i = 0; i < m; i++) {
        const d = (xs[i] - cx[c]) ** 2 + (ys[i] - cy[c]) ** 2;
        if (d < ad) { ad = d; any = i; }
        if (labels[i] === c && d < sd) { sd = d; src = i; }
      }
      if (src < 0) src = any;
      if (doneSrc[c] === src && doneToll === tollM) continue; // centre has not moved
      doneSrc[c] = src;
      geo.fill(Infinity);
      geo[src] = 0;
      const heap = [[0, src]];
      while (heap.length) {
        const [gd, cur] = heapPop(heap);
        if (gd > geo[cur]) continue;
        for (let d = 0; d < 6; d++) {
          const to = adj[cur * 6 + d];
          if (to < 0) continue;
          const nd = gd + spacing + (toll[cur * 6 + d] ? tollM : 0);
          if (nd < geo[to]) { geo[to] = nd; heapPush(heap, [nd, to]); }
        }
      }
      for (let i = 0; i < m; i++) {
        const straight = Math.hypot(xs[i] - xs[src], ys[i] - ys[src]);
        const extra = geo[i] === Infinity ? 1e6 : Math.max(0, geo[i] - hexSteps(i, src) * spacing);
        D[c * m + i] = (straight + extra) ** 2;
      }
    }
    doneToll = tollM;
    const load = new Float64Array(k), sx = new Float64Array(k), sy = new Float64Array(k), cnt = new Int32Array(k);
    for (let i = 0; i < m; i++) {
      let bc = 0, bd = Infinity;
      for (let c = 0; c < k; c++) {
        const d = D[c * m + i] - lambda[c];
        if (d < bd) { bd = d; bc = c; }
      }
      labels[i] = bc;
      load[bc] += es[i]; sx[bc] += xs[i]; sy[bc] += ys[i]; cnt[bc]++;
    }
    let score = 0;
    for (let c = 0; c < k; c++) score = Math.max(score, Math.abs(load[c] - targets[c]) / targets[c]);
    if (score < bestGeoScore - 1e-9 || (it > GEO_ITERATIONS / 2 && score <= bestGeoScore * 1.05)) {
      bestGeoScore = Math.min(score, bestGeoScore);
      bestGeo = Int32Array.from(labels);
    }
    for (let c = 0; c < k; c++) {
      if (cnt[c]) { cx[c] = sx[c] / cnt[c]; cy[c] = sy[c] / cnt[c]; }
      lambda[c] += eta * scale * Math.max(-1, Math.min(1, (targets[c] - load[c]) / targets[c]));
    }
    eta = Math.max(0.05, eta * 0.95);
  }
  if (bestGeo && bestGeoScore < chosenScore) { chosen = bestGeo; chosenScore = bestGeoScore; }
  if (bestGeoScore <= unevenTolerance) { chosen = bestGeo; break; }
  if (bestGeo) labels.set(bestGeo);
  }
  return chosen ?? best ?? labels;
}

// A cluster is chosen by straight-line distance, so a partial barrier inside
// a compartment (a freeway that ends, a river with a gap) can leave part of it
// unreachable from the rest. Keep each zone's heaviest connected piece; hand
// every other piece to the neighbouring zone it shares the most border with.
function repairContiguity(cells, nb, blocked) {
  const n = cells.length;
  for (let pass = 0; pass < 6; pass++) {
    const piece = new Int32Array(n).fill(-1);
    const pieces = []; // { zone, effort, members }
    for (let s = 0; s < n; s++) {
      if (piece[s] >= 0) continue;
      const id = pieces.length;
      const info = { zone: cells[s].zone, effort: 0, members: [] };
      const stack = [s];
      piece[s] = id;
      while (stack.length) {
        const i = stack.pop();
        info.members.push(i);
        info.effort += cells[i].effort;
        for (let d = 0; d < 6; d++) {
          const j = nb[i * 6 + d];
          if (j >= 0 && !blocked[i * 6 + d] && piece[j] < 0 && cells[j].zone === info.zone) { piece[j] = id; stack.push(j); }
        }
      }
      pieces.push(info);
    }
    const main = new Map(); // zone -> heaviest piece id
    pieces.forEach((p, id) => {
      const cur = main.get(p.zone);
      if (cur === undefined || p.effort > pieces[cur].effort) main.set(p.zone, id);
    });
    let changed = false;
    pieces.forEach((p, id) => {
      if (main.get(p.zone) === id) return;
      const open = new Map(), any = new Map();
      for (const i of p.members) {
        for (let d = 0; d < 6; d++) {
          const j = nb[i * 6 + d];
          if (j < 0 || cells[j].zone === p.zone) continue;
          const z = cells[j].zone;
          any.set(z, (any.get(z) ?? 0) + 1);
          if (!blocked[i * 6 + d]) open.set(z, (open.get(z) ?? 0) + 1);
        }
      }
      const pool = open.size ? open : any;
      if (!pool.size) return;
      const into = [...pool.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0];
      for (const i of p.members) cells[i].zone = into;
      changed = true;
    });
    if (!changed) break;
  }
}

// Walk the hexagon edges that face a different zone (or nothing) and chain
// them into rings of corner keys. Edges run counter-clockwise around their own
// cell, so outer rings come out counter-clockwise and holes clockwise. Every
// corner and edge is also recorded in the shared `graph` (positions, which
// corners are joined by a zone edge, which lie on the outer hull).
function traceRings(list, cells, index, R, graph) {
  const zone = cells[list[0]].zone;
  const next = new Map(); // start corner key -> end corner key
  const link = (a, b) => {
    if (!graph.adj.has(a)) graph.adj.set(a, new Set());
    graph.adj.get(a).add(b);
  };
  for (const i of list) {
    const { q, r } = cells[i];
    const offs = q & 1 ? NEIGHBOR_ODD : NEIGHBOR_EVEN;
    const Y = 2 * r + (q & 1);
    for (let d = 0; d < 6; d++) {
      const j = index.get(`${q + offs[d][0]},${r + offs[d][1]}`);
      if (j !== undefined && cells[j].zone === zone) continue;
      const a = VERTEX_OFFSETS[d], b = VERTEX_OFFSETS[(d + 1) % 6];
      const ka = `${3 * q + a[0]},${Y + a[1]}`, kb = `${3 * q + b[0]},${Y + b[1]}`;
      graph.pos.set(ka, [(3 * q + a[0]) * (R / 2), (Y + a[1]) * ((SQRT3 * R) / 2)]);
      graph.pos.set(kb, [(3 * q + b[0]) * (R / 2), (Y + b[1]) * ((SQRT3 * R) / 2)]);
      link(ka, kb); link(kb, ka);
      if (j !== undefined) { // the line a separating street has to cross
        const line = [cells[i].x, cells[i].y, cells[j].x, cells[j].y];
        for (const k of [ka, kb]) {
          if (!graph.across.has(k)) graph.across.set(k, []);
          graph.across.get(k).push(line);
        }
      }
      // The hull must not move: it reaches past the boundary on purpose so
      // the final clip leaves no uncovered sliver.
      if (j === undefined) { graph.outer.add(ka); graph.outer.add(kb); }
      next.set(ka, kb);
    }
  }
  const rings = [];
  while (next.size) {
    const start = next.keys().next().value;
    const ring = [];
    let k = start;
    do {
      ring.push(k);
      const to = next.get(k);
      next.delete(k);
      k = to;
    } while (k !== start && k !== undefined);
    rings.push(ring);
  }
  return rings;
}

function signedArea(ring) {
  let s = 0;
  for (let i = 0; i + 1 < ring.length; i++) s += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
  return s / 2;
}

// Rings of corner keys -> GeoJSON geometry. Outer/hole roles come from the
// original hexagon positions; `place` (optional) supplies the snapped position
// of a corner, or null for a corner that was dropped; `via` (optional) holds
// the street points to pass through between two corners.
function ringsToGeometry(rings, pos, place, via, toLngLat) {
  const outers = [], holes = [];
  for (const keys of rings) {
    const orig = keys.map(k => pos.get(k));
    orig.push(orig[0]);
    const pts = [];
    const add = p => {
      const last = pts[pts.length - 1];
      if (!last || last[0] !== p[0] || last[1] !== p[1]) pts.push(p);
    };
    keys.forEach((k, i) => {
      const p = place && place.has(k) ? place.get(k) : pos.get(k);
      if (p) add(p);
      if (!via || !via.size) return;
      const kn = keys[(i + 1) % keys.length];
      const between = via.get(k < kn ? `${k}|${kn}` : `${kn}|${k}`);
      if (!between) return;
      if (k < kn) for (const q of between) add(q);
      else for (let m = between.length - 1; m >= 0; m--) add(between[m]);
    });
    if (pts.length > 1 && pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1]) pts.pop();
    if (pts.length < 3) continue;
    pts.push(pts[0]);
    (signedArea(orig) > 0 ? outers : holes).push({ orig, pts });
  }
  if (!outers.length) return null;
  const polys = outers.map(o => ({ orig: o.orig, rings: [o.pts] }));
  for (const h of holes) {
    const owner = polys.find(p => inRing(h.orig[0][0], h.orig[0][1], p.orig)) ?? polys[0];
    owner.rings.push(h.pts);
  }
  const out = polys.map(p => p.rings.map(ring => ring.map(toLngLat)));
  return out.length === 1
    ? { type: 'Polygon', coordinates: out[0] }
    : { type: 'MultiPolygon', coordinates: out };
}

function closestOnSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const x = ax + dx * t, y = ay + dy * t;
  return [x, y, (px - x) ** 2 + (py - y) ** 2];
}

// True when two segments cross or pass within `gap` of each other.
function segmentsTooClose(a, b, c, d, gap) {
  if (segmentsCross(a[0], a[1], b[0], b[1], c[0], c[1], d[0], d[1])) return true;
  const g2 = gap * gap;
  return closestOnSegment(a[0], a[1], c[0], c[1], d[0], d[1])[2] < g2
    || closestOnSegment(b[0], b[1], c[0], c[1], d[0], d[1])[2] < g2
    || closestOnSegment(c[0], c[1], a[0], a[1], b[0], b[1])[2] < g2
    || closestOnSegment(d[0], d[1], a[0], a[1], b[0], b[1])[2] < g2;
}

// Split street segments wherever two of them meet without a shared end point:
// a street ending on the side of another (T), or two crossing mid-segment (X).
// OpenStreetMap data has a point at every junction, but vector-tile data
// simplifies those points away on straight streets — and a border can only
// turn a corner where the street network is actually joined.
const NODE_TOLERANCE_M = 1;
function nodeSegments(segs) {
  const C = 60;
  const grid = new Map();
  segs.forEach((s, si) => {
    const gx0 = Math.floor(Math.min(s[0], s[2]) / C), gx1 = Math.floor(Math.max(s[0], s[2]) / C);
    const gy0 = Math.floor(Math.min(s[1], s[3]) / C), gy1 = Math.floor(Math.max(s[1], s[3]) / C);
    for (let gx = gx0; gx <= gx1; gx++) for (let gy = gy0; gy <= gy1; gy++) {
      const key = `${gx},${gy}`;
      let list = grid.get(key);
      if (!list) grid.set(key, (list = []));
      list.push(si);
    }
  });
  const cuts = new Map(); // segment index -> positions (0..1) to split at
  const cut = (si, t, len) => {
    if (t * len < NODE_TOLERANCE_M || (1 - t) * len < NODE_TOLERANCE_M) return; // at an end already
    let list = cuts.get(si);
    if (!list) cuts.set(si, (list = []));
    list.push(t);
  };
  for (const list of grid.values()) {
    for (let i = 0; i < list.length; i++) {
      const a = segs[list[i]];
      const rx = a[2] - a[0], ry = a[3] - a[1];
      const la = Math.hypot(rx, ry);
      if (!la) continue;
      for (let j = i + 1; j < list.length; j++) {
        const b = segs[list[j]];
        const sx = b[2] - b[0], sy = b[3] - b[1];
        const lb = Math.hypot(sx, sy);
        if (!lb) continue;
        const denom = rx * sy - ry * sx;
        if (Math.abs(denom) < 1e-9 * la * lb + 1e-12) continue; // parallel
        const qx = b[0] - a[0], qy = b[1] - a[1];
        const t = (qx * sy - qy * sx) / denom;
        const u = (qx * ry - qy * rx) / denom;
        const ta = NODE_TOLERANCE_M / la, tb = NODE_TOLERANCE_M / lb;
        if (t < -ta || t > 1 + ta || u < -tb || u > 1 + tb) continue;
        cut(list[i], t, la);
        cut(list[j], u, lb);
      }
    }
  }
  if (!cuts.size) return segs;
  const out = [];
  segs.forEach((s, si) => {
    const list = cuts.get(si);
    if (!list) { out.push(s); return; }
    list.sort((p, q) => p - q);
    const len = Math.hypot(s[2] - s[0], s[3] - s[1]);
    let px = s[0], py = s[1], last = 0;
    for (const t of list) {
      if ((t - last) * len < NODE_TOLERANCE_M) continue; // same junction seen twice
      const x = s[0] + (s[2] - s[0]) * t, y = s[1] + (s[3] - s[1]) * t;
      out.push([px, py, x, y, s[4], s[5]]);
      px = x; py = y; last = t;
    }
    out.push([px, py, s[2], s[3], s[4], s[5]]);
  });
  return out;
}

// Make zone borders follow streets. The zone edges form a planar graph of
// corners. A "chain" is the run of edges between two corners where three
// zones meet (or where a border reaches the hull). Borders are moved onto
// streets a whole chain at a time, so neighbouring zones always change
// together:
//   1. slide each corner onto the nearest street point (preferring a street
//      that runs between the zones meeting there);
//   2. replace each chain with the street path between its first and last
//      snapped corners — the path that stays closest to the original border.
//      Where no such path exists (open ground), the chain is split and the
//      halves are tried on their own;
//   3. where two paths leave a corner along the same street, move the corner
//      to the point where they part ("zip"), so no path doubles back.
// The graph stays a valid map of non-overlapping zones as long as (a) no two
// border pieces cross or touch other than at a shared corner, and (b) the
// borders leaving each corner keep distinct directions in their original
// rotational order. Anything that breaks a rule is undone — street paths
// first, then the corner that moved farthest — until the whole graph is clean.
const JUNCTION_REACH_CELLS = 3;  // three-zone corners look this much farther for a street
const ROUTE_CORRIDOR_CELLS = 4;  // a street path may stray this many cell radii from its border
const SIMPLIFY_M = 0.5;

function heapPush(heap, item) {
  let i = heap.length;
  heap.push(item);
  while (i > 0) {
    const p = (i - 1) >> 1;
    if (heap[p][0] <= item[0]) break;
    heap[i] = heap[p];
    i = p;
  }
  heap[i] = item;
}

function heapPop(heap) {
  const top = heap[0];
  const last = heap.pop();
  const n = heap.length;
  if (n) {
    let i = 0;
    for (;;) {
      let c = 2 * i + 1;
      if (c >= n) break;
      if (c + 1 < n && heap[c + 1][0] < heap[c][0]) c++;
      if (heap[c][0] >= last[0]) break;
      heap[i] = heap[c];
      i = c;
    }
    heap[i] = last;
  }
  return top;
}

// Drop points that sit within `tol` of the line through the points kept.
function simplifyLine(pts, tol) {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let far = -1, farD = tol * tol;
    for (let i = a + 1; i < b; i++) {
      const d = closestOnSegment(pts[i][0], pts[i][1], pts[a][0], pts[a][1], pts[b][0], pts[b][1])[2];
      if (d > farD) { farD = d; far = i; }
    }
    if (far >= 0) { keep[far] = 1; stack.push([a, far], [far, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}

// The street network of one generator run: segments split at junctions and
// joined into nodes. Built once and reused — the borders are redrawn many
// times while the workload is evened out, always over the same streets.
const networkCache = new WeakMap();
function streetNetwork(rawSegs) {
  const hit = networkCache.get(rawSegs);
  if (hit) return hit;
  const segs = nodeSegments(rawSegs);
  // Street network: segments joined where their end points meet (within
  // NODE_TOLERANCE_M, so pieces cut at a tile edge or a junction rejoin).
  const nodeCells = new Map(); // 1-unit grid cell -> node ids in it
  const nodeXY = [], nodeAdj = [];
  const nodeOf = (x, y) => {
    const gx = Math.floor(x / NODE_TOLERANCE_M), gy = Math.floor(y / NODE_TOLERANCE_M);
    for (let ix = gx - 1; ix <= gx + 1; ix++) for (let iy = gy - 1; iy <= gy + 1; iy++) {
      for (const id of nodeCells.get(`${ix},${iy}`) ?? []) {
        if (Math.hypot(nodeXY[id][0] - x, nodeXY[id][1] - y) <= NODE_TOLERANCE_M) return id;
      }
    }
    const id = nodeXY.length;
    nodeXY.push([x, y]);
    nodeAdj.push([]);
    const key = `${gx},${gy}`;
    if (!nodeCells.has(key)) nodeCells.set(key, []);
    nodeCells.get(key).push(id);
    return id;
  };
  const segNodes = segs.map(s => {
    const a = nodeOf(s[0], s[1]), b = nodeOf(s[2], s[3]);
    if (a !== b) {
      const len = Math.hypot(s[2] - s[0], s[3] - s[1]);
      nodeAdj[a].push([b, len, s[4] ?? 1]);
      nodeAdj[b].push([a, len, s[4] ?? 1]);
    }
    return [a, b];
  });
  const net = { segs, nodeXY, nodeAdj, segNodes };
  networkCache.set(rawSegs, net);
  return net;
}

function snapCorners(graph, rawSegs, reach, R, edge = null) {
  const { pos, adj, outer, across } = graph;
  const net = streetNetwork(rawSegs);
  const segs = net.segs;
  const place = new Map(); // corner key -> snapped [x, y], or null when dropped
  const moved = new Map(); // corner key -> distance moved
  const onSeg = new Map(); // corner key -> index of the segment it sits on
  const via = new Map();   // "a|b" (a < b) -> street points between a and b
  if (!segs.length) return { place, via, snapped: 0, undone: 0, dropped: 0, routed: 0 };

  const G = Math.max(reach, 1);
  const buckets = new Map();
  segs.forEach((s, si) => {
    const gx0 = Math.floor(Math.min(s[0], s[2]) / G), gx1 = Math.floor(Math.max(s[0], s[2]) / G);
    const gy0 = Math.floor(Math.min(s[1], s[3]) / G), gy1 = Math.floor(Math.max(s[1], s[3]) / G);
    for (let gx = gx0; gx <= gx1; gx++) for (let gy = gy0; gy <= gy1; gy++) {
      const key = `${gx},${gy}`;
      let list = buckets.get(key);
      if (!list) buckets.set(key, (list = []));
      list.push(si);
    }
  });
  const keys = [...pos.keys()].sort();
  for (const k of keys) {
    if (outer.has(k)) continue;
    const [px, py] = pos.get(k);
    const gx = Math.floor(px / G), gy = Math.floor(py / G);
    // A corner where three zones meet has to end up on a street for any of
    // its borders to follow one, so it may look farther.
    const lim = adj.get(k).size > 2 ? JUNCTION_REACH_CELLS * reach : reach;
    const span = Math.ceil(lim / G);
    // First choice: a nearby street that actually runs between the two zones
    // meeting at this corner. Otherwise the nearest street of any kind.
    const lines = across.get(k) ?? [];
    let best = null, bestD = lim * lim, bestS = -1;
    let pref = null, prefD = reach * reach, prefS = -1;
    for (let ix = gx - span; ix <= gx + span; ix++) for (let iy = gy - span; iy <= gy + span; iy++) {
      const list = buckets.get(`${ix},${iy}`);
      if (!list) continue;
      for (const si of list) {
        const s = segs[si];
        const c = closestOnSegment(px, py, s[0], s[1], s[2], s[3]);
        if (c[2] < bestD) { bestD = c[2]; best = c; bestS = si; }
        if (c[2] < prefD && lines.some(l => segmentsCross(l[0], l[1], l[2], l[3], s[0], s[1], s[2], s[3]))) {
          prefD = c[2]; pref = c; prefS = si;
        }
      }
    }
    if (pref) { best = pref; bestD = prefD; bestS = prefS; }
    if (best) { place.set(k, [best[0], best[1]]); moved.set(k, Math.sqrt(bestD)); onSeg.set(k, bestS); }
  }
  const snapped = place.size;
  const at = k => place.get(k) ?? pos.get(k);
  const ekey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);

  const { nodeXY, nodeAdj, segNodes } = net;

  // Chains: corner sequences between anchors (hull corners and corners where
  // three zones meet). Borders that close on themselves become one chain.
  const isAnchor = k => outer.has(k) || adj.get(k).size !== 2;
  const chains = [];
  const walked = new Set();
  const walk = (a, b) => {
    const K = [a, b];
    walked.add(ekey(a, b));
    while (!isAnchor(K[K.length - 1]) && K[K.length - 1] !== a) {
      const cur = K[K.length - 1], prev = K[K.length - 2];
      let next = null;
      for (const nk of adj.get(cur)) if (nk !== prev) next = nk;
      if (next === null) break;
      walked.add(ekey(cur, next));
      K.push(next);
    }
    chains.push(K);
  };
  for (const k of keys) {
    if (!isAnchor(k)) continue;
    for (const nk of [...adj.get(k)].sort()) if (!walked.has(ekey(k, nk))) walk(k, nk);
  }
  for (const k of keys) {
    for (const nk of [...adj.get(k)].sort()) if (!walked.has(ekey(k, nk))) walk(k, nk);
  }

  // Street path from snapped corner K[i] to snapped corner K[j] that stays
  // closest to the original border between them. Returns the points between
  // the two corners ([] when they share one straight piece of street), or
  // null when no path stays inside the corridor.
  const maxDev = ROUTE_CORRIDOR_CELLS * R;
  const route = (K, i, j) => {
    const pa = place.get(K[i]), pb = place.get(K[j]);
    if (Math.hypot(pa[0] - pb[0], pa[1] - pb[1]) < SNAP_MIN_GAP_M) return null;
    const sa = onSeg.get(K[i]), sb = onSeg.get(K[j]);
    if (sa === undefined || sb === undefined) return null;
    if (sa === sb) return [];
    const line = [];
    let lineLen = 0;
    for (let t = i; t <= j; t++) {
      line.push(pos.get(K[t]));
      if (t > i) lineLen += Math.hypot(line[t - i][0] - line[t - i - 1][0], line[t - i][1] - line[t - i - 1][1]);
    }
    const devXY = (x, y) => {
      let d = Infinity;
      for (let t = 0; t + 1 < line.length; t++) {
        const c = closestOnSegment(x, y, line[t][0], line[t][1], line[t + 1][0], line[t + 1][1])[2];
        if (c < d) d = c;
      }
      return Math.sqrt(d);
    };
    const devCache = new Map();
    const dev = nd => {
      let d = devCache.get(nd);
      if (d === undefined) { d = devXY(nodeXY[nd][0], nodeXY[nd][1]); devCache.set(nd, d); }
      return d;
    };
    // A metre of street costs more the farther it is from the border.
    const cost = (len, d1, d2) => len * (1 + ((d1 + d2) / (2 * R)) ** 2);
    // Budget in penalised metres: generous, because the corridor already
    // bounds how far the path can wander.
    const limit = 25 * lineLen + 25 * R;
    const da = devXY(pa[0], pa[1]), db = devXY(pb[0], pb[1]);
    // The search remembers which way it arrived at each junction (a state is
    // "at node, having come from node"), so that a turn can be charged for.
    const wa = segs[sa][4] ?? 1, wb = segs[sb][4] ?? 1;
    const turnCost = TURN_PENALTY_CELLS * R;
    const cosTurn = Math.cos(TURN_ANGLE);
    const turns = (p, c, t) => {
      const ux = c[0] - p[0], uy = c[1] - p[1], vx = t[0] - c[0], vy = t[1] - c[1];
      const lu = Math.hypot(ux, uy), lv = Math.hypot(vx, vy);
      return lu > 0.5 && lv > 0.5 && (ux * vx + uy * vy) / (lu * lv) < cosTurn;
    };
    const N1 = nodeXY.length + 1;
    const stateOf = (nd, from) => nd * N1 + from + 1; // from = -1: straight from the corner
    const dist = new Map(), prev = new Map(), done = new Set();
    const heap = [];
    for (const nd of segNodes[sa]) {
      const dn = dev(nd);
      if (dn > maxDev) continue;
      const c = wa * cost(Math.hypot(pa[0] - nodeXY[nd][0], pa[1] - nodeXY[nd][1]), da, dn);
      const st = stateOf(nd, -1);
      if (c < limit && c < (dist.get(st) ?? Infinity)) { dist.set(st, c); prev.set(st, -1); heapPush(heap, [c, nd, -1]); }
    }
    const [t1, t2] = segNodes[sb];
    let end = -1, endCost = limit;
    while (heap.length) {
      const [cd, cur, from] = heapPop(heap);
      if (cd >= endCost) break;
      const st = stateOf(cur, from);
      if (done.has(st)) continue;
      done.add(st);
      const back = from < 0 ? pa : nodeXY[from];
      if (cur === t1 || cur === t2) {
        const total = cd + wb * cost(Math.hypot(pb[0] - nodeXY[cur][0], pb[1] - nodeXY[cur][1]), dev(cur), db)
          + (turns(back, nodeXY[cur], pb) ? turnCost : 0);
        if (total < endCost) { endCost = total; end = st; }
      }
      for (const [to, len, w] of nodeAdj[cur]) {
        if (to === from) continue; // no doubling back
        const dn = dev(to);
        if (dn > maxDev) continue;
        const c = cd + w * cost(len, dev(cur), dn) + (turns(back, nodeXY[cur], nodeXY[to]) ? turnCost : 0);
        const nx = stateOf(to, cur);
        if (c < endCost && c < (dist.get(nx) ?? Infinity)) { dist.set(nx, c); prev.set(nx, st); heapPush(heap, [c, to, cur]); }
      }
    }
    if (end < 0) return null;
    const pts = [];
    for (let c = end; c >= 0; c = prev.get(c)) pts.push(nodeXY[Math.floor(c / N1)]);
    pts.reverse();
    return pts.filter(p => Math.hypot(p[0] - pa[0], p[1] - pa[1]) > SNAP_MIN_GAP_M
      && Math.hypot(p[0] - pb[0], p[1] - pb[1]) > SNAP_MIN_GAP_M);
  };

  // routes: { ci, i, j, pts, dead } — chain ci runs along `pts` between its
  // corners i and j; the corners strictly between them disappear.
  const routes = [];
  chains.forEach((K, ci) => {
    const S = [];
    for (let t = 0; t < K.length; t++) if (place.has(K[t])) S.push(t);
    const attempt = (a, b) => {
      const pts = route(K, S[a], S[b]);
      if (pts) { routes.push({ ci, i: S[a], j: S[b], pts, dead: false }); return; }
      if (b - a < 2) return;
      const mid = (a + b) >> 1;
      attempt(a, mid);
      attempt(mid, b);
    };
    if (S.length > 1) attempt(0, S.length - 1);
  });

  // Zip: where two street paths leave a corner along the same street, move
  // the corner to the point where they part.
  const endsAt = new Map(); // corner -> [{ r, head }]
  for (const r of routes) {
    const K = chains[r.ci];
    for (const [k, head] of [[K[r.i], true], [K[r.j], false]]) {
      if (!endsAt.has(k)) endsAt.set(k, []);
      endsAt.get(k).push({ r, head });
    }
  }
  const hopOf = e => (e.r.pts.length ? (e.head ? e.r.pts[0] : e.r.pts[e.r.pts.length - 1]) : null);
  const same = (p, q) => Math.abs(p[0] - q[0]) < 1e-6 && Math.abs(p[1] - q[1]) < 1e-6;
  // Two paths leave a corner "along the same street" when their first steps
  // point the same way; the corner moves to the nearer of the two first
  // points. That point may be the next corner along: the two corners then
  // share one intersection and four zones meet there. Repeated until nothing
  // moves, since one move can set up another.
  const ZIP_ANGLE = 0.035;
  const sameWay = (P, h1, h2) => {
    const a1 = Math.atan2(h1[1] - P[1], h1[0] - P[0]), a2 = Math.atan2(h2[1] - P[1], h2[0] - P[0]);
    return Math.abs(((a1 - a2 + 3 * Math.PI) % (2 * Math.PI)) - Math.PI) < ZIP_ANGLE;
  };
  const farOf = e => (e.head ? chains[e.r.ci][e.r.j] : chains[e.r.ci][e.r.i]);
  const aim = e => hopOf(e) ?? place.get(farOf(e));
  for (let sweep = 0, changed = true; sweep < 12 && changed; sweep++) {
    changed = false;
    for (const [k, list] of endsAt) {
      if (list.length < 2) continue;
      for (let guard = 0; guard < 200; guard++) {
        const P = place.get(k);
        let X = null;
        for (let a = 0; a < list.length && !X; a++) {
          const ha = aim(list[a]);
          if (!ha || same(ha, P)) continue;
          for (let b = a + 1; b < list.length; b++) {
            const hb = aim(list[b]);
            if (!hb || same(hb, P) || !(same(ha, hb) || sameWay(P, ha, hb))) continue;
            X = Math.hypot(ha[0] - P[0], ha[1] - P[1]) <= Math.hypot(hb[0] - P[0], hb[1] - P[1]) ? ha : hb;
            break;
          }
        }
        if (!X) break;
        for (const e of list) {
          const h = aim(e);
          if (!h || same(h, P)) continue; // already merged with its far corner: now a straight step back to it
          if (same(h, X)) {
            if (hopOf(e)) { if (e.head) e.r.pts.shift(); else e.r.pts.pop(); }
            continue; // no point between: the corner lands on the far corner
          }
          if (sameWay(P, h, X)) continue; // already heading past the new corner
          if (e.head) e.r.pts.unshift(P);
          else e.r.pts.push(P);
        }
        place.set(k, X);
        const p0 = pos.get(k);
        moved.set(k, Math.hypot(X[0] - p0[0], X[1] - p0[1]));
        changed = true;
      }
    }
  }

  // Run-out: the last stretch of a border, from where its street path ends to
  // the hull, used to cut across to wherever the hull corner happened to sit —
  // a small off-street jog right at the edge of the search area. Instead the
  // border now carries straight on along its street (or, failing that,
  // straight to the nearest point of the search boundary), and the hull corner
  // moves to meet it. The hull corner stays outside the search area, and the
  // hull edges either side of it may not cut into the area, so the final clip
  // still leaves nothing uncovered.
  let runOuts = 0;
  if (edge) {
    const byChain = chains.map(() => []);
    for (const r of routes) byChain[r.ci].push(r);
    chains.forEach((K, ci) => {
      const rs = byChain[ci];
      if (!rs.length) return;
      for (const atEnd of [false, true]) {
        const hi = atEnd ? K.length - 1 : 0;
        const H = K[hi];
        if (!outer.has(H) || place.has(H) || adj.get(H).size !== 3) continue;
        let r = rs[0];
        for (const q of rs) if (atEnd ? q.j > r.j : q.i < r.i) r = q;
        const cIdx = atEnd ? r.j : r.i;
        if (cIdx === hi) continue;
        const C = place.get(K[cIdx]);
        if (!C || !edge.inside(C[0], C[1])) continue;
        const full = [place.get(K[r.i]), ...r.pts, place.get(K[r.j])];
        const P = atEnd ? full[full.length - 2] : full[1];
        const dirs = [];
        const hl = Math.hypot(C[0] - P[0], C[1] - P[1]);
        if (hl > 0.5) dirs.push([(C[0] - P[0]) / hl, (C[1] - P[1]) / hl]);
        const near = edge.nearest(C[0], C[1]);
        if (near && near[2] > 0.25) { const nl = Math.sqrt(near[2]); dirs.push([(near[0] - C[0]) / nl, (near[1] - C[1]) / nl]); }
        const H0 = pos.get(H);
        const hullNext = [...adj.get(H)].filter(k => outer.has(k));
        for (const [dx, dy] of dirs) {
          const t = edge.exit(C[0], C[1], dx, dy);
          if (t === null || t > 4 * R) continue;
          const reachOut = t + Math.max(2, 0.3 * R);
          const Hn = [C[0] + dx * reachOut, C[1] + dy * reachOut];
          const shift = Math.hypot(Hn[0] - H0[0], Hn[1] - H0[1]);
          if (shift > 3 * R || edge.inside(Hn[0], Hn[1])) continue;
          if (hullNext.some(k => edge.crosses(at(k), Hn))) continue;
          place.set(H, Hn);
          moved.set(H, shift);
          const tail = atEnd ? { ci, i: cIdx, j: hi, pts: [], dead: false } : { ci, i: 0, j: cIdx, pts: [], dead: false };
          routes.push(tail);
          for (const [k, head] of [[K[tail.i], true], [K[tail.j], false]]) {
            if (!endsAt.has(k)) endsAt.set(k, []);
            endsAt.get(k).push({ r: tail, head });
          }
          runOuts++;
          break;
        }
      }
    });
  }

  // The border as it stands: one span per street path, one per plain edge.
  const buildSpans = () => {
    const byChain = chains.map(() => []);
    for (const r of routes) if (!r.dead) byChain[r.ci].push(r);
    const spans = [];
    chains.forEach((K, ci) => {
      const rs = byChain[ci].sort((p, q) => p.i - q.i);
      let ri = 0;
      for (let t = 0; t + 1 < K.length;) {
        if (ri < rs.length && rs[ri].i === t) {
          const r = rs[ri++];
          spans.push({ a: K[t], b: K[r.j], na: K[t + 1], nb: K[r.j - 1], pts: [at(K[t]), ...r.pts, at(K[r.j])], route: r });
          t = r.j;
        } else {
          spans.push({ a: K[t], b: K[t + 1], na: K[t + 1], nb: K[t], pts: [at(K[t]), at(K[t + 1])], route: null });
          t++;
        }
      }
    });
    for (const sp of spans) {
      sp.pts = sp.pts.filter((p, t) => t === 0 || !same(p, sp.pts[t - 1]));
      sp.collapsed = sp.pts.length < 2;
    }
    return spans;
  };

  const E = 2 * R;
  const TWO_PI = 2 * Math.PI;
  const MIN_ANGLE = 0.035; // ~2 degrees
  let undone = 0;
  let clean = false;
  for (let pass = 0; pass < SNAP_MAX_PASSES && !clean; pass++) {
    const spans = buildSpans();
    const touched = spans.map(s => !!s.route || place.has(s.a) || place.has(s.b));
    // Corners snapped to the same point act as one corner.
    const byPos = new Map();
    const canon = k => {
      if (!place.has(k)) return k;
      const p = place.get(k), key = `${p[0].toFixed(3)},${p[1].toFixed(3)}`;
      if (!byPos.has(key)) byPos.set(key, k);
      return byPos.get(key);
    };
    const undoCorner = new Set(), undoRoute = new Set();
    const blame = (sis, ks) => {
      let worst = null, longest = -1;
      for (const si of sis) {
        const r = spans[si].route;
        if (r && r.pts.length > longest) { longest = r.pts.length; worst = r; }
      }
      if (worst) { undoRoute.add(worst); return; }
      let worstK = null, far = -1;
      for (const k of ks) {
        const m = place.has(k) ? moved.get(k) : -1;
        if (m > far) { far = m; worstK = k; }
      }
      if (worstK !== null && far >= 0) undoCorner.add(worstK);
    };

    // Every span as its straight pieces: [span, x1, y1, x2, y2, atStart, atEnd]
    const pieces = [];
    spans.forEach((s, si) => {
      for (let i = 0; i + 1 < s.pts.length; i++) {
        pieces.push([si, s.pts[i][0], s.pts[i][1], s.pts[i + 1][0], s.pts[i + 1][1], i === 0, i + 2 === s.pts.length]);
      }
    });
    const grid = new Map();
    pieces.forEach((p, pi) => {
      const gx0 = Math.floor(Math.min(p[1], p[3]) / E), gx1 = Math.floor(Math.max(p[1], p[3]) / E);
      const gy0 = Math.floor(Math.min(p[2], p[4]) / E), gy1 = Math.floor(Math.max(p[2], p[4]) / E);
      for (let gx = gx0; gx <= gx1; gx++) for (let gy = gy0; gy <= gy1; gy++) {
        const key = `${gx},${gy}`;
        let list = grid.get(key);
        if (!list) grid.set(key, (list = []));
        list.push(pi);
      }
    });
    // Two pieces of different spans may touch only where both start at a
    // corner the spans share.
    const meetAtCorner = (S, P, T, Q) => (P[5] && ((Q[5] && canon(S.a) === canon(T.a)) || (Q[6] && canon(S.a) === canon(T.b))))
      || (P[6] && ((Q[5] && canon(S.b) === canon(T.a)) || (Q[6] && canon(S.b) === canon(T.b))));
    for (const list of grid.values()) {
      for (let i = 0; i < list.length; i++) {
        const P = pieces[list[i]];
        const S = spans[P[0]];
        for (let j = i + 1; j < list.length; j++) {
          const Q = pieces[list[j]];
          if (P[0] === Q[0]) continue;
          if (!touched[P[0]] && !touched[Q[0]]) continue;
          const T = spans[Q[0]];
          if (meetAtCorner(S, P, T, Q)) continue; // angle test below
          if (segmentsTooClose([P[1], P[2]], [P[3], P[4]], [Q[1], Q[2]], [Q[3], Q[4]], SNAP_MIN_GAP_M)) {
            blame([P[0], Q[0]], [S.a, S.b, T.a, T.b]);
          }
        }
      }
    }
    const incident = new Map(); // corner -> [{ si, hop, orig, far, k }]
    const joins = []; // collapsed spans: [corner, its original neighbour that way, other corner, its neighbour]
    spans.forEach((s, si) => {
      if (s.collapsed) { joins.push([s.a, s.na, s.b, s.nb]); return; }
      const n = s.pts.length;
      for (const [k, hop, orig, far] of [[s.a, s.pts[1], s.na, s.b], [s.b, s.pts[n - 2], s.nb, s.a]]) {
        const c = canon(k);
        if (!incident.has(c)) incident.set(c, []);
        incident.get(c).push({ si, hop, orig, far, k });
      }
    });
    // Two corners on one intersection: their borders must leave in the order
    // they had around the (now vanished) edge between the corners.
    const fourWayOk = (corners, list, angles) => {
      if (corners.length !== 2) return false;
      const jn = joins.find(q => (q[0] === corners[0] && q[2] === corners[1]) || (q[0] === corners[1] && q[2] === corners[0]));
      if (!jn) return false;
      const want = [];
      for (const [k, toward] of [[jn[0], jn[1]], [jn[2], jn[3]]]) {
        const p0 = pos.get(k);
        const base = Math.atan2(pos.get(toward)[1] - p0[1], pos.get(toward)[0] - p0[0]);
        const rel = e => (Math.atan2(pos.get(e.orig)[1] - p0[1], pos.get(e.orig)[0] - p0[0]) - base + 2 * TWO_PI) % TWO_PI;
        const mine = list.map((e, t) => t).filter(t => list[t].k === k);
        mine.sort((x, y) => rel(list[x]) - rel(list[y]));
        want.push(...mine);
      }
      const got = list.map((e, t) => t).sort((x, y) => angles[x] - angles[y]);
      if (want.length !== list.length) return false;
      const s0 = got.indexOf(want[0]);
      return want.every((w, t) => got[(s0 + t) % want.length] === w);
    };
    for (const [k, list] of incident) {
      if (!list.some(e => touched[e.si])) continue;
      const pk = at(k);
      const angles = list.map(e => Math.atan2(e.hop[1] - pk[1], e.hop[0] - pk[0]));
      let bad = list.some(e => Math.hypot(e.hop[0] - pk[0], e.hop[1] - pk[1]) < SNAP_MIN_GAP_M);
      for (let i = 0; i < angles.length && !bad; i++) {
        for (let j = i + 1; j < angles.length; j++) {
          const diff = Math.abs(((angles[i] - angles[j] + 3 * Math.PI) % TWO_PI) - Math.PI);
          if (diff < MIN_ANGLE) { bad = true; break; }
        }
      }
      const corners = [...new Set(list.map(e => e.k))];
      if (!bad && corners.length > 1) bad = !fourWayOk(corners, list, angles);
      else if (!bad && list.length === 3) {
        const p0 = pos.get(k);
        const orig = list.map(e => Math.atan2(pos.get(e.orig)[1] - p0[1], pos.get(e.orig)[0] - p0[0]));
        const turn = a => ((a[1] - a[0] + TWO_PI) % TWO_PI) < ((a[2] - a[0] + TWO_PI) % TWO_PI);
        if (turn(orig) !== turn(angles)) bad = true;
      }
      if (bad) blame(list.map(e => e.si), [...corners, ...list.map(e => e.far)]);
    }
    if (!undoCorner.size && !undoRoute.size) { clean = true; break; }
    for (const r of undoRoute) r.dead = true;
    for (const k of undoCorner) {
      place.delete(k);
      onSeg.delete(k);
      for (const e of endsAt.get(k) ?? []) e.r.dead = true;
      undone++;
    }
  }
  if (!clean) { // could not settle: keep the plain hexagon outline
    undone += place.size;
    place.clear();
    return { place, via, snapped, undone, dropped: 0, routed: 0, offStreetM: Infinity };
  }

  // Border length left off the streets (hull edges aside).
  let offStreetM = 0;
  for (const sp of buildSpans()) {
    if (sp.route || sp.pts.length < 2 || (outer.has(sp.a) && outer.has(sp.b))) continue;
    offStreetM += Math.hypot(sp.pts[1][0] - sp.pts[0][0], sp.pts[1][1] - sp.pts[0][1]);
  }

  let routed = 0;
  for (const r of routes) {
    if (r.dead) continue;
    routed++;
    const K = chains[r.ci];
    const pts = simplifyLine([at(K[r.i]), ...r.pts, at(K[r.j])], SIMPLIFY_M).slice(1, -1);
    for (let t = r.i + 1; t < r.j; t++) place.set(K[t], null);
    if (pts.length) via.set(ekey(K[r.i], K[r.i + 1]), K[r.i] < K[r.i + 1] ? pts : pts.reverse());
  }

  // Drop corners that sit on the straight line between their two neighbours
  // (never two in a row, so the outline cannot drift).
  let dropped = 0;
  for (const k of keys) {
    const set = adj.get(k);
    if (outer.has(k) || !set || set.size !== 2 || place.get(k) === null) continue;
    const [n1, n2] = [...set];
    if (place.get(n1) === null || place.get(n2) === null) continue;
    if (via.has(ekey(k, n1)) || via.has(ekey(k, n2))) continue;
    const p = at(k), a = at(n1), b = at(n2);
    if (closestOnSegment(p[0], p[1], a[0], a[1], b[0], b[1])[2] < SNAP_COLLINEAR_M ** 2) {
      place.set(k, null);
      dropped++;
    }
  }
  return { place, via, snapped, undone, dropped, routed, offStreetM, runOuts: routes.filter(r => !r.dead && !r.pts.length && (outer.has(chains[r.ci][r.i]) || outer.has(chains[r.ci][r.j]))).length };
}

// Connected pieces of each zone, where two cells are joined only if `joined`
// says so. Returns [{ zone, effort, members }].
function zonePieces(cells, nb, joined, skip = null) {
  const n = cells.length;
  const seen = new Uint8Array(n);
  const pieces = [];
  for (let s = 0; s < n; s++) {
    if (seen[s] || (skip && skip[s])) continue;
    const info = { zone: cells[s].zone, effort: 0, members: [] };
    const stack = [s];
    seen[s] = 1;
    while (stack.length) {
      const i = stack.pop();
      info.members.push(i);
      info.effort += cells[i].effort;
      for (let d = 0; d < 6; d++) {
        const j = nb[i * 6 + d];
        if (j < 0 || seen[j] || (skip && skip[j]) || cells[j].zone !== info.zone || !joined(i, d)) continue;
        seen[j] = 1;
        stack.push(j);
      }
    }
    pieces.push(info);
  }
  return pieces;
}

// Give a piece of a zone to the neighbouring zone it shares the most links
// with, counting only links `ok` allows, and only if both zones stay within
// the hand-over band. `load` (effort per zone) is kept up to date. Returns
// true when it moved.
function handOver(piece, cells, nb, ok, load, zoneTarget, band) {
  if ((load[piece.zone] - piece.effort) / zoneTarget[piece.zone] < band.low) return false;
  const contact = new Map();
  for (const i of piece.members) {
    for (let d = 0; d < 6; d++) {
      const j = nb[i * 6 + d];
      if (j < 0 || cells[j].zone === piece.zone || !ok(i, d)) continue;
      contact.set(cells[j].zone, (contact.get(cells[j].zone) ?? 0) + 1);
    }
  }
  const fits = [...contact.entries()]
    .filter(([z]) => (load[z] + piece.effort) / zoneTarget[z] <= band.high)
    .sort((a, b) => b[1] - a[1] || a[0] - b[0]);
  if (!fits.length) return false;
  const into = fits[0][0];
  for (const i of piece.members) cells[i].zone = into;
  load[piece.zone] -= piece.effort;
  load[into] += piece.effort;
  return true;
}

function zoneLoads(cells, zoneCount) {
  const load = new Float64Array(zoneCount);
  for (const c of cells) load[c.zone] += c.effort;
  return load;
}

// Directions in 12 bins of 15° (a line's direction, so 0°–180°). alongMask:
// the bins within one of a line's own — streets that run along that line.
const DIR_BINS = 12;
function dirBin(angle) {
  let a = angle % Math.PI;
  if (a < 0) a += Math.PI;
  return Math.min(DIR_BINS - 1, Math.floor((a / Math.PI) * DIR_BINS));
}
function alongMask(angle) {
  const b = dirBin(angle);
  return (1 << b) | (1 << ((b + 1) % DIR_BINS)) | (1 << ((b + DIR_BINS - 1) % DIR_BINS));
}

// Zones by straight cuts (zone notes 2026-12-13: "why is this shaped like
// this instead of keeping square/polygon"). The cells are cut in two by one
// straight line along or across the street grid, and each part is cut again
// until every part is one zone. A cut is placed where it costs least — on a
// street, on a main road for preference, across the short way — among the
// places that leave both parts a whole number of zones of nearly fair size.
// On a street grid every zone comes out a rectangle bounded by through
// streets. Returns a zone index (0..k-1) per cell of `list`.
const GRID_THIN = 0.6; // a part narrower than this × the side of a square zone makes strips
function gridCuts(list, cells, k, { nb, blocked, streetLink, majorLink, linkDirs = null, segs, segCell = null, cellArea, uneven: maxUneven = 1.12 }) {
  const inPart = new Uint8Array(cells.length);
  // A link costs little when the cut there lies on a street — one running
  // along the cut (`along`: alongMask of the cut's direction), not across it:
  // where long blocks have only short, offset cross streets, a cut across
  // them comes out stepped (zone review 2026-12-13, below Wilshire).
  const linkCost = (i, d, along) => {
    const at = i * 6 + d;
    if (blocked[at]) return MAJOR_BORDER_COST;
    if (linkDirs && !(linkDirs[at] & along)) return 1;
    return majorLink[at] ? MAJOR_BORDER_COST : streetLink[at] ? STREET_BORDER_COST : 1;
  };
  // The street grid can turn from one neighbourhood to the next: each part
  // is cut along the streets inside its own extent.
  const dirsFor = part => {
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const i of part) { const c = cells[i]; if (c.x < x0) x0 = c.x; if (c.x > x1) x1 = c.x; if (c.y < y0) y0 = c.y; if (c.y > y1) y1 = c.y; }
    // …the streets in its own cells where that is known (segCell), else in its bounding box.
    let inside;
    if (segCell) {
      for (const i of part) inPart[i] = 1;
      inside = segs.filter((g, gi) => segCell[gi] >= 0 && inPart[segCell[gi]]);
      for (const i of part) inPart[i] = 0;
    } else {
      inside = segs.filter(g => { const mx = (g[0] + g[2]) / 2, my = (g[1] + g[3]) / 2; return mx >= x0 && mx <= x1 && my >= y0 && my <= y1; });
    }
    // Where two street grids meet, cuts along either are tried: the cheaper
    // one (the one that lies on streets) wins.
    const angles = streetGridAngles(inside.length >= 8 ? inside : segs);
    return angles.flatMap(angle => [angle, angle + Math.PI / 2]).map(a => [Math.cos(a), Math.sin(a)]);
  };
  const labelOf = new Map();
  const side = new Int8Array(cells.length); // scratch: 0 outside this part, 1 low side, 2 high side
  let next = 0;
  const cut = (part, zonesHere) => {
    if (zonesHere <= 1 || part.length < 2) { for (const i of part) labelOf.set(i, next); next++; return; }
    const total = part.reduce((t, i) => t + cells[i].effort, 0);
    const dirs = dirsFor(part);
    let best = null;
    for (const [ux, uy] of dirs) {
      const proj = i => cells[i].x * ux + cells[i].y * uy;
      const along = alongMask(Math.atan2(uy, ux) + Math.PI / 2); // the cut runs at right angles to (ux, uy)
      const sorted = part.slice().sort((a, b) => proj(a) - proj(b) || a - b);
      const start = proj(sorted[0]), end = proj(sorted[sorted.length - 1]);
      for (const i of part) side[i] = 2;
      let cost = 0, low = 0, links = 0, walls = 0;
      for (let m = 0; m < sorted.length - 1; m++) {
        const i = sorted[m];
        for (let d = 0; d < 6; d++) {
          const j = nb[i * 6 + d];
          if (j < 0 || !side[j]) continue;
          const sign = side[j] === 2 ? 1 : -1;
          cost += sign * linkCost(i, d, along);
          links += sign;
          if (majorLink[i * 6 + d] || blocked[i * 6 + d]) walls += sign;
        }
        side[i] = 1;
        low += cells[i].effort;
        if (proj(sorted[m + 1]) - proj(i) < 1e-6) continue; // only between rows
        const kLow = Math.min(zonesHere - 1, Math.max(1, Math.round((low / total) * zonesHere)));
        if (kLow > m + 1 || zonesHere - kLow > sorted.length - m - 1) continue;
        const ratio = (low / kLow) / ((total - low) / (zonesHere - kLow));
        const uneven = Math.max(ratio, 1 / ratio);
        // Load per zone on one side ÷ the other. A cut along a main road may be more uneven.
        const onMainRoad = links > 0 && walls >= 0.7 * links;
        if (uneven > maxUneven + (onMainRoad ? 0.15 : 0)) continue;
        // Strips: each side must be wide enough for its zones to be roughly square.
        const here = (proj(i) + proj(sorted[m + 1])) / 2;
        const thin = (width, count, zonesIn) => {
          const squareSide = Math.sqrt((count * cellArea) / zonesIn);
          return width < GRID_THIN * squareSide ? ((GRID_THIN * squareSide) / Math.max(width, 1)) ** 2 : 1;
        };
        const score = cost * (1 + 3 * Math.log(uneven)) * thin(here - start, m + 1, kLow) * thin(end - here, sorted.length - m - 1, zonesHere - kLow);
        if (!best || score < best.score) best = { score, sorted, m, kLow };
      }
      for (const i of part) side[i] = 0;
    }
    if (!best) {
      // No tidy place to cut: halve the load along the longer way.
      const spans = dirs.map(([ux, uy]) => { const p = part.map(i => cells[i].x * ux + cells[i].y * uy); return Math.max(...p) - Math.min(...p); });
      const [ux, uy] = dirs[spans.indexOf(Math.max(...spans))];
      const sorted = part.slice().sort((a, b) => (cells[a].x * ux + cells[a].y * uy) - (cells[b].x * ux + cells[b].y * uy) || a - b);
      const kLow = Math.floor(zonesHere / 2);
      let low = 0, m = 0;
      while (m < sorted.length - (zonesHere - kLow) - 1 && (low + cells[sorted[m]].effort <= (total * kLow) / zonesHere || m < kLow - 1)) { low += cells[sorted[m]].effort; m++; }
      best = { sorted, m: Math.max(kLow - 1, m - 1), kLow };
    }
    cut(best.sorted.slice(0, best.m + 1), best.kLow);
    cut(best.sorted.slice(best.m + 1), zonesHere - best.kLow);
  };
  cut(list, k);
  return Int32Array.from(list, i => labelOf.get(i));
}

// Zones by main-road blocks. The cells are first split into blocks: areas no
// main road (or barrier) runs through. Each block gets a whole number of
// zones, and a block of several zones is cut up by gridCuts — so zone borders
// follow the main roads themselves, bends and diagonals included, instead of
// a straight line near them. A block can only be given whole zones, so its
// zones come out lighter or heavier than a fair load; `spread` (heaviest ÷
// lightest allowed) says how far that may go. A block that fits no whole
// number of zones within that — too small for one zone, or between one and
// two — is joined to a neighbouring block, and the pair is cut up together.
// `smallerRoads`: where a block has to give, it gives across a secondary road
// sooner than a primary one (zone notes 2026-12-13: zones south of Wilshire
// ran over it to 6th St; "42 and 43 should extend" down to it instead).
// Returns { labels (zone index per cell of `list`), targets (load per zone),
// blocks, merged }.
const BLOCK_BAND_SHARE = 0.82; // share of the allowed spread used here; the rest is left for the border work after
const BLOCK_THIN = 0.42;       // blocks narrower than this × the side of a square zone are shared out among their neighbours
const BLOCK_EDGE_SHARE = 0.3;  // …when at least this share of their outline is the edge of the search area
const BLOCK_TINY = 0.25;       // blocks below this share of a fair load (medians, road triangles) are joined first
const BLOCK_SMALLER_ROAD_SHARE = 0.3; // a strip between a bigger and a smaller main road is shared out across the smaller one when at least this share of its outline lies on it
const BLOCK_JOIN_MIN_SHARE = 0.15; // joining blocks: only with a neighbour along at least this share of the block's outline (not through a corner)
const BLOCK_JOIN_RANK = 0.12;  // joining blocks: cost of crossing a primary road rather than a secondary one (on the scale of |log load|)
function roadBlocks(list, cells, k, ctx, { spread = DEFAULT_MAX_SPREAD, bandShare = BLOCK_BAND_SHARE, smallerRoads = true } = {}) {
  // ctx.majorLink is changed: main roads beside a shared-out strip stop counting (below).
  const { nb, blocked, majorLink, majorRank = null } = ctx;
  const rankOf = at => (smallerRoads && majorRank ? majorRank[at] : 0) || 1;
  const blockOf = new Int32Array(cells.length).fill(-2);
  for (const i of list) blockOf[i] = -1;
  const blocks = []; // { effort, members } — or null once merged away
  for (const s of list) {
    if (blockOf[s] !== -1) continue;
    const id = blocks.length;
    const info = { effort: 0, members: [] };
    const stack = [s];
    blockOf[s] = id;
    while (stack.length) {
      const i = stack.pop();
      info.members.push(i);
      info.effort += cells[i].effort;
      for (let d = 0; d < 6; d++) {
        const j = nb[i * 6 + d];
        if (j < 0 || blockOf[j] !== -1 || majorLink[i * 6 + d] || blocked[i * 6 + d]) continue;
        blockOf[j] = id;
        stack.push(j);
      }
    }
    blocks.push(info);
  }
  const found = blocks.length;
  const total = blocks.reduce((t, b) => t + b.effort, 0);
  const fair = total / k;
  const contactsOf = id => {
    const contact = new Map();
    for (const i of blocks[id].members) {
      for (let d = 0; d < 6; d++) {
        const j = nb[i * 6 + d];
        if (j >= 0 && blockOf[j] >= 0 && blockOf[j] !== id) contact.set(blockOf[j], (contact.get(blockOf[j]) ?? 0) + 1);
      }
    }
    return contact;
  };
  // The same, with how big the road between the two blocks is (mean rank of the links: 1 secondary … 2 primary).
  const contactRanks = id => {
    const sum = new Map();
    for (const i of blocks[id].members) {
      for (let d = 0; d < 6; d++) {
        const j = nb[i * 6 + d];
        if (j >= 0 && blockOf[j] >= 0 && blockOf[j] !== id) sum.set(blockOf[j], (sum.get(blockOf[j]) ?? 0) + rankOf(i * 6 + d));
      }
    }
    return sum;
  };
  let merged = 0;
  const join = (id, into) => {
    for (const i of blocks[id].members) { blockOf[i] = into; blocks[into].members.push(i); }
    blocks[into].effort += blocks[id].effort;
    blocks[id] = null;
    merged++;
  };
  // Strips: a block too narrow for a square zone, left by a main road running
  // just inside the edge of the search area, is shared out, cell by cell,
  // among the blocks beside it —
  // otherwise it becomes a zone many times longer than wide. The main road
  // beside it stops counting as one, so later steps do not cut along it again.
  const side = Math.sqrt(list.length / k); // side of a square zone, in cells
  let dissolved = 0;
  const bySize = blocks.map((b, id) => id).sort((a, b) => blocks[a].members.length - blocks[b].members.length || a - b);
  for (const id of bySize) {
    const b = blocks[id];
    if (b.members.length === list.length) continue;
    // Width, in cells, of the rectangle with this block's area and outline length.
    let rim = 0, outer = 0; // cells on the block's outline; those of them on the edge of the search area
    for (const i of b.members) {
      let onRim = false, onEdge = false;
      for (let d = 0; d < 6; d++) { const j = nb[i * 6 + d]; if (j < 0 || blockOf[j] === -2) onEdge = true; else if (blockOf[j] !== id) onRim = true; }
      if (onRim || onEdge) rim++;
      if (onEdge) outer++;
    }
    const around = rim + 4;
    const under = (around * around) / 4 - 4 * b.members.length;
    if (under <= 0 || (around / 2 - Math.sqrt(under)) / 2 >= BLOCK_THIN * side) continue;
    // Only strips along the edge of the search area: there is no better place
    // for them. A strip between two main roads stays a block (a zone of its
    // own, or joined whole to one neighbour below) so only one road is crossed.
    // …unless one of the two roads is the smaller: then the strip is shared
    // out across that one only, and the bigger road stays a border.
    let across = 0; // 0: any neighbour; 1: only across secondary roads
    if (outer < BLOCK_EDGE_SHARE * rim && b.effort >= BLOCK_TINY * fair) {
      let small = 0, large = 0;
      for (const i of b.members) for (let d = 0; d < 6; d++) {
        const j = nb[i * 6 + d];
        if (j >= 0 && blockOf[j] >= 0 && blockOf[j] !== id) { if (rankOf(i * 6 + d) > 1) large++; else small++; }
      }
      if (!large || small < BLOCK_SMALLER_ROAD_SHARE * (small + large)) continue;
      across = 1;
    }
    // Each cell goes to the block it is nearest to, working inwards from the neighbours.
    let front = [];
    for (const i of b.members) {
      const contact = new Map();
      for (let d = 0; d < 6; d++) { const j = nb[i * 6 + d]; if (j >= 0 && blockOf[j] >= 0 && blockOf[j] !== id && (!across || rankOf(i * 6 + d) <= across)) contact.set(blockOf[j], (contact.get(blockOf[j]) ?? 0) + 1); }
      if (contact.size) front.push([i, [...contact.entries()].sort((x, y) => y[1] - x[1] || x[0] - y[0])[0][0]]);
    }
    if (!front.length) continue;
    const taken = new Map(front);
    while (front.length) {
      const nextFront = [];
      for (const [i, into] of front) for (let d = 0; d < 6; d++) {
        const j = nb[i * 6 + d];
        if (j >= 0 && blockOf[j] === id && !taken.has(j)) { taken.set(j, into); nextFront.push([j, into]); }
      }
      front = nextFront;
    }
    if (taken.size < b.members.length) continue;
    for (const i of b.members) for (let d = 0; d < 6; d++) { const j = nb[i * 6 + d]; if (j >= 0 && (!across || rankOf(i * 6 + d) <= across)) { majorLink[i * 6 + d] = 0; majorLink[j * 6 + ((d + 3) % 6)] = 0; } }
    for (const [i, into] of taken) { blockOf[i] = into; blocks[into].members.push(i); blocks[into].effort += cells[i].effort; }
    blocks[id] = null;
    dissolved++;
  }
  const cutMajor = majorLink.slice(); // what gridCuts sees: main roads inside a joined block still attract its cuts
  // Medians between carriageways and other scraps: joined to the block they touch most.
  for (let id = 0; id < blocks.length; id++) {
    if (!blocks[id] || blocks[id].effort >= BLOCK_TINY * fair) continue;
    const best = [...contactsOf(id).entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0];
    if (best) join(id, best[0]);
  }
  // Zones per block: the nearest whole number, then nudged until they add up
  // to k — an extra zone where zones are heaviest, one fewer where lightest.
  const allot = live => {
    const zonesIn = live.map(b => Math.min(b.members.length, Math.max(1, Math.round(b.effort / fair))));
    let sum = zonesIn.reduce((t, m) => t + m, 0);
    while (sum !== k) {
      const dir = sum < k ? 1 : -1;
      let pick = -1, pickLoad = 0;
      for (let bi = 0; bi < live.length; bi++) {
        const m = zonesIn[bi] + dir;
        if (m < 1 || m > live[bi].members.length) continue;
        const load = live[bi].effort / m; // per zone, after the change
        if (pick < 0 || (dir > 0 ? load > pickLoad : load < pickLoad)) { pick = bi; pickLoad = load; }
      }
      if (pick < 0) break;
      zonesIn[pick] += dir;
      sum += dir;
    }
    return zonesIn;
  };
  // While the heaviest zones ÷ the lightest come out over the spread allowed,
  // the block furthest from a fair load joins a neighbour — the one that
  // leaves the pair nearest a whole number of zones — and zones are dealt out again.
  const ratio = Math.max(1.05, spread * bandShare);
  let live, zonesIn;
  for (let guard = 0; guard <= found; guard++) {
    live = blocks.filter(Boolean);
    zonesIn = allot(live);
    const loads = live.map((b, bi) => b.effort / fair / zonesIn[bi]);
    if (Math.max(...loads) / Math.min(...loads) <= ratio) break;
    const ids = blocks.map((b, id) => id).filter(id => blocks[id]);
    const order = ids.map((id, bi) => ({ id, off: Math.abs(Math.log(loads[bi])) })).sort((a, b) => b.off - a.off || a.id - b.id);
    let joined = false;
    for (const { id } of order) {
      // …weighed against which road is crossed: a secondary one sooner than a primary.
      // Not through a corner: a neighbour the block barely touches makes a
      // zone with an arm (zone note 10, 2026-12-13: "89 should not cross the line").
      const ranks = contactRanks(id);
      const contacts = [...contactsOf(id).entries()];
      const around = contacts.reduce((t, [, links]) => t + links, 0);
      const sideOn = contacts.filter(([, links]) => links >= BLOCK_JOIN_MIN_SHARE * around);
      const options = (sideOn.length ? sideOn : contacts).map(([other, links]) => {
        const load = (blocks[id].effort + blocks[other].effort) / fair;
        const m = Math.max(1, Math.round(load));
        const off = Math.abs(Math.log(load / m));
        return { other, links, score: off + BLOCK_JOIN_RANK * (ranks.get(other) / links - 1) };
      }).sort((a, b) => (a.score - b.score) - 0.002 * (a.links - b.links) || a.other - b.other);
      if (!options.length) continue;
      join(id, options[0].other);
      joined = true;
      break;
    }
    if (!joined) break;
  }
  const labelOf = new Map();
  const targets = [];
  live.forEach((b, bi) => {
    const m = zonesIn[bi];
    const labels = m <= 1 ? null : gridCuts(b.members, cells, m, { ...ctx, majorLink: cutMajor });
    const base = targets.length;
    let used = 1;
    b.members.forEach((i, at) => { const l = labels ? labels[at] : 0; if (l + 1 > used) used = l + 1; labelOf.set(i, base + l); });
    for (let z = 0; z < used; z++) targets.push(b.effort / used);
  });
  // A main road inside a block that was joined across it is crossed whatever
  // happens: from here on it counts as an ordinary street, so the zones on
  // either side can still be evened out and tidied across it.
  for (const i of list) for (let d = 0; d < 6; d++) { const j = nb[i * 6 + d]; if (j >= 0 && blockOf[j] === blockOf[i]) majorLink[i * 6 + d] = 0; }
  return { labels: Int32Array.from(list, i => labelOf.get(i)), targets, blocks: found, merged: merged + dissolved };
}

// The street grid's direction, and a second one when a good share of the
// streets run on another grid (at least GRID_SECOND_DEG off the first).
const GRID_SECOND_DEG = 12;
const GRID_SECOND_SHARE = 0.3;
function streetGridAngles(segs) {
  const BINS = 30;
  const raw = new Float64Array(BINS);
  for (const [ax, ay, bx, by] of segs) {
    const len = Math.hypot(bx - ax, by - ay);
    if (len < 1) continue;
    let a = Math.atan2(by - ay, bx - ax) % (Math.PI / 2);
    if (a < 0) a += Math.PI / 2;
    raw[Math.min(BINS - 1, Math.floor((a / (Math.PI / 2)) * BINS))] += len;
  }
  const hist = raw.map((v, b) => v + 0.5 * (raw[(b + 1) % BINS] + raw[(b + BINS - 1) % BINS]));
  let best = 0;
  for (let b = 1; b < BINS; b++) if (hist[b] > hist[best]) best = b;
  const angleOf = b => ((b + 0.5) / BINS) * (Math.PI / 2);
  const apart = Math.ceil(GRID_SECOND_DEG / (90 / BINS));
  let second = -1;
  for (let b = 0; b < BINS; b++) {
    const off = Math.abs(b - best);
    if (Math.min(off, BINS - off) < apart) continue;
    if (hist[b] >= hist[(b + 1) % BINS] && hist[b] >= hist[(b + BINS - 1) % BINS] && (second < 0 || hist[b] > hist[second])) second = b;
  }
  return second >= 0 && hist[second] >= GRID_SECOND_SHARE * hist[best] ? [angleOf(best), angleOf(second)] : [angleOf(best)];
}

// The direction most streets run in, as an angle in [0, π/2) (streets at
// right angles to it count as the same grid).
function streetGridAngle(segs) {
  const BINS = 30;
  const hist = new Float64Array(BINS);
  for (const [ax, ay, bx, by] of segs) {
    const len = Math.hypot(bx - ax, by - ay);
    if (len < 1) continue;
    let a = Math.atan2(by - ay, bx - ax) % (Math.PI / 2);
    if (a < 0) a += Math.PI / 2;
    hist[Math.min(BINS - 1, Math.floor((a / (Math.PI / 2)) * BINS))] += len;
  }
  let best = 0;
  for (let b = 1; b < BINS; b++) if (hist[b] > hist[best]) best = b;
  return ((best + 0.5) / BINS) * (Math.PI / 2);
}

// Straight borders (zone notes 2026-12-13: "zone 10 should end at Charleville
// not include this stray piece", "why is this shaped like this instead of
// keeping square/polygon"). Two neighbouring zones whose shared border is a
// staircase are taken together and split again by one straight line, along
// or across the street grid, placed where it costs least (on a street, on a
// main road for preference) while both zones stay inside the load band. The
// new split is kept only when the border between the two gets clearly
// shorter and both zones stay in one piece. Borders already on a main road
// or barrier are left alone.
const STRAIGHTEN_GAIN = 0.85;
const STRAIGHTEN_PASSES = 6;
function straightenPairs(cells, nb, blocked, streetLink, majorLink, zoneTarget, band, gridAngle, segs = null, segCell = null, linkDirs = null) {
  const n = cells.length;
  // `along` (alongMask of a straight split's direction): only streets running along the split count, as in gridCuts.
  const linkCost = (i, d, along = 0) => {
    const at = i * 6 + d;
    if (blocked[at]) return MAJOR_BORDER_COST;
    if (along && linkDirs && !(linkDirs[at] & along)) return 1;
    return majorLink[at] ? MAJOR_BORDER_COST : streetLink[at] ? STREET_BORDER_COST : 1;
  };
  const load = zoneLoads(cells, zoneTarget.length);
  const wholeAreaDirs = [gridAngle, gridAngle + Math.PI / 2].map(a => [Math.cos(a), Math.sin(a)]);
  const side = new Int8Array(n); // scratch: 1 = low side, 2 = high side, 0 = not in the pair
  // The street grid turns from one neighbourhood to the next (and two can
  // overlap): each pair is split along the streets in its own cells.
  const segsOf = segCell ? new Map() : null; // cell -> its street segments
  if (segsOf) segs.forEach((g, gi) => { const c = segCell[gi]; if (c < 0) return; if (!segsOf.has(c)) segsOf.set(c, []); segsOf.get(c).push(g); });
  const dirsFor = all => {
    if (!segsOf) return wholeAreaDirs;
    const inside = [];
    for (const i of all) { const list = segsOf.get(i); if (list) for (const g of list) inside.push(g); }
    if (inside.length < 8) return wholeAreaDirs;
    return streetGridAngles(inside).flatMap(a => [a, a + Math.PI / 2]).map(a => [Math.cos(a), Math.sin(a)]);
  };
  let changed = 0;
  for (let pass = 0; pass < STRAIGHTEN_PASSES; pass++) {
    const pairs = new Map();
    for (let i = 0; i < n; i++) {
      for (let d = 0; d < 3; d++) {
        const j = nb[i * 6 + d];
        if (j < 0 || cells[j].zone === cells[i].zone) continue;
        const A = Math.min(cells[i].zone, cells[j].zone), B = Math.max(cells[i].zone, cells[j].zone);
        const key = A * 100000 + B;
        if (!pairs.has(key)) pairs.set(key, { A, B, links: 0, walls: 0 });
        const p = pairs.get(key);
        p.links++;
        if (majorLink[i * 6 + d] || blocked[i * 6 + d]) p.walls++;
      }
    }
    const order = [...pairs.values()].filter(p => p.links >= 4 && p.walls < 0.6 * p.links).sort((p, q) => q.links - p.links || p.A - q.A || p.B - q.B);
    const members = new Map();
    for (let i = 0; i < n; i++) { const z = cells[i].zone; if (!members.has(z)) members.set(z, []); members.get(z).push(i); }
    const touched = new Set();
    let passChanged = 0;
    for (const p of order) {
      if (touched.has(p.A) || touched.has(p.B)) continue;
      const mA = members.get(p.A), mB = members.get(p.B);
      const all = [...mA, ...mB];
      const total = load[p.A] + load[p.B];
      // Cost of the border between the two as it is.
      const borderCost = () => {
        let c = 0;
        for (const i of all) for (let d = 0; d < 6; d++) {
          const j = nb[i * 6 + d];
          if (j > i && side[j] && side[j] !== side[i]) c += linkCost(i, d);
        }
        return c;
      };
      for (const i of mA) side[i] = 1;
      for (const i of mB) side[i] = 2;
      const before = borderCost();
      let best = null;
      for (const [ux, uy] of dirsFor(all)) {
        const proj = i => cells[i].x * ux + cells[i].y * uy;
        const along = alongMask(Math.atan2(uy, ux) + Math.PI / 2);
        const sorted = all.slice().sort((a, b) => proj(a) - proj(b) || a - b);
        const meanA = mA.reduce((t, i) => t + proj(i), 0) / mA.length, meanB = mB.reduce((t, i) => t + proj(i), 0) / mB.length;
        const lowZone = meanA <= meanB ? p.A : p.B, highZone = lowZone === p.A ? p.B : p.A;
        for (const i of all) side[i] = 2;
        let cost = 0, lowLoad = 0;
        for (let k = 0; k < sorted.length - 1; k++) {
          const i = sorted[k];
          // Moving cell i to the low side: its links to high-side cells become border, those to low-side cells stop being border.
          for (let d = 0; d < 6; d++) {
            const j = nb[i * 6 + d];
            if (j < 0 || !side[j]) continue;
            cost += side[j] === 2 ? linkCost(i, d, along) : -linkCost(i, d, along);
          }
          side[i] = 1;
          lowLoad += cells[i].effort;
          const rLow = lowLoad / zoneTarget[lowZone], rHigh = (total - lowLoad) / zoneTarget[highZone];
          if (rLow < band[0] || rLow > band[1] || rHigh < band[0] || rHigh > band[1]) continue;
          // Only between rows: the next cell lies clearly farther along.
          if (proj(sorted[k + 1]) - proj(i) < 1e-6) continue;
          const score = cost * (1 + Math.abs(rLow - rHigh));
          if (!best || score < best.score) best = { score, cost, k, sorted, lowZone, highZone };
        }
      }
      for (const i of all) side[i] = 0;
      if (!best || best.cost > STRAIGHTEN_GAIN * before) continue;
      const old = all.map(i => cells[i].zone);
      best.sorted.forEach((i, k) => { cells[i].zone = k <= best.k ? best.lowZone : best.highZone; });
      // Both must stay in one piece.
      const whole = z => {
        const mine = all.filter(i => cells[i].zone === z);
        if (!mine.length) return false;
        const seen = new Set([mine[0]]);
        const stack = [mine[0]];
        while (stack.length) {
          const i = stack.pop();
          for (let d = 0; d < 6; d++) {
            const j = nb[i * 6 + d];
            if (j < 0 || blocked[i * 6 + d] || cells[j].zone !== z || seen.has(j)) continue;
            seen.add(j); stack.push(j);
          }
        }
        return seen.size === mine.length;
      };
      if (!whole(p.A) || !whole(p.B)) { all.forEach((i, k) => { cells[i].zone = old[k]; }); continue; }
      let lA = 0, lB = 0;
      for (const i of all) { if (cells[i].zone === p.A) lA += cells[i].effort; else lB += cells[i].effort; }
      load[p.A] = lA; load[p.B] = lB;
      touched.add(p.A); touched.add(p.B);
      passChanged++;
    }
    changed += passChanged;
    if (!passChanged) break;
  }
  return changed;
}

// Even out the workload cell by cell: a cell on the edge of a heavier zone
// moves to a lighter neighbouring zone. Never across a barrier or a main
// road, never splitting the giving zone, and only where the cell already
// touches the lighter zone on two sides (so borders stay smooth).
const EVEN_OUT_GAP = 0.08;
function evenOutCells(cells, nb, blocked, majorLink, zoneTarget) {
  const n = cells.length;
  const load = zoneLoads(cells, zoneTarget.length);
  const size = new Int32Array(zoneTarget.length);
  for (const c of cells) size[c.zone]++;
  let moves = 0;
  for (let pass = 0; pass < 80; pass++) {
    let changed = 0;
    for (let i = 0; i < n; i++) {
      const A = cells[i].zone;
      if (size[A] <= 3) continue;
      let own = 0, hemmed = false;
      const touch = new Map();
      for (let d = 0; d < 6; d++) {
        const j = nb[i * 6 + d];
        if (j < 0) continue;
        if (blocked[i * 6 + d]) { hemmed = true; continue; }
        const z = cells[j].zone;
        if (z === A) own++;
        else if (!majorLink[i * 6 + d]) touch.set(z, (touch.get(z) ?? 0) + 1);
      }
      if (hemmed || own === 0 || !touch.size) continue;
      let runs = 0;
      for (let d = 0; d < 6; d++) {
        const j = nb[i * 6 + d], jPrev = nb[i * 6 + ((d + 5) % 6)];
        if (j >= 0 && cells[j].zone === A && !(jPrev >= 0 && cells[jPrev].zone === A)) runs++;
      }
      if (runs !== 1) continue;
      const e = cells[i].effort;
      const rA = load[A] / zoneTarget[A];
      let B = -1, rB = Infinity;
      for (const [z, links] of touch) {
        const r = load[z] / zoneTarget[z];
        if (links >= 2 && (r < rB - 1e-12 || (Math.abs(r - rB) <= 1e-12 && z < B))) { rB = r; B = z; }
      }
      if (B < 0 || rA - rB < EVEN_OUT_GAP) continue;
      if ((load[A] - e) / zoneTarget[A] < (load[B] + e) / zoneTarget[B]) continue; // would overshoot
      cells[i].zone = B;
      load[A] -= e; load[B] += e;
      size[A]--; size[B]++;
      changed++;
    }
    moves += changed;
    if (!changed) break;
  }
  return moves;
}

const BLOCK_LEFTOVER_SHARE = 0.4;
const BLOCK_LEFTOVER_BAND = { low: 0.8, high: 1.12 };

// Main-road leftovers: within each zone, the cells a main road cuts off from
// the zone's bulk. A small leftover joins the zone on its own side of the road.
function handOverLeftovers(cells, nb, blocked, majorLink, zoneTarget, share, band) {
  const open = (i, d) => !blocked[i * 6 + d] && !majorLink[i * 6 + d];
  const pieces = zonePieces(cells, nb, open);
  const bulk = new Map();
  for (const p of pieces) if (!bulk.has(p.zone) || p.effort > bulk.get(p.zone).effort) bulk.set(p.zone, p);
  const load = zoneLoads(cells, zoneTarget.length);
  let moved = 0;
  // Smallest first; a lone cell (a median strip) is not worth a hand-over.
  for (const p of pieces.sort((a, b) => a.effort - b.effort)) {
    if (bulk.get(p.zone) === p || p.members.length < 2 || p.effort > share * zoneTarget[p.zone]) continue;
    if (handOver(p, cells, nb, open, load, zoneTarget, band)) moved++;
  }
  return moved;
}

// Slivers and lobes: a zone's bulk is its largest group of cells lying more
// than `width` cells in from the zone's edge, plus every cell within `width`
// steps of that group. Whatever else the zone holds sticks out of the bulk
// and is at most 2 × width cells wide; small such parts are handed to the
// neighbour they touch most (not across a barrier, and across a main road
// only if there is no other neighbour). width 1 = slivers, width 2 = lobes a
// block or so wide (zone notes 2026-12-13: "zone 10 should end at Charleville
// not include this stray piece", "why is this shaped like this instead of
// keeping square/polygon").
function handOverSlivers(cells, nb, blocked, majorLink, zoneTarget, share, band, width = 1) {
  const n = cells.length;
  const open = (i, d) => !blocked[i * 6 + d];
  // depth: 1 for a cell touching another zone, 2 for a cell touching those, …
  const depth = new Int32Array(n);
  let ring = [];
  for (let i = 0; i < n; i++) {
    for (let d = 0; d < 6; d++) {
      const j = nb[i * 6 + d];
      if (j >= 0 && cells[j].zone !== cells[i].zone) { depth[i] = 1; ring.push(i); break; }
    }
  }
  for (let level = 2; level <= width && ring.length; level++) {
    const next = [];
    for (const i of ring) {
      for (let d = 0; d < 6; d++) {
        const j = nb[i * 6 + d];
        if (j >= 0 && !depth[j]) { depth[j] = level; next.push(j); }
      }
    }
    ring = next;
  }
  const notInner = Uint8Array.from(depth, v => (v ? 1 : 0));
  const groups = zonePieces(cells, nb, open, notInner);
  const core = new Map();
  for (const g of groups) if (!core.has(g.zone) || g.members.length > core.get(g.zone).members.length) core.set(g.zone, g);
  const kept = new Uint8Array(n);
  for (const g of core.values()) {
    let edge = g.members;
    for (const i of edge) kept[i] = 1;
    for (let step = 0; step < width; step++) {
      const next = [];
      for (const i of edge) {
        for (let d = 0; d < 6; d++) {
          const j = nb[i * 6 + d];
          if (j >= 0 && !kept[j] && cells[j].zone === g.zone && open(i, d)) { kept[j] = 1; next.push(j); }
        }
      }
      edge = next;
    }
  }
  // Zones too thin to have any inner cell are left alone.
  for (let i = 0; i < n; i++) if (!core.has(cells[i].zone)) kept[i] = 1;
  const parts = zonePieces(cells, nb, open, kept);
  const load = zoneLoads(cells, zoneTarget.length);
  let moved = 0;
  // One or two stray cells are just a ragged corner; the street snap deals with those.
  for (const p of parts.sort((a, b) => a.effort - b.effort)) {
    if (p.members.length < 3 || p.effort > share * zoneTarget[p.zone]) continue;
    if (handOver(p, cells, nb, (i, d) => open(i, d) && !majorLink[i * 6 + d], load, zoneTarget, band)
      || handOver(p, cells, nb, open, load, zoneTarget, band)) moved++;
  }
  return moved;
}

// Shift zone borders onto streets: a border cell changes zone when that
// replaces "no street between us" border links with "street between us" ones,
// provided both zones stay near their effort target and the losing zone stays
// in one piece. Deterministic; returns the number of cells moved.
function refineBordersToStreets(cells, nb, blocked, streetLink, majorLink, zoneTarget) {
  const n = cells.length;
  const effort = new Float64Array(zoneTarget.length);
  const size = new Int32Array(zoneTarget.length);
  for (const c of cells) { effort[c.zone] += c.effort; size[c.zone]++; }
  const lo = 1 - REFINE_EFFORT_BAND, hi = 1 + REFINE_EFFORT_BAND;
  const linkCost = (i, d) => (majorLink[i * 6 + d] || blocked[i * 6 + d] ? MAJOR_BORDER_COST : streetLink[i * 6 + d] ? STREET_BORDER_COST : 1);
  let moves = 0;
  for (let pass = 0; pass < REFINE_PASSES; pass++) {
    let changed = 0;
    for (let i = 0; i < n; i++) {
      const A = cells[i].zone;
      if (size[A] <= 1) continue;
      // Candidate zones: neighbours reachable without crossing a barrier.
      let own = 0, hemmed = false;
      const cand = [];
      for (let d = 0; d < 6; d++) {
        const j = nb[i * 6 + d];
        if (j < 0) continue;
        if (blocked[i * 6 + d]) { hemmed = true; continue; }
        const z = cells[j].zone;
        if (z === A) own++;
        else if (!cand.includes(z)) cand.push(z);
      }
      // Cells against a barrier stay put (the simple one-piece test below
      // assumes ring neighbours can reach each other).
      if (!cand.length || hemmed || own === 0) continue;
      // Removing the cell keeps zone A in one piece when its A-neighbours form
      // a single unbroken run around it.
      let runs = 0;
      for (let d = 0; d < 6; d++) {
        const j = nb[i * 6 + d], jPrev = nb[i * 6 + ((d + 5) % 6)];
        const isA = j >= 0 && cells[j].zone === A;
        const prevA = jPrev >= 0 && cells[jPrev].zone === A;
        if (isA && !prevA) runs++;
      }
      if (runs !== 1) continue;
      const e = cells[i].effort;
      let bestZ = -1, bestGain = 1e-9;
      for (const Bz of cand) {
        let gain = 0;
        for (let d = 0; d < 6; d++) {
          const j = nb[i * 6 + d];
          if (j < 0) continue;
          const z = cells[j].zone;
          const cost = linkCost(i, d);
          if (z !== A) gain += cost; // border before the move
          if (z !== Bz) gain -= cost; // border after the move
        }
        if (gain <= bestGain) continue;
        const aAfter = (effort[A] - e) / zoneTarget[A], bAfter = (effort[Bz] + e) / zoneTarget[Bz];
        const aOk = aAfter >= lo || effort[A] / zoneTarget[A] > hi;
        const bOk = bAfter <= hi || effort[Bz] / zoneTarget[Bz] < lo;
        if (!aOk || !bOk) continue;
        bestGain = gain; bestZ = Bz;
      }
      if (bestZ < 0) continue;
      cells[i].zone = bestZ;
      effort[A] -= e; effort[bestZ] += e;
      size[A]--; size[bestZ]++;
      changed++;
    }
    moves += changed;
    if (!changed) break;
  }
  return moves;
}

// A border that follows a street can weave across the search boundary, so the
// final clip may cut a small pocket off a zone. Hand every such pocket to the
// neighbouring zone it shares the most edge with, keeping each zone one piece.
function reattachFragments(zones) {
  const perimeter = f => turf.length(turf.polygonToLine(f), { units: 'meters' });
  let moved = 0;
  for (let zi = 0; zi < zones.length; zi++) {
    const z = zones[zi];
    if (z.geometry.type !== 'MultiPolygon') continue;
    const parts = z.geometry.coordinates
      .map(c => turf.polygon(c))
      .sort((a, b) => turf.area(b) - turf.area(a));
    const keep = [parts[0]];
    for (const part of parts.slice(1)) {
      const box = turf.bbox(part);
      const partPerimeter = perimeter(part);
      let best = -1, bestShared = 1, bestUnion = null; // need 1 m+ of shared edge
      for (let oi = 0; oi < zones.length; oi++) {
        if (oi === zi) continue;
        const o = zones[oi];
        const ob = turf.bbox(o);
        if (ob[0] > box[2] || box[0] > ob[2] || ob[1] > box[3] || box[1] > ob[3]) continue;
        let u = null;
        try { u = turf.union(o, part); } catch { u = null; }
        if (!u || u.geometry.type !== o.geometry.type) continue; // only touching at a point
        const shared = (perimeter(o) + partPerimeter - perimeter(u)) / 2;
        if (shared > bestShared) { bestShared = shared; best = oi; bestUnion = u; }
      }
      if (best < 0) { keep.push(part); continue; }
      zones[best] = { ...zones[best], geometry: bestUnion.geometry };
      moved++;
    }
    zones[zi] = {
      ...z,
      geometry: keep.length === 1
        ? keep[0].geometry
        : { type: 'MultiPolygon', coordinates: keep.map(k => k.geometry.coordinates) },
    };
  }
  return moved;
}
