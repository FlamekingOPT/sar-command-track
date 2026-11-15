import { describe, it, expect, vi, afterEach } from 'vitest';
import * as turf from '@turf/turf';
import { classifyForCells, fetchCellInputs } from '../../src/zones/cellInputs';
import { cellZones } from '../../src/zones/cellZones';

const way = (id, tags, coords) => ({
  type: 'way', id, tags, geometry: coords.map(([lon, lat]) => ({ lon, lat })),
});

const elements = [
  way(1, { highway: 'residential' }, [[-118.41, 34.05], [-118.40, 34.05]]),
  way(2, { highway: 'motorway' }, [[-118.409, 34.04], [-118.409, 34.06]]),
  way(3, { highway: 'motorway', tunnel: 'yes' }, [[-118.405, 34.04], [-118.405, 34.06]]),
  way(4, { waterway: 'river' }, [[-118.42, 34.045], [-118.40, 34.045]]),
  way(5, { waterway: 'stream' }, [[-118.42, 34.046], [-118.40, 34.046]]),
  way(6, { leisure: 'park' }, [[-118.42, 34.047], [-118.40, 34.047]]),
  way(7, { highway: 'trunk_link' }, [[-118.42, 34.048], [-118.40, 34.048]]),
];

describe('classifyForCells', () => {
  it('splits ways into walked streets and barriers', () => {
    const { streetLines, barrierLines } = classifyForCells(elements);
    expect(streetLines).toHaveLength(1);  // residential only
    expect(barrierLines).toHaveLength(2); // surface motorway + river
  });
});

describe('fetchCellInputs', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('reads cached tiles, dedupes ways, and feeds cellZones', async () => {
    const calls = [];
    vi.stubGlobal('fetch', async url => {
      calls.push(url);
      return { ok: true, headers: { get: () => 'application/json' }, json: async () => ({ elements }) };
    });
    const boundary = turf.bboxPolygon([-118.42, 34.04, -118.398, 34.058]);
    const inputs = await fetchCellInputs(boundary);
    expect(calls.length).toBe(inputs.tiles);
    expect(calls.every(u => u.startsWith('/street-tiles/tile_'))).toBe(true);
    expect(inputs.fromOverpass).toBe(0);
    expect(inputs.streetLines).toHaveLength(1); // same way from every tile counted once
    const { zones } = cellZones(boundary, 6, inputs);
    expect(zones).toHaveLength(6);
  });

  it('falls back to live Overpass when a tile is not cached', async () => {
    vi.stubGlobal('fetch', async url => (String(url).startsWith('/street-tiles')
      ? { ok: true, headers: { get: () => 'text/html' }, json: async () => { throw new Error('html'); } }
      : { ok: true, headers: { get: () => 'application/json' }, json: async () => ({ elements }) }));
    const inputs = await fetchCellInputs(turf.bboxPolygon([-118.42, 34.04, -118.398, 34.058]));
    expect(inputs.fromOverpass).toBe(inputs.tiles);
  });
});
