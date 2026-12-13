// Which boundaries go into Mapbox Draw (draggable) vs. the read-only source.
//
// Desktop: a boundary with zones stays locked unless command unlocks it (field
// bug 2026-09-17: an accidental drag deleted all its zones); one with no zones
// is always free to position.
// Compact (touch): a one-finger pan over ANY boundary is the same gesture as a
// drag, so every boundary is locked until command turns on Edit boundaries
// (spec 2026-12-12-mobile-command).

// Legacy zones predate boundaryId — they belong to the shim's 'legacy-1'.
export const zoneBelongsTo = (zone, boundaryId) => (zone.boundaryId ?? 'legacy-1') === boundaryId;

export function unlockedBoundaryIdsFor({ boundaries, zones, unlocked, compact }) {
  if (compact) return new Set(unlocked ? boundaries.map(b => b.id) : []);
  return new Set(
    boundaries
      .filter(b => unlocked || !zones.some(z => zoneBelongsTo(z, b.id)))
      .map(b => b.id),
  );
}
