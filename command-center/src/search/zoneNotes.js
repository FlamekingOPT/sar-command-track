// Zone notes (TEST VERSION only): draw-and-comment feedback on generated
// zones. Pure logic lives here — building the stored document, picking the
// zones a drawing touches, keeping the context snapshot small — so it can be
// tested without Firestore or a map. See
// docs/superpowers/specs/2026-12-12-zone-notes-design.md.
import * as turf from '@turf/turf';

export const ZONE_NOTE_KIND = 'zone-note';

export const ZONE_NOTE_TAGS = [
  { value: 'bad-border', label: 'Bad border' },
  { value: 'bad-size', label: 'Bad size' },
  { value: 'bad-shape', label: 'Bad shape' },
  { value: 'good', label: 'Good' },
  { value: 'other', label: 'Other' },
];

// Firestore caps a document at 1 MiB. The context snapshot is the only part
// that can get large (boundary + zone polygons), so it gets its own budget.
export const CONTEXT_LIMIT_BYTES = 600_000;

const TITLE_LENGTH = 60;

export function tagLabel(tag) {
  return ZONE_NOTE_TAGS.find(t => t.value === tag)?.label ?? 'Other';
}

// The shared Feedback page lists `title`; a zone note must never be a blank row.
export function noteTitle(comment, tag) {
  const firstLine = String(comment ?? '').split('\n').map(line => line.trim()).find(Boolean);
  if (firstLine) return firstLine.slice(0, TITLE_LENGTH);
  return tag ? `Zone note (${tagLabel(tag)})` : 'Zone note';
}

// SearchDetail's generate notice can hold other messages; only the test
// generator's own line says how the zones were made.
export function generatorInfoFromNotice(notice) {
  const text = String(notice ?? '');
  const at = text.indexOf('TEST generator:');
  return at === -1 ? null : text.slice(at).trim();
}

// Zones whose polygon the drawn geometry touches. One odd zone polygon must
// not stop a note from being saved, so a zone turf cannot handle is skipped.
export function touchedZones(geometry, zones) {
  if (!geometry) return [];
  const drawn = turf.feature(geometry);
  const hit = [];
  for (const zone of zones ?? []) {
    if (!zone?.polygon) continue;
    try {
      const touches = geometry.type === 'Point'
        ? turf.booleanPointInPolygon(drawn, turf.feature(zone.polygon))
        : turf.booleanIntersects(drawn, turf.feature(zone.polygon));
      if (touches) hit.push({ id: zone.id, number: zone.number, polygon: zone.polygon });
    } catch {
      // skip this zone
    }
  }
  return hit;
}

export function buildContext({ geometry, zones, boundaries, zoneCountRequested, zoneMethod, buildSha, generatorInfo }) {
  return {
    zoneCountRequested: zoneCountRequested ?? null,
    zoneMethod: zoneMethod ?? null,
    buildSha: buildSha || 'unknown',
    generatorInfo: generatorInfo ?? null,
    touchedZones: touchedZones(geometry, zones),
    boundaries: (boundaries ?? []).map(b => ({ id: b.id, geometry: b.geometry })),
  };
}

const byteLength = text => new TextEncoder().encode(text).length;

// Too large → drop the boundaries first (the search still has them), then the
// zone polygons (ids and numbers stay). `trimmed` records what was dropped.
export function contextToString(context, limit = CONTEXT_LIMIT_BYTES) {
  let text = JSON.stringify(context);
  if (byteLength(text) <= limit) return text;
  let trimmed = { ...context, boundaries: [], trimmed: ['boundaries'] };
  text = JSON.stringify(trimmed);
  if (byteLength(text) <= limit) return text;
  trimmed = {
    ...trimmed,
    touchedZones: context.touchedZones.map(z => ({ id: z.id, number: z.number })),
    trimmed: ['boundaries', 'zonePolygons'],
  };
  return JSON.stringify(trimmed);
}

// Everything stored for a note except createdAt (a Firestore server
// timestamp, added by firebase/feedback.js).
export function buildZoneNoteDoc({
  comment, tag, geometry, searchId, searchName, dayId, reporter,
  zones, boundaries, zoneCountRequested, zoneMethod, buildSha, generatorInfo,
}) {
  const text = String(comment ?? '').trim();
  const safeTag = ZONE_NOTE_TAGS.some(t => t.value === tag) ? tag : 'other';
  return {
    kind: ZONE_NOTE_KIND,
    type: ZONE_NOTE_KIND,
    title: noteTitle(text, safeTag),
    description: text,
    status: 'new',
    comment: text,
    tag: safeTag,
    geometry: JSON.stringify(geometry),
    searchId: searchId || null,
    searchName: searchName || null,
    dayId: dayId || null,
    reporter: reporter || null,
    context: contextToString(buildContext({
      geometry, zones, boundaries, zoneCountRequested, zoneMethod, buildSha, generatorInfo,
    })),
  };
}

// The fields that change when a note's comment or tag is edited.
export function zoneNoteEdit({ comment, tag }) {
  const text = String(comment ?? '').trim();
  const safeTag = ZONE_NOTE_TAGS.some(t => t.value === tag) ? tag : 'other';
  return { comment: text, description: text, title: noteTitle(text, safeTag), tag: safeTag };
}

function parseJson(text) {
  if (typeof text !== 'string') return null;
  try { return JSON.parse(text); } catch { return null; }
}

export function parseZoneNote(stored) {
  return { ...stored, geometry: parseJson(stored.geometry), context: parseJson(stored.context) };
}

function createdMillis(createdAt) {
  if (!createdAt) return Infinity; // just written, server time not back yet
  if (typeof createdAt === 'string') return Date.parse(createdAt);
  if (typeof createdAt.toMillis === 'function') return createdAt.toMillis();
  if (typeof createdAt.seconds === 'number') return createdAt.seconds * 1000 + (createdAt.nanoseconds ?? 0) / 1e6;
  return Infinity;
}

// Oldest note is #1. Resolved notes keep their number, so "note 4" means the
// same thing on the map, in the list and in the reader script's output.
export function numberZoneNotes(notes) {
  return [...notes]
    .sort((a, b) => createdMillis(a.createdAt) - createdMillis(b.createdAt))
    .map((note, i) => ({ ...note, number: i + 1 }));
}

// Where a note's numbered marker sits: [lng, lat].
export function noteLabelPoint(geometry) {
  if (!geometry) return null;
  try {
    if (geometry.type === 'Point') return geometry.coordinates;
    if (geometry.type === 'LineString') {
      const line = turf.feature(geometry);
      return turf.along(line, turf.length(line) / 2).geometry.coordinates;
    }
    return turf.pointOnFeature(turf.feature(geometry)).geometry.coordinates;
  } catch {
    return null;
  }
}

// Map data for the notes overlay: the drawn shapes, and one marker point each.
export function zoneNotesToFeatures(notes, { showResolved = false, selectedId = null } = {}) {
  const shapes = [];
  const labels = [];
  for (const note of notes) {
    if (!note.geometry) continue;
    const resolved = note.status === 'resolved';
    if (resolved && !showResolved) continue;
    const properties = { id: note.id, number: String(note.number ?? ''), selected: note.id === selectedId, resolved };
    shapes.push({ type: 'Feature', geometry: note.geometry, properties });
    const at = noteLabelPoint(note.geometry);
    if (at) labels.push({ type: 'Feature', geometry: { type: 'Point', coordinates: at }, properties });
  }
  return {
    shapes: { type: 'FeatureCollection', features: shapes },
    labels: { type: 'FeatureCollection', features: labels },
  };
}
