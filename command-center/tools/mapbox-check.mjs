// Manual check of the Mapbox street source against real tiles (test version
// tooling, not part of the app):
//   node tools/mapbox-check.mjs [west south east north zones]
// Reads VITE_MAPBOX_TOKEN from command-center/.env. Prints timing and
// generator stats for the box; never prints the token.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as turf from '@turf/turf';
import { fetchMapboxWays } from '../src/zones/mapboxStreets.js';
import { cellZones } from '../src/zones/cellZones.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const env = fs.readFileSync(path.join(here, '..', '.env'), 'utf8');
const token = env.match(/^VITE_MAPBOX_TOKEN=(.+)$/m)?.[1]?.trim();
if (!token) throw new Error('VITE_MAPBOX_TOKEN not found in command-center/.env');

const args = process.argv.slice(2).map(Number);
const [west, south, east, north] = args.length >= 4 ? args : [-87.66, 41.90, -87.63, 41.92];
const count = args[4] || 25;
const boundary = turf.bboxPolygon([west, south, east, north]);

const BARRIER_HIGHWAYS = new Set(['motorway', 'trunk']);
const BARRIER_WATERWAYS = new Set(['river', 'canal']);
const NOT_WALKED = new Set(['motorway', 'motorway_link', 'trunk', 'trunk_link']);

let t = Date.now();
const { elements } = await fetchMapboxWays([west - 0.004, south - 0.003, east + 0.004, north + 0.003], token);
console.log(`fetched ${elements.length} ways in ${Date.now() - t} ms`);
const streetLines = [], barrierLines = [];
for (const el of elements) {
  const line = turf.lineString(el.geometry.map(p => [p.lon, p.lat]));
  const hw = el.tags.highway, ww = el.tags.waterway;
  if ((BARRIER_HIGHWAYS.has(hw) || BARRIER_WATERWAYS.has(ww)) && !el.tags.tunnel) barrierLines.push(line);
  if (hw && !NOT_WALKED.has(hw)) streetLines.push(line);
}
console.log(`${streetLines.length} streets, ${barrierLines.length} barrier lines`);

for (const snapToStreets of [false, true]) {
  t = Date.now();
  const { zones, stats } = cellZones(boundary, count, { streetLines, barrierLines, snapToStreets });
  const efforts = zones.map(z => z.properties.effort);
  const area = turf.area(boundary);
  const covered = zones.reduce((s, z) => s + turf.area(z), 0);
  console.log(`snap=${snapToStreets}: ${zones.length} zones in ${Date.now() - t} ms, coverage ${(100 * covered / area).toFixed(2)}%, `
    + `spread ${(Math.max(...efforts) / Math.min(...efforts)).toFixed(2)}`, JSON.stringify(stats));
}
