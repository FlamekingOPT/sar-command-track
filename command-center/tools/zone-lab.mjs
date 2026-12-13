// Offline zone lab: runs the PROTOTYPE cell generator and the LIVE grid
// generator over real cached street tiles and prints comparable quality
// numbers, plus a standalone HTML map for eyeballing the result.
//
//   node tools/zone-lab.mjs [--tiles <dir>] [--out <dir>]
//
// Touches nothing live: no Firestore, no network, no app wiring.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as turf from '@turf/turf';
const { cellZones } = await import(process.env.ZONE_GEN ?? '../src/zones/cellZones.js');
import { gridZones } from '../src/zones/grid.js';
// Lab-only numbering (north to south, then west to east). The app's own
// orderZonesForNumbering lives in subdivider.js, which plain Node cannot load
// (extensionless imports).
const orderZonesForNumbering = zones => zones
  .map(z => ({ z, c: turf.centroid(z).geometry.coordinates }))
  .sort((p, q) => (Math.round(q.c[1] / 0.004) - Math.round(p.c[1] / 0.004)) || (p.c[0] - q.c[0]))
  .map(o => o.z);

const here = path.dirname(fileURLToPath(import.meta.url));
const arg = name => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };
const TILE_DIR = arg('--tiles') ?? path.join(here, '..', 'public', 'street-tiles');
const OUT_DIR = arg('--out') ?? path.join(here, '..', 'zone-lab-out');
const TILE_SIZE_DEG = 0.05;

// Hand-drawn test boundaries, picked for the failure cases in docs/HANDOFF.md.
const CASES = [
  { name: 'Mid-City / Hancock Park / Koreatown west (zone notes 2026-12-13 #4-5, exact boundary)', count: 83, ring: [
    [-118.368803, 34.092808], [-118.366922, 34.036516], [-118.298265, 34.039244], [-118.309551, 34.092808], [-118.368803, 34.092808]] },
  { name: 'Beverly Hills flats: Wilshire / Charleville (zone notes 2026-12-13, exact boundary)', count: 25, ring: [
    [-118.411523, 34.069148], [-118.37041, 34.070215], [-118.368608, 34.049949], [-118.403026, 34.05251], [-118.409463, 34.058056], [-118.411523, 34.069148]] },
  { name: 'Mid-Wilshire: Olympic / Pico / San Vicente (zone notes 2026-12-12, approx.)', count: 25, ring: [
    [-118.3662, 34.0782], [-118.3309, 34.0805], [-118.3230, 34.0535], [-118.3645, 34.0441], [-118.3662, 34.0782]] },
  { name: 'Pico-Robertson / Beverly Hills grid (test search 2026-12-12, approx.)', count: 20, ring: [
    [-118.3995, 34.0445], [-118.3685, 34.0445], [-118.3685, 34.0765], [-118.3995, 34.0765], [-118.3995, 34.0445]] },
  { name: 'Beverly Hills + LA Country Club (streetless golf course)', count: 35, ring: [
    [-118.4290, 34.0610], [-118.4050, 34.0570], [-118.3840, 34.0625], [-118.3800, 34.0790],
    [-118.3920, 34.0900], [-118.4130, 34.0885], [-118.4300, 34.0800], [-118.4290, 34.0610]] },
  { name: 'West LA across the 405', count: 40, ring: [
    [-118.4720, 34.0330], [-118.4450, 34.0260], [-118.4200, 34.0340], [-118.4180, 34.0560],
    [-118.4380, 34.0640], [-118.4650, 34.0590], [-118.4720, 34.0330]] },
  { name: 'Downtown + LA River + 101/110/10', count: 50, ring: [
    [-118.2650, 34.0330], [-118.2300, 34.0280], [-118.2100, 34.0400], [-118.2120, 34.0680],
    [-118.2400, 34.0740], [-118.2640, 34.0620], [-118.2650, 34.0330]] },
  { name: 'Hollywood Hills (sparse canyon roads)', count: 30, ring: [
    [-118.3900, 34.1000], [-118.3400, 34.0990], [-118.3300, 34.1200], [-118.3500, 34.1340],
    [-118.3850, 34.1300], [-118.3900, 34.1000]] },
];

const BARRIER_HIGHWAYS = new Set(['motorway', 'trunk']);
const BARRIER_WATERWAYS = new Set(['river', 'canal']);
const MAJOR_HIGHWAYS = new Set(['primary', 'secondary']);
const NOT_WALKED = new Set(['motorway', 'motorway_link', 'trunk', 'trunk_link']);

function loadStreets(boundary) {
  const [w, s, e, n] = turf.bbox(turf.buffer(boundary, 0.3, { units: 'kilometers' }));
  const ways = new Map();
  let missing = 0;
  for (let iy = Math.floor(s / TILE_SIZE_DEG); iy <= Math.floor(n / TILE_SIZE_DEG); iy++) {
    for (let ix = Math.floor(w / TILE_SIZE_DEG); ix <= Math.floor(e / TILE_SIZE_DEG); ix++) {
      const file = path.join(TILE_DIR, `tile_${ix}_${iy}.json`);
      if (!fs.existsSync(file)) { missing++; continue; }
      for (const el of JSON.parse(fs.readFileSync(file, 'utf8')).elements) {
        if (el.type === 'way' && el.geometry?.length >= 2 && !ways.has(el.id)) ways.set(el.id, el);
      }
    }
  }
  const streetLines = [], barrierLines = [];
  for (const el of ways.values()) {
    const line = turf.lineString(el.geometry.map(p => [p.lon, p.lat]), { highway: el.tags?.highway, waterway: el.tags?.waterway, major: MAJOR_HIGHWAYS.has(el.tags?.highway), rank: el.tags?.highway === 'primary' ? 2 : 1 });
    const hw = el.tags?.highway, ww = el.tags?.waterway;
    const tunnel = el.tags?.tunnel && el.tags.tunnel !== 'no';
    if ((BARRIER_HIGHWAYS.has(hw) || BARRIER_WATERWAYS.has(ww)) && !tunnel) barrierLines.push(line);
    if (hw && !NOT_WALKED.has(hw)) streetLines.push(line);
  }
  return { streetLines, barrierLines, missing };
}

// Points every `stepM` along the lines, each carrying the length it stands for.
function samplePoints(lines, stepM) {
  const pts = [];
  for (const line of lines) {
    const c = line.geometry.coordinates;
    for (let i = 0; i + 1 < c.length; i++) {
      const len = turf.distance(c[i], c[i + 1], { units: 'meters' });
      if (!len) continue;
      const parts = Math.max(1, Math.round(len / stepM));
      for (let k = 0; k < parts; k++) {
        const t = (k + 0.5) / parts;
        pts.push([c[i][0] + (c[i + 1][0] - c[i][0]) * t, c[i][1] + (c[i + 1][1] - c[i][1]) * t, len / parts]);
      }
    }
  }
  return pts;
}

function metersInside(zone, pts) {
  const [w, s, e, n] = turf.bbox(zone);
  let total = 0;
  for (const [x, y, len] of pts) {
    if (x < w || x > e || y < s || y > n) continue;
    if (turf.booleanPointInPolygon([x, y], zone)) total += len;
  }
  return total;
}

// Distance (metres) from a lng/lat point to the nearest of `lines`, via a
// bucketed segment index in a local flat projection.
function nearestLineIndex(lines, boundary) {
  const [w, s, e, n] = turf.bbox(boundary);
  const lng0 = (w + e) / 2, lat0 = (s + n) / 2;
  const kx = 111320 * Math.cos((lat0 * Math.PI) / 180), ky = 110574;
  const xy = ([lng, lat]) => [(lng - lng0) * kx, (lat - lat0) * ky];
  const G = 40;
  const buckets = new Map();
  for (const line of lines) {
    const c = line.geometry.coordinates.map(xy);
    for (let i = 0; i + 1 < c.length; i++) {
      const seg = [c[i][0], c[i][1], c[i + 1][0], c[i + 1][1]];
      const gx0 = Math.floor(Math.min(seg[0], seg[2]) / G), gx1 = Math.floor(Math.max(seg[0], seg[2]) / G);
      const gy0 = Math.floor(Math.min(seg[1], seg[3]) / G), gy1 = Math.floor(Math.max(seg[1], seg[3]) / G);
      if ((gx1 - gx0 + 1) * (gy1 - gy0 + 1) > 4000) continue;
      for (let gx = gx0; gx <= gx1; gx++) for (let gy = gy0; gy <= gy1; gy++) {
        const key = `${gx},${gy}`;
        let list = buckets.get(key);
        if (!list) buckets.set(key, (list = []));
        list.push(seg);
      }
    }
  }
  return (pt) => { // capped at G metres
    const [px, py] = xy(pt);
    const gx = Math.floor(px / G), gy = Math.floor(py / G);
    let best = G * G;
    for (let ix = gx - 1; ix <= gx + 1; ix++) for (let iy = gy - 1; iy <= gy + 1; iy++) {
      for (const [ax, ay, bx, by] of buckets.get(`${ix},${iy}`) ?? []) {
        const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
        let t = len2 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const d = (px - ax - dx * t) ** 2 + (py - ay - dy * t) ** 2;
        if (d < best) best = d;
      }
    }
    return Math.sqrt(best);
  };
}

// Share of zone-to-zone edge length that lies on a street or barrier line
// (within 6 m). Edge along the search boundary itself is not counted.
function edgeOnStreetPct(zones, boundary, distToLine) {
  const distToBoundary = nearestLineIndex(turf.flatten(turf.polygonToLine(boundary)).features, boundary);
  let on = 0, total = 0;
  for (const z of zones) {
    for (const pt of samplePoints(turf.flatten(turf.polygonToLine(z)).features, 10)) {
      if (distToBoundary(pt) < 8) continue;
      total += pt[2];
      if (distToLine(pt) <= 6) on += pt[2];
    }
  }
  return total ? +(100 * on / total).toFixed(1) : 0;
}

const median = a => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const iq = poly => { const p = turf.length(turf.polygonToLine(poly), { units: 'meters' }); return p ? (4 * Math.PI * turf.area(poly)) / (p * p) : 0; };

// Corners per zone: outline turns sharper than 30 degrees (after dropping
// points within 2 m of a straight line).
function turnsOf(zone) {
  let s = zone;
  try { s = turf.simplify(zone, { tolerance: 0.00002, highQuality: true }); } catch { s = zone; }
  let turns = 0;
  for (const poly of (s.geometry.type === 'MultiPolygon' ? s.geometry.coordinates : [s.geometry.coordinates])) {
    for (const ring of poly) {
      const m = ring.length - 1;
      for (let i = 0; i < m; i++) {
        const b1 = turf.bearing(ring[(i + m - 1) % m], ring[i]), b2 = turf.bearing(ring[i], ring[(i + 1) % m]);
        if (Math.abs(((b2 - b1 + 540) % 360) - 180) > 30) turns++;
      }
    }
  }
  return turns;
}

function measure(zones, boundary, streetPts, barrierPts, distToLine, majorPts = [], primaryPts = []) {
  const area = turf.area(boundary);
  const covered = zones.reduce((s, z) => s + turf.area(z), 0);
  let overlap = 0;
  const boxes = zones.map(z => turf.bbox(z));
  for (let i = 0; i < zones.length; i++) {
    for (let j = i + 1; j < zones.length; j++) {
      const a = boxes[i], b = boxes[j];
      if (a[0] > b[2] || b[0] > a[2] || a[1] > b[3] || b[1] > a[3]) continue;
      let x = null;
      try { x = turf.intersect(zones[i], zones[j]); } catch { x = null; }
      if (x) overlap += turf.area(x);
    }
  }
  // Effort measured independently of either generator: walkable street metres
  // inside the finished polygon + the same open-ground allowance.
  const efforts = zones.map(z => metersInside(z, streetPts) + 0.018 * turf.area(z));
  const areas = zones.map(z => turf.area(z));
  // Shape: simplify first so hexagon zig-zag doesn't count against the cell
  // generator — same treatment for both methods.
  const iqs = zones.map(z => {
    let s = z;
    try { s = turf.simplify(z, { tolerance: 0.0005, highQuality: true }); } catch { s = z; }
    return iq(s);
  });
  // A zone "straddles" a barrier when 150 m+ of freeway/river runs through
  // its interior, more than 60 m from its own edge.
  let straddling = 0;
  zones.forEach(z => {
    let core = null;
    try { core = turf.buffer(z, -0.06, { units: 'kilometers' }); } catch { core = null; }
    if (core && turf.area(core) > 0 && metersInside(core, barrierPts) >= 150) straddling++;
  });
  // Main road (primary/secondary) running through a zone's interior, more
  // than 40 m from its own edge.
  let majorInside = 0, cutByMajor = 0, primaryInside = 0;
  zones.forEach(z => {
    let core = null;
    try { core = turf.buffer(z, -0.04, { units: 'kilometers' }); } catch { core = null; }
    const m = core && turf.area(core) > 0 ? metersInside(core, majorPts) : 0;
    majorInside += m;
    if (m && primaryPts.length) primaryInside += metersInside(core, primaryPts);
    if (m >= 150) cutByMajor++;
  });
  return {
    zones: zones.length,
    majorInsideM: Math.round(majorInside),
    primaryInsideM: Math.round(primaryInside),
    cutByMajor,
    turnsPerZone: +(zones.reduce((t, z) => t + turnsOf(z), 0) / zones.length).toFixed(1),
    iqMin: +Math.min(...iqs).toFixed(3),
    coveragePct: +(100 * covered / area).toFixed(2),
    overlapM2: Math.round(overlap),
    multipart: zones.filter(z => z.geometry.type === 'MultiPolygon').length,
    effortMaxOverMin: +(Math.max(...efforts) / Math.min(...efforts)).toFixed(2),
    effortMaxOverMedian: +(Math.max(...efforts) / median(efforts)).toFixed(2),
    areaMaxOverMin: +(Math.max(...areas) / Math.min(...areas)).toFixed(2),
    iqMedian: +median(iqs).toFixed(3),
    iqBelow045: iqs.filter(v => v < 0.45).length,
    straddlingBarrier: straddling,
    edgeOnStreetPct: edgeOnStreetPct(zones, boundary, distToLine),
  };
}

fs.mkdirSync(OUT_DIR, { recursive: true });
const view = [];
const ONLY = (process.env.LAB_ONLY ?? '').split(',').filter(Boolean).map(Number);
for (const c of CASES.filter((_, i) => !ONLY.length || ONLY.includes(i))) {
  const boundary = turf.polygon([c.ring]);
  const { streetLines, barrierLines, missing } = loadStreets(boundary);
  const streetPts = samplePoints(streetLines, 15);
  const barrierPts = samplePoints(barrierLines, 15);
  const majorPts = samplePoints(streetLines.filter(l => l.properties.major), 15);
  const primaryPts = samplePoints(streetLines.filter(l => l.properties.major && l.properties.rank === 2), 15);
  console.log(`\n=== ${c.name} — ${(turf.area(boundary) / 1e6).toFixed(1)} km², ${c.count} zones requested`);
  console.log(`    ${streetLines.length} street ways, ${barrierLines.length} barrier ways${missing ? `, ${missing} TILES MISSING` : ''}`);

  let t = Date.now();
  const grid = orderZonesForNumbering(gridZones(boundary, c.count));
  const gridMs = Date.now() - t;
  t = Date.now();
  const hex = cellZones(boundary, c.count, { streetLines, barrierLines, snapToStreets: false });
  const hexMs = Date.now() - t;
  const hexOrdered = orderZonesForNumbering(hex.zones);
  t = Date.now();
  const cell = cellZones(boundary, c.count, { streetLines, barrierLines, mainRoads: Number(process.env.LAB_MAINROADS) || (process.env.LAB_MAINROADS ?? 'balanced'), onlyProfile: process.env.LAB_PROFILE || undefined });
  const cellMs = Date.now() - t;
  const cellOrdered = orderZonesForNumbering(cell.zones);
  const distToLine = nearestLineIndex([...streetLines, ...barrierLines], boundary);

  const rows = {
    'grid (live)': { ms: gridMs, ...measure(grid, boundary, streetPts, barrierPts, distToLine, majorPts, primaryPts) },
    'cells, hexagon edges': { ms: hexMs, ...measure(hexOrdered, boundary, streetPts, barrierPts, distToLine, majorPts, primaryPts) },
    'cells, street edges': { ms: cellMs, ...measure(cellOrdered, boundary, streetPts, barrierPts, distToLine, majorPts, primaryPts) },
  };
  console.table(rows);
  console.log('    cell stats:', JSON.stringify(cell.stats));

  const pack = zones => zones.map((z, i) => ({ type: 'Feature', geometry: z.geometry, properties: { number: i + 1 } }));
  const clipBox = turf.bboxPolygon(turf.bbox(turf.buffer(boundary, 0.4, { units: 'kilometers' })));
  const nearBarriers = barrierLines.filter(l => turf.booleanIntersects(l, clipBox)).map(l => l.geometry);
  view.push({ name: c.name, count: c.count, boundary: boundary.geometry, barriers: nearBarriers, grid: pack(grid), hex: pack(hexOrdered), cells: pack(cellOrdered), rows, stats: cell.stats });
}

const html = `<!doctype html><html><head><meta charset="utf-8"><title>Zone Lab</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css">
<script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
<style>
html,body{margin:0;height:100%;font:14px system-ui,sans-serif}
#bar{position:absolute;z-index:1000;top:10px;left:50px;right:10px;background:#1e293bee;color:#f8fafc;padding:8px 12px;border-radius:8px;display:flex;flex-wrap:wrap;gap:10px;align-items:center}
#bar select,#bar button{font:inherit;padding:4px 8px}
#bar button.on{background:#f59e0b;border-color:#f59e0b}
#stats{position:absolute;z-index:1000;bottom:20px;left:10px;background:#fffffff2;padding:8px 10px;border-radius:8px;max-width:calc(100% - 20px);overflow:auto;box-shadow:0 2px 8px #0004}
#stats table{border-collapse:collapse;font-size:12px}#stats td,#stats th{padding:2px 8px;text-align:right;border-bottom:1px solid #e5e7eb}#stats th:first-child,#stats td:first-child{text-align:left}
#map{height:100%}.num{font-weight:700;font-size:12px;color:#111;text-shadow:0 0 3px #fff,0 0 3px #fff;white-space:nowrap}
</style></head><body>
<div id="bar"><b>Zone Lab</b> — test data only, not the live app
<select id="case"></select>
<button id="m-cells" class="on">Street edges (new)</button><button id="m-hex">Hexagon edges (before)</button><button id="m-grid">Grid (live today)</button>
<span>red = freeway / river</span></div>
<div id="map"></div><div id="stats"></div>
<script>
const DATA=${JSON.stringify(view)};
const map=L.map('map');L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,attribution:'© OpenStreetMap'}).addTo(map);
let layer=null,method='cells',ci=0;
const sel=document.getElementById('case');DATA.forEach((d,i)=>sel.add(new Option(d.name+' ('+d.count+' zones)',i)));
const COLORS=['#2563eb','#16a34a','#dc2626','#9333ea','#ea580c','#0891b2','#ca8a04','#db2777'];
function draw(fit){
  if(layer)layer.remove();const d=DATA[ci];layer=L.layerGroup().addTo(map);
  d[method].forEach((f,i)=>{const g=L.geoJSON(f,{style:{color:'#111827',weight:1.5,fillColor:COLORS[i%COLORS.length],fillOpacity:.3}}).addTo(layer);
    L.marker(g.getBounds().getCenter(),{interactive:false,icon:L.divIcon({className:'num',html:f.properties.number})}).addTo(layer);});
  d.barriers.forEach(b=>L.geoJSON(b,{style:{color:'#dc2626',weight:3}}).addTo(layer));
  const b=L.geoJSON(d.boundary,{style:{color:'#f59e0b',weight:3,dashArray:'6 4',fill:false}}).addTo(layer);
  if(fit)map.fitBounds(b.getBounds(),{paddingTopLeft:[20,70],paddingBottomRight:[20,20]});
  const keys=Object.keys(Object.values(d.rows)[0]);
  document.getElementById('stats').innerHTML='<table><tr><th></th>'+keys.map(k=>'<th>'+k+'</th>').join('')+'</tr>'+
    Object.entries(d.rows).map(([n,r])=>'<tr><td>'+n+'</td>'+keys.map(k=>'<td>'+r[k]+'</td>').join('')+'</tr>').join('')+'</table>';
  document.getElementById('m-cells').className=method==='cells'?'on':'';document.getElementById('m-grid').className=method==='grid'?'on':'';document.getElementById('m-hex').className=method==='hex'?'on':'';
}
sel.onchange=()=>{ci=+sel.value;draw(true)};
document.getElementById('m-cells').onclick=()=>{method='cells';draw(false)};
document.getElementById('m-hex').onclick=()=>{method='hex';draw(false)};
document.getElementById('m-grid').onclick=()=>{method='grid';draw(false)};
draw(true);setTimeout(()=>{map.invalidateSize();draw(true)},300);
</script></body></html>`;
fs.writeFileSync(path.join(OUT_DIR, 'zone-lab.html'), html);
fs.writeFileSync(path.join(OUT_DIR, 'zone-lab.json'), JSON.stringify(view));
console.log(`\nWrote ${path.join(OUT_DIR, 'zone-lab.html')}`);
