import { describe, it, expect } from 'vitest';
import { PEEK_HEIGHT, halfHeight, snapSheet } from '../../src/ui/sheetSnap.js';

describe('sheetSnap', () => {
  it('peek is 64px and half is 50% of viewport', () => {
    expect(PEEK_HEIGHT).toBe(64);
    expect(halfHeight(812)).toBe(406);
  });

  it('snaps to the nearer state', () => {
    expect(snapSheet(70, 800)).toBe('peek');
    expect(snapSheet(300, 800)).toBe('half');
    expect(snapSheet(233, 800)).toBe('half'); // just above the 64↔400 midpoint (232)
    expect(snapSheet(231, 800)).toBe('peek');
  });

  it('clamps drags past either end', () => {
    expect(snapSheet(-50, 800)).toBe('peek');
    expect(snapSheet(2000, 800)).toBe('half');
  });
});
