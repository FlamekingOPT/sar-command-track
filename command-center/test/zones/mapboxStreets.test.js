import { describe, it, expect, vi, afterEach } from 'vitest';
import { decodeVectorTile, tileRange, tileToWays, fetchMapboxWays, MAPBOX_ZOOM } from '../../src/zones/mapboxStreets';
import { classifyForCells, fetchCellInputs } from '../../src/zones/cellInputs';
import * as turf from '@turf/turf';

// ---- tiny Mapbox Vector Tile writer (just enough to build test tiles) -------
const varint = n => {
  const out = [];
  while (n > 127) { out.push((n % 128) + 128); n = Math.floor(n / 128); }
  out.push(n);
  return out;
};
const zz = n => (n < 0 ? -2 * n - 1 : 2 * n);
const field = (num, wire, payload) => [...varint(num * 8 + wire), ...payload];
const bytesField = (num, bytes) => field(num, 2, [...varint(bytes.length), ...bytes]);
const str = s => [...new TextEncoder().encode(s)];

function lineGeometry(points) {
  const out = [9, zz(points[0][0]), zz(points[0][1]), (points.length - 1) * 8 + 2];
  for (let i = 1; i < points.length; i++) out.push(zz(points[i][0] - points[i - 1][0]), zz(points[i][1] - points[i - 1][1]));
  return out.flatMap(varint);
}

function layer(name, features) {
  const keys = [], values = [];
  const index = (list, v) => { let i = list.indexOf(v); if (i < 0) { i = list.length; list.push(v); } return i; };
  const feats = features.map(f => {
    const tags = Object.entries(f.properties).flatMap(([k, v]) => [index(keys, k), index(values, v)]);
    return bytesField(2, [
      ...bytesField(2, tags.flatMap(varint)),
      ...field(3, 0, varint(f.type ?? 2)),
      ...bytesField(4, lineGeometry(f.points)),
    ]);
  });
  return bytesField(3, [
    ...field(15, 0, varint(2)),
    ...bytesField(1, str(name)),
    ...feats.flat(),
    ...keys.flatMap(k => bytesField(3, str(k))),
    ...values.flatMap(v => bytesField(4, bytesField(1, str(v)))),
    ...field(5, 0, varint(4096)),
  ]);
}

const tileBytes = new Uint8Array([
  ...layer('road', [
    { properties: { class: 'street', type: 'residential' }, points: [[0, 2048], [2048, 2048], [4096, 2048]] },
    { properties: { class: 'motorway', structure: 'tunnel' }, points: [[100, 100], [200, 300]] },
    { properties: { class: 'path', type: 'sidewalk' }, points: [[0, 2000], [4096, 2000]] },
    { properties: { class: 'service' }, points: [[0, 10], [10, 10]] },
    { properties: { class: 'street' }, points: [[4000, 100], [4300, 100]] }, // runs past the tile edge
    { properties: { class: 'street' }, type: 3, points: [[0, 0], [10, 0], [10, 10]] }, // polygon: ignored
  ]),
  ...layer('waterway', [
    { properties: { class: 'river' }, points: [[0, 0], [4096, 4096]] },
    { properties: { class: 'stream' }, points: [[0, 50], [50, 50]] },
  ]),
  ...layer('poi_label', [{ properties: { class: 'park' }, points: [[1, 1], [2, 2]] }]),
]);

describe('decodeVectorTile', () => {
  it('reads line features, properties and geometry of the wanted layers only', () => {
    const d = decodeVectorTile(tileBytes, ['road', 'waterway']);
    expect(Object.keys(d).sort()).toEqual(['road', 'waterway']);
    expect(d.road.extent).toBe(4096);
    expect(d.road.features).toHaveLength(5); // the polygon feature is dropped
    expect(d.road.features[0].properties).toEqual({ class: 'street', type: 'residential' });
    expect(d.road.features[0].lines).toEqual([[[0, 2048], [2048, 2048], [4096, 2048]]]);
    expect(d.road.features[1].lines).toEqual([[[100, 100], [200, 300]]]);
    expect(d.waterway.features[0].lines).toEqual([[[0, 0], [4096, 4096]]]);
  });
});

describe('tileToWays', () => {
  const tile = { x: 2800, y: 6540, z: MAPBOX_ZOOM };
  const ways = tileToWays(decodeVectorTile(tileBytes, ['road', 'waterway']), tile);

  it('maps Mapbox classes to walked streets and barriers, skipping the rest', () => {
    expect(ways.map(w => w.tags.highway ?? `water:${w.tags.waterway}`))
      .toEqual(['residential', 'motorway', 'residential', 'water:river']);
    expect(ways[1].tags.tunnel).toBe('yes');
    const { streetLines, barrierLines } = classifyForCells(ways);
    expect(streetLines).toHaveLength(2);  // two streets; tunnelled motorway is neither
    expect(barrierLines).toHaveLength(1); // river
  });

  it('places geometry inside the tile and cuts lines at the tile edge', () => {
    const n = 2 ** MAPBOX_ZOOM;
    const west = (tile.x / n) * 360 - 180, east = ((tile.x + 1) / n) * 360 - 180;
    const street = ways[0].geometry;
    expect(street[0].lon).toBeCloseTo(west, 9);
    expect(street[2].lon).toBeCloseTo(east, 9);
    expect(street[0].lat).toBeCloseTo(street[2].lat, 9);
    const overhang = ways[2].geometry; // drawn to x=4300, must stop at 4096
    expect(overhang[overhang.length - 1].lon).toBeCloseTo(east, 9);
  });
});

describe('tileRange', () => {
  it('covers a bbox with whole tiles', () => {
    const tiles = tileRange([-118.47, 34.03, -118.43, 34.06], 14);
    expect(tiles.length).toBeGreaterThanOrEqual(4);
    expect(tiles.length).toBeLessThanOrEqual(9);
    expect(new Set(tiles.map(t => `${t.x},${t.y}`)).size).toBe(tiles.length);
  });
});

describe('fetchMapboxWays / fetchCellInputs with a Mapbox token', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('uses Mapbox for areas outside the tile cache and never calls Overpass', async () => {
    const urls = [];
    vi.stubGlobal('fetch', async url => {
      urls.push(String(url));
      if (String(url).startsWith('/street-tiles')) return { ok: false, status: 404, headers: { get: () => '' } };
      if (String(url).includes('api.mapbox.com')) {
        return { ok: true, status: 200, arrayBuffer: async () => tileBytes.buffer.slice(0) };
      }
      throw new Error('Overpass must not be called');
    });
    const inputs = await fetchCellInputs(turf.bboxPolygon([-73.99, 40.71, -73.975, 40.72]), { mapboxToken: 'pk.test' });
    expect(inputs.fromMapbox).toBeGreaterThan(0);
    expect(inputs.fromOverpass).toBe(0);
    expect(inputs.streetLines.length).toBeGreaterThan(0);
    expect(urls.some(u => u.includes('mapbox.mapbox-streets-v8/14/') && u.includes('access_token=pk.test'))).toBe(true);
    expect(urls.some(u => u.includes('overpass'))).toBe(false);
  });

  it('treats a 404 tile as empty and reports other failures', async () => {
    vi.stubGlobal('fetch', async () => ({ ok: false, status: 404 }));
    expect((await fetchMapboxWays([-150.01, 20.0, -150.0, 20.01], 'pk.test')).elements).toEqual([]);
    vi.stubGlobal('fetch', async () => ({ ok: false, status: 401 }));
    await expect(fetchMapboxWays([-151.01, 20.0, -151.0, 20.01], 'pk.test')).rejects.toThrow(/answered 401/);
  });
});
