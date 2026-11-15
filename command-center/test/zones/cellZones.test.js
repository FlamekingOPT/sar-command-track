import { describe, it, expect } from 'vitest';
import * as turf from '@turf/turf';
import { cellZones } from '../../src/zones/cellZones';

// ~2 km × 2 km square in West LA.
const W = -118.42, S = 34.04, E = -118.398, N = 34.058;
const square = turf.bboxPolygon([W, S, E, N]);

// Even street grid: `rows` east-west and `cols` north-south lines.
function streetGrid(bbox, rows, cols) {
  const [w, s, e, n] = bbox;
  const lines = [];
  for (let i = 0; i <= rows; i++) {
    const lat = s + ((n - s) * i) / rows;
    lines.push(turf.lineString([[w, lat], [e, lat]]));
  }
  for (let i = 0; i <= cols; i++) {
    const lng = w + ((e - w) * i) / cols;
    lines.push(turf.lineString([[lng, s], [lng, n]]));
  }
  return lines;
}

function overlapArea(zones) {
  let total = 0;
  for (let i = 0; i < zones.length; i++) {
    for (let j = i + 1; j < zones.length; j++) {
      let x = null;
      try { x = turf.intersect(zones[i], zones[j]); } catch { x = null; }
      if (x) total += turf.area(x);
    }
  }
  return total;
}

describe('cellZones', () => {
  const streets = streetGrid([W, S, E, N], 16, 16);

  it('returns exactly the requested number of zones', () => {
    const { zones } = cellZones(square, 12, { streetLines: streets });
    expect(zones).toHaveLength(12);
  });

  it('covers the whole boundary with no overlap', () => {
    const { zones } = cellZones(square, 12, { streetLines: streets });
    const covered = zones.reduce((s, z) => s + turf.area(z), 0);
    const area = turf.area(square);
    expect(covered / area).toBeGreaterThan(0.999);
    expect(covered / area).toBeLessThan(1.001);
    expect(overlapArea(zones) / area).toBeLessThan(1e-6);
  });

  it('covers an irregular concave boundary', () => {
    const lShape = turf.polygon([[
      [W, S], [E, S], [E, 34.047], [-118.41, 34.047], [-118.41, N], [W, N], [W, S],
    ]]);
    const { zones } = cellZones(lShape, 9, { streetLines: streets });
    const covered = zones.reduce((s, z) => s + turf.area(z), 0);
    expect(covered / turf.area(lShape)).toBeGreaterThan(0.999);
    expect(covered / turf.area(lShape)).toBeLessThan(1.001);
  });

  it('balances zones by street effort', () => {
    const { zones } = cellZones(square, 12, { streetLines: streets });
    const efforts = zones.map(z => z.properties.effort);
    expect(Math.max(...efforts) / Math.min(...efforts)).toBeLessThan(1.5);
  });

  it('gives dense areas smaller zones', () => {
    // West half has 4x the street density of the east half.
    const mid = (W + E) / 2;
    const dense = [...streetGrid([W, S, mid, N], 32, 16), ...streetGrid([mid, S, E, N], 8, 4)];
    const { zones } = cellZones(square, 12, { streetLines: dense });
    const west = zones.filter(z => turf.centroid(z).geometry.coordinates[0] < mid);
    const east = zones.filter(z => turf.centroid(z).geometry.coordinates[0] >= mid);
    expect(west.length).toBeGreaterThan(east.length);
  });

  it('never lets a zone straddle a barrier', () => {
    const midLng = (W + E) / 2;
    const freeway = turf.lineString([[midLng, S - 0.01], [midLng, N + 0.01]]);
    const { zones, stats } = cellZones(square, 10, { streetLines: streets, barrierLines: [freeway] });
    expect(stats.compartments).toBe(2);
    // One hexagon of slack: outlines follow cell edges, not the line itself.
    const slackDeg = (stats.cellRadiusM * 2) / 92000;
    for (const z of zones) {
      const [w, , e] = turf.bbox(z);
      const westSide = e <= midLng + slackDeg;
      const eastSide = w >= midLng - slackDeg;
      expect(westSide || eastSide).toBe(true);
    }
  });

  it('gives a streetless area zones too (open ground still has effort)', () => {
    const { zones } = cellZones(square, 8, { streetLines: [] });
    expect(zones).toHaveLength(8);
    const covered = zones.reduce((s, z) => s + turf.area(z), 0);
    expect(covered / turf.area(square)).toBeGreaterThan(0.999);
  });

  it('is deterministic', () => {
    const a = cellZones(square, 12, { streetLines: streets }).zones.map(z => JSON.stringify(z.geometry));
    const b = cellZones(square, 12, { streetLines: streets }).zones.map(z => JSON.stringify(z.geometry));
    expect(a).toEqual(b);
  });

  it('returns single-part zones on a simple boundary', () => {
    const { zones, stats } = cellZones(square, 12, { streetLines: streets });
    expect(stats.multipart).toBe(0);
    expect(zones.every(z => z.geometry.type === 'Polygon')).toBe(true);
  });
});
