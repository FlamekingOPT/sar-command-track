// Thin strips. Zone notes 2026-12-12 (West LA boundary): "keep this as a
// straight line not stray sliver", "unnecessary sliver", "sliver" — each a
// strip of a zone narrower than a city block, left where a border followed
// one street while the search edge or a parallel street ran just beside it.
// These are narrower than a grid cell, so they only exist in the finished
// outlines; this works on the outlines.
//
// A strip is whatever part of a zone disappears when the zone is shrunk by
// half the strip width and grown back. Each strip is cut off straight across
// its root and given to the neighbouring zone it runs alongside.
import * as turf from '@turf/turf';

export const STRIP_WIDTH_M = 64;       // narrower than this is a strip
const STRIP_MIN_AREA_M2 = 1200;        // smaller than this is just a corner
const STRIP_MIN_LENGTH_RATIO = 1.5;    // a strip is longer than it is wide
const STRIP_MAX_ZONE_SHARE = 0.2;      // never give away more of a zone than this
const LIP_M = 2;                       // slack for the shrink-and-grow rounding
const TOUCH_M = 4;

const polygonsOf = f => !f ? []
  : f.geometry.type === 'Polygon' ? [turf.polygon(f.geometry.coordinates)]
  : f.geometry.coordinates.map(c => turf.polygon(c));
const buffer = (f, metres) => {
  try { return turf.buffer(f, metres / 1000, { units: 'kilometers', steps: 8 }) ?? null; } catch { return null; }
};
const safe = fn => { try { return fn() ?? null; } catch { return null; } };

// The thin strips of one zone, as polygons whose sides lie on the zone's own outline.
export function findThinStrips(zone, width = STRIP_WIDTH_M) {
  if (zone.geometry.type !== 'Polygon') return [];
  const zoneArea = turf.area(zone);
  const core = buffer(zone, -width / 2);
  if (!core || turf.area(core) < 0.3 * zoneArea) return []; // the whole zone is thin: leave it alone
  const opened = buffer(core, width / 2 + LIP_M);
  if (!opened) return [];
  const strips = [];
  for (const rough of polygonsOf(safe(() => turf.difference(zone, opened)))) {
    const area = turf.area(rough);
    if (area < STRIP_MIN_AREA_M2 || area > STRIP_MAX_ZONE_SHARE * zoneArea) continue;
    const length = turf.length(turf.polygonToLine(rough), { units: 'kilometers' }) * 500; // half the outline
    if (length < STRIP_MIN_LENGTH_RATIO * (area / length)) continue;
    // Grow the rough piece back over the lip, keeping to the zone.
    const grown = buffer(rough, LIP_M + 1);
    const piece = grown && polygonsOf(safe(() => turf.intersect(zone, grown))).sort((a, b) => turf.area(b) - turf.area(a))[0];
    if (piece) strips.push(piece);
  }
  return strips;
}

// Points every ~15 m along lines a strip must not be handed across
// (barriers and main roads).
export function wallPoints(lines) {
  const pts = [];
  for (const line of lines) {
    const g = line.geometry;
    const parts = g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : [];
    for (const part of parts) {
      for (let i = 0; i + 1 < part.length; i++) {
        const [ax, ay] = part[i], [bx, by] = part[i + 1];
        const metres = Math.hypot((bx - ax) * 111320 * Math.cos(ay * Math.PI / 180), (by - ay) * 110574);
        const n = Math.max(1, Math.round(metres / 15));
        for (let k = 0; k < n; k++) pts.push([ax + ((bx - ax) * (k + 0.5)) / n, ay + ((by - ay) * (k + 0.5)) / n]);
      }
    }
  }
  return pts;
}

// Hand every thin strip to the neighbouring zone it touches most. Changes
// the zones' geometry in place; returns how many strips moved. A hand-over
// is dropped if it would break either zone into pieces or change the total
// area, and a strip is never handed across a wall (see wallPoints).
export function handOverThinStrips(zones, { width = STRIP_WIDTH_M, walls = [] } = {}) {
  let moved = 0;
  const boxes = zones.map(z => turf.bbox(z));
  for (let zi = 0; zi < zones.length; zi++) {
    for (const strip of findThinStrips(zones[zi], width)) {
      const reach = buffer(strip, TOUCH_M);
      if (!reach) continue;
      const rb = turf.bbox(reach);
      let into = -1, most = 0;
      for (let ni = 0; ni < zones.length; ni++) {
        const b = boxes[ni];
        if (ni === zi || b[0] > rb[2] || b[2] < rb[0] || b[1] > rb[3] || b[3] < rb[1]) continue;
        const touch = safe(() => turf.intersect(zones[ni], reach));
        const a = touch ? turf.area(touch) : 0;
        if (a <= most) continue;
        // A wall between the strip and this zone runs through where they touch.
        let onWall = 0;
        const tb = turf.bbox(touch);
        for (const p of walls) {
          if (p[0] < tb[0] || p[0] > tb[2] || p[1] < tb[1] || p[1] > tb[3]) continue;
          if (turf.booleanPointInPolygon(p, touch) && ++onWall >= 3) break;
        }
        if (onWall >= 3) continue;
        most = a; into = ni;
      }
      // It must run alongside the other zone, not merely meet it at a corner.
      if (into < 0 || most < TOUCH_M * Math.sqrt(turf.area(strip)) * 0.8) continue;
      const giver = safe(() => turf.difference(zones[zi], strip));
      const taker = safe(() => turf.union(zones[into], strip));
      if (!giver || !taker) continue;
      const giverPart = onePolygon(giver), takerPart = onePolygon(taker);
      if (!giverPart || !takerPart) continue;
      const before = turf.area(zones[zi]) + turf.area(zones[into]);
      if (Math.abs(turf.area(giverPart) + turf.area(takerPart) - before) > 1e-4 * before) continue;
      zones[zi].geometry = giverPart.geometry;
      zones[into].geometry = takerPart.geometry;
      boxes[zi] = turf.bbox(zones[zi]);
      boxes[into] = turf.bbox(zones[into]);
      moved++;
    }
  }
  return moved;
}

// A single polygon without pin-holes, or null when the shape is really in pieces.
function onePolygon(f) {
  const parts = polygonsOf(f).sort((a, b) => turf.area(b) - turf.area(a));
  if (!parts.length) return null;
  const total = parts.reduce((t, p) => t + turf.area(p), 0);
  if (turf.area(parts[0]) < 0.9999 * total) return null;
  const rings = parts[0].geometry.coordinates;
  const kept = [rings[0], ...rings.slice(1).filter(r => turf.area(turf.polygon([r])) > 50)];
  return turf.polygon(kept);
}
