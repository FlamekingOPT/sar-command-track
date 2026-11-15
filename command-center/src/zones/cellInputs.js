import * as turf from '@turf/turf';
import { paddedBbox } from './subdivider';
import { cacheTileKeys, STREET_TILE_BASE, queryOverpass, buildQuery } from './overpass';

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

// Cached street tiles first, live Overpass for any tile the cache lacks.
export async function fetchCellInputs(boundary, { onProgress } = {}) {
  const tiles = cacheTileKeys(paddedBbox(boundary));
  const wayById = new Map();
  let fromOverpass = 0;
  for (let i = 0; i < tiles.length; i++) {
    onProgress?.(i, tiles.length);
    let data = null;
    try {
      const resp = await fetch(`${STREET_TILE_BASE}/${tiles[i].key}.json`);
      // A missing tile on an SPA-style host can come back as index.html.
      if (resp.ok && (resp.headers.get('content-type') ?? '').includes('json')) data = await resp.json();
    } catch { /* cache unreachable — fall through to live Overpass */ }
    if (!data) {
      try {
        data = await queryOverpass(buildQuery(tiles[i].bbox, 'full'));
        fromOverpass++;
      } catch (err) {
        throw new Error(`Map data unavailable for tile ${i + 1} of ${tiles.length}: ${err.message}`);
      }
    }
    for (const el of data.elements ?? []) {
      if (el.type !== 'way' || !el.geometry || el.geometry.length < 2) continue;
      const key = el.id ?? `anon-${wayById.size}`;
      if (!wayById.has(key)) wayById.set(key, el);
    }
  }
  onProgress?.(tiles.length, tiles.length);
  return { ...classifyForCells([...wayById.values()]), tiles: tiles.length, fromOverpass };
}
