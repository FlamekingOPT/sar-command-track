// Mapbox Draw's in-progress polygon ring carries extra coordinates: a
// "follow" vertex that tracks the pointer and a closing copy of the first
// point. Finishing is only meaningful once command has placed 3 distinct
// points — fewer and Draw silently discards the shape.
export function canFinishPolygon(ring) {
  if (!Array.isArray(ring) || ring.length === 0) return false;
  // Drop the follow vertex and the closing point: only placed points count.
  // (On touch the follow vertex sits on the last tap; with a mouse it
  // tracks the cursor and would otherwise count as a third point.)
  // A fresh ring holds null placeholders until positions are set.
  const placed = ring.slice(0, -2).filter(Array.isArray);
  const distinct = new Set(placed.map(([x, y]) => `${x},${y}`));
  return distinct.size >= 3;
}

// Camera padding for fitting a shape into the part of the map that isn't
// hidden behind the compact bottom sheet. Sized from the visible height as
// well as the width, so a landscape phone (short map, half sheet) still
// leaves room to fit — Mapbox silently refuses a fit when padding exceeds
// the map.
export function fitPadding({ width, height, bottomInset = 0 }) {
  const inset = Math.min(bottomInset, Math.max(0, height - 60));
  const pad = Math.max(0, Math.min(120, Math.floor(width / 6), Math.floor((height - inset) / 6)));
  return { top: pad, left: pad, right: pad, bottom: pad + inset };
}
