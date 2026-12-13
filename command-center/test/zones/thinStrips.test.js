import { describe, it, expect } from 'vitest';
import * as turf from '@turf/turf';
import { findThinStrips, handOverThinStrips, wallPoints } from '../../src/zones/thinStrips.js';

// Metres to degrees around lat 34.
const LAT = 34.05, LNG = -118.4;
const dx = m => LNG + m / (111320 * Math.cos(LAT * Math.PI / 180));
const dy = m => LAT + m / 110574;
const poly = pts => turf.polygon([[...pts, pts[0]].map(([x, y]) => [dx(x), dy(y)])]);

// Zone A: a 400 m square plus a 40 m wide, 300 m long strip along the top of zone B.
const zoneA = () => poly([[0, 0], [400, 0], [400, 400], [700, 400], [700, 440], [0, 440]]);
// Zone B: the square to the east, under the strip.
const zoneB = () => poly([[400, 0], [700, 0], [700, 400], [400, 400]]);

describe('thin strips', () => {
  it('finds a strip narrower than a block and nothing on a plain square', () => {
    const strips = findThinStrips(zoneA());
    expect(strips).toHaveLength(1);
    expect(turf.area(strips[0])).toBeGreaterThan(0.85 * 300 * 40);
    expect(turf.area(strips[0])).toBeLessThan(1.15 * 300 * 40);
    expect(findThinStrips(zoneB())).toHaveLength(0);
  });

  it('hands the strip to the zone beside it, leaving a straight border and no gap or overlap', () => {
    const zones = [zoneA(), zoneB()];
    const total = turf.area(zones[0]) + turf.area(zones[1]);
    expect(handOverThinStrips(zones)).toBe(1);
    expect(turf.area(zones[0]) + turf.area(zones[1])).toBeCloseTo(total, -1);
    expect(turf.area(zones[1])).toBeGreaterThan(300 * 400 + 0.85 * 300 * 40);
    expect(zones.every(z => z.geometry.type === 'Polygon')).toBe(true);
    const overlap = turf.intersect(zones[0], zones[1]);
    expect(overlap ? turf.area(overlap) : 0).toBeLessThan(1);
    expect(findThinStrips(zones[0])).toHaveLength(0);
  });

  it('does not hand a strip across a barrier or main road', () => {
    const zones = [zoneA(), zoneB()];
    const road = turf.lineString([[dx(380), dy(400)], [dx(720), dy(400)]]);
    expect(handOverThinStrips(zones, { walls: wallPoints([road]) })).toBe(0);
    expect(turf.area(zones[0])).toBeCloseTo(turf.area(zoneA()), 0);
  });
});
