// Compact bottom sheet: two resting states only — peek (handle + one-line
// summary) and half (about half the screen, content scrolls). No full-screen
// state: the map must stay visible (spec 2026-12-12-mobile-command).
export const PEEK_HEIGHT = 64;

export function halfHeight(viewportH) {
  return Math.round(viewportH * 0.5);
}

export function snapSheet(dragHeightPx, viewportH) {
  const midpoint = (PEEK_HEIGHT + halfHeight(viewportH)) / 2;
  return dragHeightPx > midpoint ? 'half' : 'peek';
}
