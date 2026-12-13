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

  it('marks primary and secondary streets as main roads', () => {
    const { streetLines } = classifyForCells([
      way(1, { highway: 'primary' }, [[-118.41, 34.05], [-118.40, 34.05]]),
      way(2, { highway: 'secondary' }, [[-118.41, 34.051], [-118.40, 34.051]]),
      way(3, { highway: 'tertiary' }, [[-118.41, 34.052], [-118.40, 34.052]]),
      way(4, { highway: 'residential' }, [[-118.41, 34.053], [-118.40, 34.053]]),
    ]);
    expect(streetLines.map(l => !!l.properties.major)).toEqual([true, true, false, false]);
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

  it('takes the first street-data server that answers and asks only for the needed area', async () => {
    const bodies = [];
    vi.stubGlobal('fetch', async (url, opts) => {
      if (String(url).startsWith('/street-tiles')) return { ok: false, headers: { get: () => '' } };
      bodies.push(decodeURIComponent(opts.body));
      if (!String(url).includes('mail.ru')) throw new Error('down');
      return { ok: true, headers: { get: () => 'application/json' }, json: async () => ({ elements }) };
    });
    // A different box per test: answers are remembered per query.
    const inputs = await fetchCellInputs(turf.bboxPolygon([-118.32, 34.04, -118.298, 34.058]));
    expect(inputs.streetLines).toHaveLength(1);
    const box = bodies[0].match(/\(([-\d.]+),([-\d.]+),([-\d.]+),([-\d.]+)\)/).slice(1).map(Number);
    expect(box[2] - box[0]).toBeLessThan(0.05); // less than a whole 0.05° tile
    expect(bodies[0]).not.toMatch(/leisure|landuse/);
  });

  it('reports a clear error when no server answers', async () => {
    vi.stubGlobal('fetch', async url => {
      if (String(url).startsWith('/street-tiles')) return { ok: false, headers: { get: () => '' } };
      return { ok: false, status: 504, headers: { get: () => 'text/html' } };
    });
    await expect(fetchCellInputs(turf.bboxPolygon([-118.22, 34.04, -118.198, 34.058])))
      .rejects.toThrow(/Map data unavailable.*answered 504/);
  });
});
