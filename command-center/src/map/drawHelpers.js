// Mapbox Draw's in-progress polygon ring carries extra coordinates: a
// "follow" vertex that tracks the pointer and a closing copy of the first
// point. Finishing is only meaningful once command has placed 3 distinct
// points — fewer and Draw silently discards the shape.
export function canFinishPolygon(ring) {
  if (!Array.isArray(ring) || ring.length === 0) return false;
  const distinct = new Set(ring.map(([x, y]) => `${x},${y}`));
  return distinct.size >= 3;
}
