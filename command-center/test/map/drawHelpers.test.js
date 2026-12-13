import { describe, it, expect } from 'vitest';
import { canFinishPolygon } from '../../src/map/drawHelpers.js';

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
    expect(canFinishPolygon([[0, 0], [1, 0], [1, 1], null])).toBe(true);
  });
});
