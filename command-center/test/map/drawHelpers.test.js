import { describe, it, expect } from 'vitest';
import { canFinishPolygon, fitPadding } from '../../src/map/drawHelpers.js';

describe('canFinishPolygon', () => {
  it('is false with no ring', () => {
    expect(canFinishPolygon(undefined)).toBe(false);
    expect(canFinishPolygon([])).toBe(false);
  });

  it('is false with two tapped points plus a follow vertex and closing point', () => {
    // Draw's in-progress ring: tapped A, tapped B, follow vertex (== B on touch), closing A
    expect(canFinishPolygon([[0, 0], [1, 0], [1, 0], [0, 0]])).toBe(false);
  });

  it('is true with three distinct tapped points', () => {
    expect(canFinishPolygon([[0, 0], [1, 0], [1, 1], [1, 1], [0, 0]])).toBe(true);
  });

  it('collapses duplicates', () => {
    expect(canFinishPolygon([[0, 0], [0, 0], [1, 0], [1, 0], [0, 0]])).toBe(false);
  });

  it('ignores Draw placeholder (null) coordinates in a fresh ring', () => {
    expect(canFinishPolygon([null, null])).toBe(false);
    expect(canFinishPolygon([[0, 0], [1, 0], [1, 1], [1, 1], null])).toBe(true);
  });

  it('does not count a mouse follow vertex as a placed point', () => {
    // Mouse: two clicks, follow vertex at the cursor (distinct), closing A
    expect(canFinishPolygon([[0, 0], [1, 0], [5, 5], [0, 0]])).toBe(false);
    expect(canFinishPolygon([[0, 0], [1, 0], [1, 1], [5, 5], [0, 0]])).toBe(true);
  });
});

describe('fitPadding', () => {
  it('uses 120px on a roomy desktop map with no sheet', () => {
    expect(fitPadding({ width: 960, height: 750, bottomInset: 0 }))
      .toEqual({ top: 120, left: 120, right: 120, bottom: 120 });
  });

  it('leaves room to fit on a landscape phone with the sheet at half', () => {
    const p = fitPadding({ width: 812, height: 323, bottomInset: 188 });
    expect(p.top + p.bottom).toBeLessThan(323);
    expect(p.left + p.right).toBeLessThan(812);
    expect(p.bottom).toBeGreaterThanOrEqual(188);
  });

  it('keeps portrait phone padding above the sheet', () => {
    const p = fitPadding({ width: 375, height: 750, bottomInset: 375 });
    expect(p.bottom).toBe(p.top + 375);
    expect(p.top + p.bottom).toBeLessThan(750);
  });

  it('clamps an inset taller than the map', () => {
    const p = fitPadding({ width: 400, height: 200, bottomInset: 500 });
    expect(p.top + p.bottom).toBeLessThan(200);
  });
});
