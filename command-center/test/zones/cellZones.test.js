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
    // (A column of zones may straddle the middle, so compare sizes, not counts.)
    const meanArea = list => list.reduce((t, z) => t + turf.area(z), 0) / list.length;
    expect(west.length).toBeGreaterThanOrEqual(east.length);
    expect(meanArea(west)).toBeLessThan(meanArea(east) * 0.8);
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

  // Share of zone-to-zone edge length lying on a line of the 16x16 street grid.
  function shareOnGridStreets(zones) {
    const tol = 0.00004; // ~4 m
    const dLat = (N - S) / 16, dLng = (E - W) / 16;
    const offGrid = (v, origin, step) => Math.abs((v - origin) / step - Math.round((v - origin) / step)) * step;
    let on = 0, total = 0;
    for (const z of zones) {
      const ring = z.geometry.coordinates[0];
      for (let i = 0; i + 1 < ring.length; i++) {
        const [x1, y1] = ring[i], [x2, y2] = ring[i + 1];
        const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
        const edge = 0.0002; // skip edges along the search boundary itself
        if (mx - W < edge || E - mx < edge || my - S < edge || N - my < edge) continue;
        const len = turf.distance([x1, y1], [x2, y2], { units: 'meters' });
        total += len;
        const onLat = [y1, y2, my].every(y => offGrid(y, S, dLat) < tol);
        const onLng = [x1, x2, mx].every(x => offGrid(x, W, dLng) < tol);
        if (onLat || onLng) on += len;
      }
    }
    return on / total;
  }

  it('puts most zone-to-zone edges on streets', () => {
    // Real street data has a shared point at every intersection; the border
    // can only turn a corner where one exists, so build the grid that way.
    const noded = [];
    for (let i = 0; i <= 16; i++) {
      const lat = S + ((N - S) * i) / 16, lng = W + ((E - W) * i) / 16;
      const row = [], col = [];
      for (let j = 0; j <= 16; j++) {
        row.push([W + ((E - W) * j) / 16, lat]);
        col.push([lng, S + ((N - S) * j) / 16]);
      }
      noded.push(turf.lineString(row), turf.lineString(col));
    }
    const snapped = cellZones(square, 12, { streetLines: noded });
    const hex = cellZones(square, 12, { streetLines: noded, snapToStreets: false });
    expect(snapped.stats.routedEdges).toBeGreaterThan(0);
    expect(snapped.stats.snappedCorners).toBeGreaterThan(0);
    expect(hex.stats.snappedCorners).toBe(0);
    expect(shareOnGridStreets(hex.zones)).toBeLessThan(0.2);
    expect(shareOnGridStreets(snapped.zones)).toBeGreaterThan(0.85);
  });

  it('turns corners even when streets cross without a shared point (vector-tile data)', () => {
    // `streets` is long straight lines with no point at the intersections.
    const { zones, stats } = cellZones(square, 12, { streetLines: streets });
    expect(stats.routedEdges).toBeGreaterThan(0);
    expect(shareOnGridStreets(zones)).toBeGreaterThan(0.85);
  });

  it('stays gap-free and overlap-free when snapping to diagonal, irregular streets', () => {
    const lines = [];
    for (let i = -20; i <= 20; i++) { // two skewed families crossing at odd angles
      const o = i * 0.0017;
      lines.push(turf.lineString([[W - 0.01, S + o], [E + 0.01, S + o + 0.021]]));
      lines.push(turf.lineString([[W + o, N + 0.01], [W + o + 0.013, S - 0.01]]));
    }
    const { zones, stats } = cellZones(square, 14, { streetLines: lines });
    expect(zones).toHaveLength(14);
    expect(stats.snappedCorners).toBeGreaterThan(0);
    const area = turf.area(square);
    const covered = zones.reduce((s, z) => s + turf.area(z), 0);
    expect(covered / area).toBeGreaterThan(0.999);
    expect(covered / area).toBeLessThan(1.001);
    expect(overlapArea(zones) / area).toBeLessThan(1e-6);
    expect(zones.every(z => z.geometry.type === 'Polygon')).toBe(true);
  });

  it('returns single-part zones on a simple boundary', () => {
    const { zones, stats } = cellZones(square, 12, { streetLines: streets });
    expect(stats.multipart).toBe(0);
    expect(zones.every(z => z.geometry.type === 'Polygon')).toBe(true);
  });

  // Metres of the given vertical line lying well inside zones (more than
  // 60 m from the zone's own west/east edge).
  function lineInsideZones(zones, lng) {
    const pad = 60 / 92000;
    let total = 0;
    for (const z of zones) {
      const [w, s0, e, n0] = turf.bbox(z);
      if (lng - w > pad && e - lng > pad) {
        const cut = turf.lineIntersect(z, turf.lineString([[lng, S - 0.01], [lng, N + 0.01]])).features.map(f => f.geometry.coordinates[1]);
        if (cut.length >= 2) total += (Math.max(...cut) - Math.min(...cut)) * 110574;
        else total += (n0 - s0) * 110574;
      }
    }
    return total;
  }

  describe('main roads', () => {
    // A main road a little off-centre: an even split would not put a border on it.
    const roadLng = W + (E - W) * 0.5625; // on the 9th of 16 street lines
    const road = turf.lineString([[roadLng, S], [roadLng, N]], { major: true });
    const withRoad = [...streets, road];

    it('keeps a main road on zone borders instead of inside zones', () => {
      const ignored = cellZones(square, 12, { streetLines: withRoad, mainRoads: 'off' });
      const held = cellZones(square, 12, { streetLines: withRoad });
      expect(lineInsideZones(held.zones, roadLng)).toBeLessThan(lineInsideZones(ignored.zones, roadLng) * 0.5);
      expect(held.stats.majorInsideM).toBeLessThan(600); // of a 2 km road
      expect(ignored.stats.majorInsideM).toBe(0); // 'off' does not even look for them
    });

    it('still returns every zone, gap-free, and reasonably even', () => {
      const { zones } = cellZones(square, 12, { streetLines: withRoad });
      expect(zones).toHaveLength(12);
      const covered = zones.reduce((t, z) => t + turf.area(z), 0);
      expect(covered / turf.area(square)).toBeGreaterThan(0.999);
      expect(overlapArea(zones) / turf.area(square)).toBeLessThan(1e-6);
      const efforts = zones.map(z => z.properties.effort);
      expect(Math.max(...efforts) / Math.min(...efforts)).toBeLessThan(1.6);
    });

    it('holds main roads as hard as the allowed workload spread permits', () => {
      const tight = cellZones(square, 12, { streetLines: withRoad, mainRoads: 1.01 });
      const loose = cellZones(square, 12, { streetLines: withRoad, mainRoads: 3 });
      // A generous limit is met by the strongest settings: main-road blocks,
      // tried both ways (smaller roads first or not), then checked against
      // the first straight-cut setting (three runs).
      expect(['blocks', 'blocks-any', 'grid']).toContain(loose.stats.mainRoadProfile);
      expect(loose.stats.profilesTried).toBe(3);
      expect(loose.stats.effortSpread).toBeLessThanOrEqual(3);
      // An impossible limit tries every setting and returns the most even result.
      expect(tight.stats.profilesTried).toBe(13);
      expect(tight.stats.effortSpread).toBeLessThanOrEqual(loose.stats.effortSpread + 1e-9);
      expect(tight.zones).toHaveLength(12);
      // The default limit is 1.7.
      expect(cellZones(square, 12, { streetLines: withRoad }).stats.maxSpreadAllowed).toBe(1.7);
    });

    it('main-road blocks: every area between main roads gets whole zones', () => {
      // A second main road, across the first: four blocks of unequal size.
      // (Allowed spread 3: the smallest block is one zone of 1.5 fair loads.)
      const crossLat = S + (N - S) * 0.5625;
      // Both run on past the edge of the search area, as real roads do.
      const cross = turf.lineString([[W - 0.01, crossLat], [E + 0.01, crossLat]], { major: true });
      const through = turf.lineString([[roadLng, S - 0.01], [roadLng, N + 0.01]], { major: true });
      const run = cellZones(square, 8, { streetLines: [...streets, through, cross], onlyProfile: 'blocks', mainRoads: 3 });
      expect(run.stats.mainRoadProfile).toBe('blocks');
      expect(run.stats.mainRoadBlocks).toBe(4);
      expect(run.zones).toHaveLength(8);
      expect(run.stats.majorInsideM).toBeLessThan(300); // of 4 km of main road
      expect(run.stats.effortSpread).toBeLessThanOrEqual(3);
      const covered = run.zones.reduce((sum, z) => sum + turf.area(z), 0);
      expect(covered / turf.area(square)).toBeGreaterThan(0.999);
      expect(overlapArea(run.zones) / turf.area(square)).toBeLessThan(1e-6);
    });

    it("shape 'roads' skips the straight-cut method and still covers the area", () => {
      const roads = cellZones(square, 12, { streetLines: withRoad, shape: 'roads', mainRoads: 3 });
      expect(roads.stats.mainRoadProfile).toBe('hard');
      expect(roads.zones).toHaveLength(12);
      const covered = roads.zones.reduce((sum, z) => sum + turf.area(z), 0);
      expect(covered / turf.area(square)).toBeGreaterThan(0.999);
      const squareRun = cellZones(square, 12, { streetLines: withRoad, mainRoads: 3 });
      const coveredSquare = squareRun.zones.reduce((sum, z) => sum + turf.area(z), 0);
      expect(coveredSquare / turf.area(square)).toBeGreaterThan(0.999);
      expect(overlapArea(squareRun.zones) / turf.area(square)).toBeLessThan(1e-6);
    });

    it('strict holds the main road at least as well as balanced', () => {
      const balanced = cellZones(square, 12, { streetLines: withRoad });
      const strict = cellZones(square, 12, { streetLines: withRoad, mainRoads: 'strict' });
      expect(strict.zones).toHaveLength(12);
      expect(lineInsideZones(strict.zones, roadLng)).toBeLessThanOrEqual(lineInsideZones(balanced.zones, roadLng) + 150);
      const covered = strict.zones.reduce((t, z) => t + turf.area(z), 0);
      expect(covered / turf.area(square)).toBeGreaterThan(0.999);
      expect(overlapArea(strict.zones) / turf.area(square)).toBeLessThan(1e-6);
    });

    it('is deterministic with main roads', () => {
      const a = cellZones(square, 12, { streetLines: withRoad }).zones.map(z => JSON.stringify(z.geometry));
      const b = cellZones(square, 12, { streetLines: withRoad }).zones.map(z => JSON.stringify(z.geometry));
      expect(a).toEqual(b);
    });
  });

  it('runs borders straight out to the search boundary along their street', () => {
    const { zones, stats } = cellZones(square, 12, { streetLines: streets });
    expect(stats.runOuts).toBeGreaterThan(0);
    // Zone corners just inside the boundary (3 m to 60 m in) should sit on a
    // street line of the 16x16 grid, not on an off-street jog.
    const dLat = (N - S) / 16, dLng = (E - W) / 16;
    const off = (v, origin, step) => Math.abs((v - origin) / step - Math.round((v - origin) / step)) * step;
    let near = 0, onStreet = 0;
    for (const z of zones) {
      for (const [x, y] of z.geometry.coordinates[0]) {
        const inM = Math.min((x - W) * 92000, (E - x) * 92000, (y - S) * 110574, (N - y) * 110574);
        if (inM < 3 || inM > 60) continue;
        near++;
        if (off(y, S, dLat) * 110574 < 5 || off(x, W, dLng) * 92000 < 5) onStreet++;
      }
    }
    // Before run-outs this grid left 6 extra corners just inside the edge.
    expect(near).toBeLessThanOrEqual(1);
    expect(near - onStreet).toBe(0);
  });

  it('reports the scorecard numbers', () => {
    const { stats } = cellZones(square, 12, { streetLines: streets });
    for (const key of ['bordersStraightened', 'thinStripsHandedOver', 'leftoversHandedOver', 'sliversHandedOver', 'runOuts', 'majorInsideM', 'zonesCutByMajor', 'shapeWorst', 'shapeMedian', 'zonesBelowShapeFloor', 'turnsPerZone']) {
      expect(typeof stats[key]).toBe('number');
    }
    expect(stats.shapeWorst).toBeGreaterThan(0.2);
    expect(stats.shapeMedian).toBeLessThanOrEqual(1);
  });
});
