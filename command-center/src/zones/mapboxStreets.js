// TEST VERSION ONLY — street data for the cell-based zone prototype, read from
// Mapbox Streets vector tiles (the same service that draws the map). Used for
// areas our own street-tile cache does not cover: fast and available
// everywhere, unlike the public Overpass servers (field report 2026-11-15).
//
// Output mimics Overpass `out geom` ways so classifyForCells() in
// cellInputs.js treats both sources the same way.

export const MAPBOX_TILESET = 'mapbox.mapbox-streets-v8';
export const MAPBOX_ZOOM = 14;
const MAX_TILES = 64;
const TILE_TIMEOUT_MS = 20000;

// Mapbox road `class` -> the OSM highway value classifyForCells understands.
// Classes not listed (service, ferry, rail, aerialway, construction…) are not
// searched on foot as streets and are skipped.
const ROAD_CLASS_TO_HIGHWAY = {
  motorway: 'motorway',
  motorway_link: 'motorway_link',
  trunk: 'trunk',
  trunk_link: 'trunk_link',
  primary: 'primary',
  primary_link: 'primary',
  secondary: 'secondary',
  secondary_link: 'secondary',
  tertiary: 'tertiary',
  tertiary_link: 'tertiary',
  street: 'residential',
  street_limited: 'residential',
  pedestrian: 'pedestrian',
  track: 'track',
  path: 'path',
};
// Sidewalks and crossings duplicate the street they run along; counting them
// would double that street's search effort.
const SKIP_ROAD_TYPES = new Set(['sidewalk', 'crossing']);
const WATERWAY_CLASSES = new Set(['river', 'canal']);

// ---- minimal Mapbox Vector Tile (protobuf) reader --------------------------
function reader(bytes) {
  let pos = 0;
  const varint = () => {
    let result = 0, shift = 0, b;
    do {
      b = bytes[pos++];
      result += (b & 0x7f) * 2 ** shift; // no bit-ops: values can exceed 32 bits
      shift += 7;
    } while (b >= 0x80);
    return result;
  };
  return {
    get pos() { return pos; },
    get done() { return pos >= bytes.length; },
    varint,
    bytes() {
      const len = varint();
      const out = bytes.subarray(pos, pos + len);
      pos += len;
      return out;
    },
    skip(wire) {
      if (wire === 0) varint();
      else if (wire === 1) pos += 8;
      else if (wire === 2) pos += varint();
      else if (wire === 5) pos += 4;
      else throw new Error(`unsupported protobuf wire type ${wire}`);
    },
    float() {
      const v = new DataView(bytes.buffer, bytes.byteOffset + pos, 4).getFloat32(0, true);
      pos += 4;
      return v;
    },
    double() {
      const v = new DataView(bytes.buffer, bytes.byteOffset + pos, 8).getFloat64(0, true);
      pos += 8;
      return v;
    },
  };
}

const zigzag = n => (n % 2 ? -(n + 1) / 2 : n / 2);
const utf8 = new TextDecoder();

function readValue(bytes) {
  const r = reader(bytes);
  let value = null;
  while (!r.done) {
    const tag = r.varint();
    const field = Math.floor(tag / 8), wire = tag % 8;
    if (field === 1) value = utf8.decode(r.bytes());
    else if (field === 2) value = r.float();
    else if (field === 3) value = r.double();
    else if (field === 4 || field === 5) value = r.varint();
    else if (field === 6) value = zigzag(r.varint());
    else if (field === 7) value = r.varint() !== 0;
    else r.skip(wire);
  }
  return value;
}

function readPacked(bytes) {
  const r = reader(bytes);
  const out = [];
  while (!r.done) out.push(r.varint());
  return out;
}

// Line geometry commands -> array of lines, each an array of [x, y] in tile units.
function readLines(commands) {
  const lines = [];
  let line = null, x = 0, y = 0;
  for (let i = 0; i < commands.length;) {
    const cmd = commands[i] % 8;
    let count = Math.floor(commands[i] / 8);
    i++;
    if (cmd === 7) continue; // ClosePath: not used for lines
    for (; count > 0; count--) {
      x += zigzag(commands[i++]);
      y += zigzag(commands[i++]);
      if (cmd === 1) { line = [[x, y]]; lines.push(line); } else if (line) line.push([x, y]);
    }
  }
  return lines;
}

/**
 * Decode the line features of the named layers.
 * @returns {{ [layer: string]: { extent: number, features: { properties: object, lines: number[][][] }[] } }}
 */
export function decodeVectorTile(bytes, wantedLayers) {
  const out = {};
  const tile = reader(bytes);
  while (!tile.done) {
    const tag = tile.varint();
    if (Math.floor(tag / 8) !== 3 || tag % 8 !== 2) { tile.skip(tag % 8); continue; }
    const layer = reader(tile.bytes());
    let name = '', extent = 4096;
    const keys = [], values = [], rawFeatures = [];
    while (!layer.done) {
      const t = layer.varint();
      const field = Math.floor(t / 8), wire = t % 8;
      if (field === 1) name = utf8.decode(layer.bytes());
      else if (field === 2) rawFeatures.push(layer.bytes());
      else if (field === 3) keys.push(utf8.decode(layer.bytes()));
      else if (field === 4) values.push(readValue(layer.bytes()));
      else if (field === 5) extent = layer.varint();
      else layer.skip(wire);
    }
    if (!wantedLayers.includes(name)) continue;
    const features = [];
    for (const raw of rawFeatures) {
      const f = reader(raw);
      let type = 0, tags = [], geometry = [];
      while (!f.done) {
        const t = f.varint();
        const field = Math.floor(t / 8), wire = t % 8;
        if (field === 2 && wire === 2) tags = readPacked(f.bytes());
        else if (field === 3) type = f.varint();
        else if (field === 4 && wire === 2) geometry = readPacked(f.bytes());
        else f.skip(wire);
      }
      if (type !== 2) continue; // lines only
      const properties = {};
      for (let i = 0; i + 1 < tags.length; i += 2) properties[keys[tags[i]]] = values[tags[i + 1]];
      features.push({ properties, lines: readLines(geometry) });
    }
    out[name] = { extent, features };
  }
  return out;
}

// ---- tile maths ------------------------------------------------------------
export function tileRange([west, south, east, north], z) {
  const n = 2 ** z;
  const tx = lng => Math.min(n - 1, Math.max(0, Math.floor(((lng + 180) / 360) * n)));
  const ty = lat => {
    const rad = (lat * Math.PI) / 180;
    return Math.min(n - 1, Math.max(0, Math.floor(((1 - Math.asinh(Math.tan(rad)) / Math.PI) / 2) * n)));
  };
  const tiles = [];
  for (let x = tx(west); x <= tx(east); x++) for (let y = ty(north); y <= ty(south); y++) tiles.push({ x, y, z });
  return tiles;
}

function tileToLonLat(px, py, extent, { x, y, z }) {
  const n = 2 ** z;
  const lon = ((x + px / extent) / n) * 360 - 180;
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + py / extent)) / n))) * 180) / Math.PI;
  return { lon, lat };
}

// Tiles carry a margin of geometry beyond their edge; keep only the part
// inside the tile so neighbouring tiles neither overlap nor double-count.
function clipLine(line, minX, minY, maxX, maxY) {
  const pieces = [];
  let cur = null;
  for (let i = 0; i + 1 < line.length; i++) {
    const [x0, y0] = line[i], [x1, y1] = line[i + 1];
    const dx = x1 - x0, dy = y1 - y0;
    let t0 = 0, t1 = 1, inside = true;
    for (const [p, q] of [[-dx, x0 - minX], [dx, maxX - x0], [-dy, y0 - minY], [dy, maxY - y0]]) {
      if (p === 0) { if (q < 0) { inside = false; break; } continue; }
      const r = q / p;
      if (p < 0) { if (r > t1) { inside = false; break; } if (r > t0) t0 = r; }
      else { if (r < t0) { inside = false; break; } if (r < t1) t1 = r; }
    }
    if (!inside || t0 >= t1) { cur = null; continue; }
    const a = [x0 + dx * t0, y0 + dy * t0], b = [x0 + dx * t1, y0 + dy * t1];
    if (cur && t0 === 0) cur.push(b);
    else { cur = [a, b]; pieces.push(cur); }
    if (t1 < 1) cur = null;
  }
  return pieces;
}

/** Road + waterway lines of one decoded tile as Overpass-style way elements. */
export function tileToWays(decoded, tile) {
  const ways = [];
  const add = (feature, extent, tags) => {
    for (const line of feature.lines) {
      for (const piece of clipLine(line, 0, 0, extent, extent)) {
        ways.push({ type: 'way', tags, geometry: piece.map(([px, py]) => tileToLonLat(px, py, extent, tile)) });
      }
    }
  };
  for (const f of decoded.road?.features ?? []) {
    const highway = ROAD_CLASS_TO_HIGHWAY[f.properties.class];
    if (!highway || SKIP_ROAD_TYPES.has(f.properties.type)) continue;
    const tags = { highway };
    if (f.properties.structure === 'tunnel') tags.tunnel = 'yes';
    add(f, decoded.road.extent, tags);
  }
  for (const f of decoded.waterway?.features ?? []) {
    if (!WATERWAY_CLASSES.has(f.properties.class)) continue;
    add(f, decoded.waterway.extent, { waterway: f.properties.class });
  }
  return ways;
}

const tileCache = new Map(); // "z/x/y" -> ways, for this page session

/** Road/waterway ways inside `bbox` (cut at its edges), as `{ elements }` like Overpass. */
export async function fetchMapboxWays(bbox, token) {
  if (!token) throw new Error('no Mapbox token');
  const tiles = tileRange(bbox, MAPBOX_ZOOM);
  if (tiles.length > MAX_TILES) throw new Error(`area needs ${tiles.length} Mapbox tiles (limit ${MAX_TILES})`);
  const perTile = await Promise.all(tiles.map(async tile => {
    const key = `${tile.z}/${tile.x}/${tile.y}`;
    if (tileCache.has(key)) return tileCache.get(key);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TILE_TIMEOUT_MS);
    try {
      const resp = await fetch(
        `https://api.mapbox.com/v4/${MAPBOX_TILESET}/${key}.vector.pbf?access_token=${token}`,
        { signal: controller.signal },
      );
      // 404 = a tile with nothing in it (open water, empty desert).
      const ways = resp.status === 404
        ? []
        : tileToWays(decodeVectorTile(new Uint8Array(await okBody(resp, key)), ['road', 'waterway']), tile);
      tileCache.set(key, ways);
      return ways;
    } catch (err) {
      throw new Error(err.name === 'AbortError' ? `Mapbox tile ${key} timed out` : err.message);
    } finally {
      clearTimeout(timer);
    }
  }));
  const [west, south, east, north] = bbox;
  const elements = [];
  for (const way of perTile.flat()) {
    const line = way.geometry.map(p => [p.lon, p.lat]);
    for (const piece of clipLine(line, west, south, east, north)) {
      elements.push({ ...way, geometry: piece.map(([lon, lat]) => ({ lon, lat })) });
    }
  }
  return { elements };
}

async function okBody(resp, key) {
  if (!resp.ok) throw new Error(`Mapbox tile ${key} answered ${resp.status}`);
  return resp.arrayBuffer();
}
