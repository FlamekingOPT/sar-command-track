import * as turf from '@turf/turf';
import { paddedBbox } from './subdivider';
import { cacheTileKeys, STREET_TILE_BASE } from './overpass';

// TEST VERSION ONLY — inputs for the cell-based zone prototype (cellZones.js).
// Reached only when the build sets VITE_ZONE_TEST=1 (see SearchDetail.jsx);
// the live build never calls this.

const BARRIER_HIGHWAYS = new Set(['motorway', 'trunk']);
const BARRIER_WATERWAYS = new Set(['river', 'canal']);
// Roads nobody searches on foot: they wall zones off but add no workload.
const NOT_WALKED = new Set(['motorway', 'motorway_link', 'trunk', 'trunk_link']);

// Same split the offline zone lab uses (tools/zone-lab.mjs), so lab results
// and test-site results are comparable.
export function classifyForCells(elements) {
  const streetLines = [];
  const barrierLines = [];
  for (const el of elements) {
    if (el.type !== 'way' || !el.geometry || el.geometry.length < 2) continue;
    const hw = el.tags?.highway;
    const ww = el.tags?.waterway;
    if (!hw && !ww) continue;
    const line = turf.lineString(el.geometry.map(p => [p.lon, p.lat]));
    const tunnel = el.tags?.tunnel && el.tags.tunnel !== 'no';
    if ((BARRIER_HIGHWAYS.has(hw) || BARRIER_WATERWAYS.has(ww)) && !tunnel) barrierLines.push(line);
    if (hw && !NOT_WALKED.has(hw)) streetLines.push(line);
  }
  return { streetLines, barrierLines };
}

// ---- live street data for areas the tile cache does not cover -------------
// Public Overpass servers are slow and flaky (field report 2026-11-15: every
// endpoint timed out on a 25 km² tile). So, compared with overpass.js:
//   - ask only for the ways the cell generator uses, and only for the part of
//     the tile the search boundary actually needs;
//   - ask several servers at once and take the first good answer;
//   - try twice; remember answers for the rest of the page session.
export const CELL_OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];
const CELL_OVERPASS_TIMEOUT_MS = 50000;
const CELL_OVERPASS_ROUNDS = 2;
const WANTED_HIGHWAYS = 'motorway|trunk|primary|secondary|tertiary|residential|living_street|unclassified|motorway_link|trunk_link|path|footway';

export function buildCellQuery([west, south, east, north]) {
  const box = `${south.toFixed(5)},${west.toFixed(5)},${north.toFixed(5)},${east.toFixed(5)}`;
  return `[out:json][timeout:40];
(
  way["highway"~"^(${WANTED_HIGHWAYS})$"](${box});
  way["waterway"~"^(river|canal)$"](${box});
);
out geom;`;
}

async function askOverpass(endpoint, query, signal) {
  const host = new URL(endpoint).host;
  const resp = await fetch(endpoint, {
    method: 'POST',
    body: `data=${encodeURIComponent(query)}`,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    signal,
  });
  if (!resp.ok) throw new Error(`${host} answered ${resp.status}`);
  let data;
  // An overloaded server can answer 200 with an HTML/XML error page.
  try { data = await resp.json(); } catch { throw new Error(`${host} sent an unreadable answer`); }
  if (!Array.isArray(data?.elements)) throw new Error(`${host} sent no data`);
  if (data.remark && /timed out|out of memory/i.test(data.remark)) throw new Error(`${host} ran out of time`);
  return data;
}

const liveCache = new Map(); // query -> data

export async function queryOverpassFast(query) {
  if (liveCache.has(query)) return liveCache.get(query);
  let lastError;
  for (let round = 0; round < CELL_OVERPASS_ROUNDS; round++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), CELL_OVERPASS_TIMEOUT_MS);
    try {
      const data = await Promise.any(CELL_OVERPASS_ENDPOINTS.map(ep => askOverpass(ep, query, controller.signal)));
      liveCache.set(query, data);
      return data;
    } catch (err) {
      const reasons = (err.errors ?? [err]).map(e => (e.name === 'AbortError' ? 'timed out' : e.message));
      lastError = new Error([...new Set(reasons)].join('; '));
    } finally {
      clearTimeout(timer);
      controller.abort(); // stop the slower servers once one has answered
    }
  }
  throw new Error(`no street-data server answered (${lastError?.message ?? 'unknown error'})`);
}

// Cached street tiles first, live Overpass for any tile the cache lacks.
export async function fetchCellInputs(boundary, { onProgress } = {}) {
  const need = paddedBbox(boundary);
  const tiles = cacheTileKeys(need);
  const wayById = new Map();
  const take = data => {
    for (const el of data.elements ?? []) {
      if (el.type !== 'way' || !el.geometry || el.geometry.length < 2) continue;
      const key = el.id ?? `anon-${wayById.size}`;
      if (!wayById.has(key)) wayById.set(key, el);
    }
  };
  let loaded = 0;
  onProgress?.(0, tiles.length);
  const cached = await Promise.all(tiles.map(async tile => {
    let data = null;
    try {
      const resp = await fetch(`${STREET_TILE_BASE}/${tile.key}.json`);
      // A missing tile on an SPA-style host can come back as index.html.
      if (resp.ok && (resp.headers.get('content-type') ?? '').includes('json')) data = await resp.json();
    } catch { /* cache unreachable — fall through to live Overpass */ }
    if (data) onProgress?.(++loaded, tiles.length);
    return data;
  }));
  // Everything the cache lacks goes to the live servers as ONE request for
  // the part of the search area those tiles cover (one slow answer, not one
  // per tile).
  let box = null;
  let fromOverpass = 0;
  cached.forEach((data, i) => {
    if (data) { take(data); return; }
    fromOverpass++;
    const t = tiles[i].bbox;
    const part = [Math.max(t[0], need[0]), Math.max(t[1], need[1]), Math.min(t[2], need[2]), Math.min(t[3], need[3])];
    box = box
      ? [Math.min(box[0], part[0]), Math.min(box[1], part[1]), Math.max(box[2], part[2]), Math.max(box[3], part[3])]
      : part;
  });
  if (box) {
    try {
      take(await queryOverpassFast(buildCellQuery(box)));
    } catch (err) {
      throw new Error(`Map data unavailable (${fromOverpass} of ${tiles.length} map tiles not in our cache): ${err.message}`);
    }
  }
  onProgress?.(tiles.length, tiles.length);
  return { ...classifyForCells([...wayById.values()]), tiles: tiles.length, fromOverpass };
}
