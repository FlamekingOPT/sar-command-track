import { describe, it, expect } from 'vitest';
import { unlockedBoundaryIdsFor } from '../../src/search/boundaryLocks.js';

const boundaries = [{ id: 'a' }, { id: 'b' }];
const zones = [{ id: 'z1', boundaryId: 'a' }];

describe('unlockedBoundaryIdsFor', () => {
  it('desktop: a boundary with no zones is always unlocked', () => {
    expect([...unlockedBoundaryIdsFor({ boundaries, zones, unlocked: false, compact: false })]).toEqual(['b']);
  });

  it('desktop: a zoned boundary is unlocked only when unlocked is on', () => {
    expect([...unlockedBoundaryIdsFor({ boundaries, zones, unlocked: true, compact: false })]).toEqual(['a', 'b']);
  });

  it('compact: every boundary is locked unless unlocked is on', () => {
    expect([...unlockedBoundaryIdsFor({ boundaries, zones, unlocked: false, compact: true })]).toEqual([]);
    expect([...unlockedBoundaryIdsFor({ boundaries, zones, unlocked: true, compact: true })]).toEqual(['a', 'b']);
  });

  it('a legacy zone with no boundaryId locks boundary legacy-1', () => {
    const ids = unlockedBoundaryIdsFor({
      boundaries: [{ id: 'legacy-1' }, { id: 'c' }], zones: [{ id: 'z' }], unlocked: false, compact: false,
    });
    expect([...ids]).toEqual(['c']);
  });
});
