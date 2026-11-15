import * as turf from '@turf/turf';

// PROTOTYPE — nothing in the live app imports this file. Production zone
// generation is grid.js (see SearchDetail.jsx). Do not wire this in until it
// has been field-tested on a test version (Jack, 2026-11-15).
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
//   5. trace each cluster's outline and clip it to the boundary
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
 * @returns {{ zones: Feature[], stats: object }}
 */
export function cellZones(boundary, zoneCount, { streetLines = [], barrierLines = [], cellsPerZone = CELLS_PER_ZONE } = {}) {
  const count = Math.max(1, Math.floor(zoneCount));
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
          if (ci !== undefined) cells[ci].effort += len / parts;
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
  let zoneTotal = 0;
  compList.forEach((list, ci) => {
    const k = Math.min(alloc[ci], list.length);
    const labels = k <= 1 ? new Int32Array(list.length) : clusterBalanced(list, cells, k, compEffort[ci], cellArea);
    list.forEach((i, m) => { cells[i].zone = zoneTotal + labels[m]; });
    zoneTotal += k;
  });
  repairContiguity(cells, nb, blocked);

  // ---- 6. outlines ---------------------------------------------------------
  const byZone = new Map();
  for (let i = 0; i < n; i++) {
    if (!byZone.has(cells[i].zone)) byZone.set(cells[i].zone, []);
    byZone.get(cells[i].zone).push(i);
  }
  const zones = [];
  let multipart = 0;
  for (const list of byZone.values()) {
    const geometry = traceOutline(list, cells, index, R, toLngLat);
    let clipped = null;
    try { clipped = turf.intersect(turf.feature(geometry), boundary); } catch { clipped = null; }
    if (!clipped || turf.area(clipped) < 1) continue;
    if (clipped.geometry.type === 'MultiPolygon') multipart++;
    clipped.properties = {
      effort: Math.round(list.reduce((s, i) => s + cells[i].effort, 0)),
      cells: list.length,
    };
    zones.push(clipped);
  }

  return {
    zones,
    stats: {
      cellRadiusM: Math.round(R * 10) / 10,
      cells: n,
      compartments: compList.length,
      cutLinks,
      mergedAcrossBarrier,
      multipart,
    },
  };
}

// Capacity-constrained k-means (a power diagram): each cell joins the centre
// minimising dist² − λ. λ rises for clusters under their effort target and
// falls for those over, so clusters end up effort-balanced while staying
// near-convex. Deterministic — farthest-point seeding, no Math.random.
function clusterBalanced(list, cells, k, effortSum, cellArea) {
  const m = list.length;
  const xs = list.map(i => cells[i].x), ys = list.map(i => cells[i].y), es = list.map(i => cells[i].effort);
  const target = effortSum / k;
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
    for (let c = 0; c < k; c++) score = Math.max(score, Math.abs(load[c] - target) / target);
    // Favour later (more geometrically settled) iterations on near-ties.
    if (score < bestScore - 1e-9 || (it > KMEANS_ITERATIONS / 2 && score <= bestScore * 1.05)) {
      bestScore = Math.min(score, bestScore);
      best = Int32Array.from(labels);
    }
    for (let c = 0; c < k; c++) {
      if (cnt[c]) { cx[c] = sx[c] / cnt[c]; cy[c] = sy[c] / cnt[c]; }
      lambda[c] += eta * scale * Math.max(-1, Math.min(1, (target - load[c]) / target));
    }
    eta = Math.max(0.05, eta * 0.97);
  }
  return best ?? labels;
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
// them into rings. Edges run counter-clockwise around their own cell, so outer
// rings come out counter-clockwise and holes clockwise.
function traceOutline(list, cells, index, R, toLngLat) {
  const zone = cells[list[0]].zone;
  const next = new Map(); // start vertex key -> { to, x, y } (end vertex)
  const pos = new Map();
  for (const i of list) {
    const { q, r } = cells[i];
    const offs = q & 1 ? NEIGHBOR_ODD : NEIGHBOR_EVEN;
    const Y = 2 * r + (q & 1);
    for (let d = 0; d < 6; d++) {
      const j = index.get(`${q + offs[d][0]},${r + offs[d][1]}`);
      if (j !== undefined && cells[j].zone === zone) continue;
      const a = VERTEX_OFFSETS[d], b = VERTEX_OFFSETS[(d + 1) % 6];
      const ka = `${3 * q + a[0]},${Y + a[1]}`, kb = `${3 * q + b[0]},${Y + b[1]}`;
      pos.set(ka, [(3 * q + a[0]) * (R / 2), (Y + a[1]) * ((SQRT3 * R) / 2)]);
      pos.set(kb, [(3 * q + b[0]) * (R / 2), (Y + b[1]) * ((SQRT3 * R) / 2)]);
      next.set(ka, kb);
    }
  }
  const rings = [];
  while (next.size) {
    const start = next.keys().next().value;
    const ring = [];
    let k = start;
    do {
      ring.push(pos.get(k));
      const to = next.get(k);
      next.delete(k);
      k = to;
    } while (k !== start && k !== undefined);
    ring.push(ring[0]);
    rings.push(ring);
  }
  const signedArea = ring => {
    let s = 0;
    for (let i = 0; i + 1 < ring.length; i++) s += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
    return s / 2;
  };
  const outers = [], holes = [];
  for (const ring of rings) (signedArea(ring) > 0 ? outers : holes).push(ring);
  const polys = outers.map(o => [o]);
  for (const h of holes) {
    const owner = polys.find(p => inRing(h[0][0], h[0][1], p[0])) ?? polys[0];
    owner?.push(h);
  }
  const out = polys.map(p => p.map(ring => ring.map(toLngLat)));
  return out.length === 1
    ? { type: 'Polygon', coordinates: out[0] }
    : { type: 'MultiPolygon', coordinates: out };
}
