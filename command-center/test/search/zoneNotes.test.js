import { describe, it, expect } from 'vitest';
import {
  ZONE_NOTE_TAGS, noteTitle, generatorInfoFromNotice, touchedZones, buildContext,
  contextToString, buildZoneNoteDoc, parseZoneNote, numberZoneNotes, noteLabelPoint,
  zoneNotesToFeatures,
} from '../../src/search/zoneNotes.js';

const square = (x, y, size = 1) => ({
  type: 'Polygon',
  coordinates: [[[x, y], [x + size, y], [x + size, y + size], [x, y + size], [x, y]]],
});
const ZONES = [
  { id: 'a', number: 1, polygon: square(0, 0), status: 'unassigned' },
  { id: 'b', number: 2, polygon: square(1, 0), status: 'unassigned' },
  { id: 'c', number: 3, polygon: square(5, 5), status: 'unassigned' },
  { id: 'd', number: 4, polygon: null },
];
const BOUNDARIES = [{ id: 'b1', geometry: square(0, 0, 10) }];

describe('noteTitle', () => {
  it('uses the first line, cut to 60 characters', () => {
    expect(noteTitle('Border is wrong\nsecond line')).toBe('Border is wrong');
    expect(noteTitle('x'.repeat(100))).toHaveLength(60);
  });
  it('never returns a blank title', () => {
    expect(noteTitle('')).toBe('Zone note');
    expect(noteTitle('   \n ', 'bad-border')).toBe('Zone note (Bad border)');
  });
});

describe('generatorInfoFromNotice', () => {
  it('returns the TEST generator notice', () => {
    expect(generatorInfoFromNotice('TEST generator: 25 zones, 12 ms.')).toBe('TEST generator: 25 zones, 12 ms.');
    expect(generatorInfoFromNotice('Something. TEST generator: 3 zones.')).toBe('TEST generator: 3 zones.');
  });
  it('returns null for other notices or none', () => {
    expect(generatorInfoFromNotice('Generated 24 zones (requested 25).')).toBeNull();
    expect(generatorInfoFromNotice('')).toBeNull();
    expect(generatorInfoFromNotice(undefined)).toBeNull();
  });
});

describe('touchedZones', () => {
  it('finds the zone a point sits in', () => {
    const hit = touchedZones({ type: 'Point', coordinates: [0.5, 0.5] }, ZONES);
    expect(hit.map(z => z.id)).toEqual(['a']);
    expect(hit[0]).toEqual({ id: 'a', number: 1, polygon: ZONES[0].polygon });
  });
  it('finds every zone a line crosses', () => {
    const hit = touchedZones({ type: 'LineString', coordinates: [[0.5, 0.5], [1.5, 0.5]] }, ZONES);
    expect(hit.map(z => z.number)).toEqual([1, 2]);
  });
  it('finds zones an area overlaps, including one fully inside it', () => {
    expect(touchedZones(square(0.8, 0.2, 0.4), ZONES).map(z => z.id)).toEqual(['a', 'b']);
    expect(touchedZones(square(4, 4, 3), ZONES).map(z => z.id)).toEqual(['c']);
  });
  it('returns nothing when the drawing touches no zone, and skips zones with no polygon', () => {
    expect(touchedZones({ type: 'Point', coordinates: [20, 20] }, ZONES)).toEqual([]);
    expect(touchedZones(null, ZONES)).toEqual([]);
    expect(touchedZones({ type: 'Point', coordinates: [0.5, 0.5] }, undefined)).toEqual([]);
  });
});

describe('contextToString', () => {
  const context = buildContext({
    geometry: square(0.8, 0.2, 0.4), zones: ZONES, boundaries: BOUNDARIES,
    zoneCountRequested: 25, zoneMethod: 'cells', buildSha: 'abc1234', generatorInfo: 'TEST generator: x.',
  });

  it('keeps everything when it fits', () => {
    const parsed = JSON.parse(contextToString(context));
    expect(parsed).toEqual({
      zoneCountRequested: 25, zoneMethod: 'cells', buildSha: 'abc1234', generatorInfo: 'TEST generator: x.',
      touchedZones: [
        { id: 'a', number: 1, polygon: ZONES[0].polygon },
        { id: 'b', number: 2, polygon: ZONES[1].polygon },
      ],
      boundaries: BOUNDARIES,
    });
  });

  it('drops boundaries first when too large', () => {
    const full = contextToString(context);
    const withoutBoundaries = JSON.stringify({ ...context, boundaries: [], trimmed: ['boundaries'] });
    const parsed = JSON.parse(contextToString(context, full.length - 1));
    expect(withoutBoundaries.length).toBeLessThan(full.length);
    expect(parsed.boundaries).toEqual([]);
    expect(parsed.trimmed).toEqual(['boundaries']);
    expect(parsed.touchedZones[0].polygon).toEqual(ZONES[0].polygon);
  });

  it('then drops zone polygons but keeps their ids and numbers', () => {
    const parsed = JSON.parse(contextToString(context, 200));
    expect(parsed.boundaries).toEqual([]);
    expect(parsed.touchedZones).toEqual([{ id: 'a', number: 1 }, { id: 'b', number: 2 }]);
    expect(parsed.trimmed).toEqual(['boundaries', 'zonePolygons']);
    expect(parsed.buildSha).toBe('abc1234');
  });

  it('stays under the default limit for a huge boundary', () => {
    const ring = Array.from({ length: 60000 }, (_, i) => [i / 1e5, Math.sin(i) / 1e3]);
    ring.push(ring[0]);
    const huge = { ...context, boundaries: [{ id: 'big', geometry: { type: 'Polygon', coordinates: [ring] } }] };
    const out = contextToString(huge);
    expect(out.length).toBeLessThan(600_000);
    expect(JSON.parse(out).trimmed).toEqual(['boundaries']);
  });
});

describe('buildZoneNoteDoc', () => {
  const input = {
    comment: '  Border should follow Main St\nnot the alley  ', tag: 'bad-border',
    geometry: { type: 'LineString', coordinates: [[0.5, 0.5], [1.5, 0.5]] },
    searchId: 's1', searchName: 'TEST one', dayId: 'day-1', reporter: 'jack@example.com',
    zones: ZONES, boundaries: BOUNDARIES, zoneCountRequested: 25, zoneMethod: 'cells',
    buildSha: 'abc1234', generatorInfo: null,
  };

  it('builds the stored document', () => {
    const doc = buildZoneNoteDoc(input);
    expect(doc).toMatchObject({
      kind: 'zone-note', type: 'zone-note', status: 'new',
      title: 'Border should follow Main St',
      description: 'Border should follow Main St\nnot the alley',
      comment: 'Border should follow Main St\nnot the alley',
      tag: 'bad-border', searchId: 's1', searchName: 'TEST one', dayId: 'day-1',
      reporter: 'jack@example.com',
    });
    expect(doc).not.toHaveProperty('createdAt'); // the Firestore helper adds the server timestamp
  });

  it('stores geometry and context as JSON strings (Firestore rejects nested arrays)', () => {
    const doc = buildZoneNoteDoc(input);
    expect(typeof doc.geometry).toBe('string');
    expect(JSON.parse(doc.geometry)).toEqual(input.geometry);
    expect(typeof doc.context).toBe('string');
    const context = JSON.parse(doc.context);
    expect(context.touchedZones.map(z => z.number)).toEqual([1, 2]);
    expect(context.boundaries).toEqual(BOUNDARIES);
    expect(context).toMatchObject({ zoneCountRequested: 25, zoneMethod: 'cells', buildSha: 'abc1234', generatorInfo: null });
    for (const value of Object.values(doc)) expect(Array.isArray(value) || (value && typeof value === 'object')).toBeFalsy();
  });

  it('falls back to safe values', () => {
    const doc = buildZoneNoteDoc({ ...input, tag: 'nonsense', reporter: undefined, searchName: '', buildSha: undefined });
    expect(doc.tag).toBe('other');
    expect(doc.reporter).toBeNull();
    expect(doc.searchName).toBeNull();
    expect(JSON.parse(doc.context).buildSha).toBe('unknown');
  });
});

describe('parseZoneNote', () => {
  it('parses geometry and context back into objects', () => {
    const stored = buildZoneNoteDoc({
      comment: 'hi', tag: 'good', geometry: { type: 'Point', coordinates: [0.5, 0.5] },
      searchId: 's1', searchName: 'n', dayId: 'day-1', zones: ZONES, boundaries: BOUNDARIES,
    });
    const note = parseZoneNote({ id: 'n1', ...stored });
    expect(note.id).toBe('n1');
    expect(note.geometry).toEqual({ type: 'Point', coordinates: [0.5, 0.5] });
    expect(note.context.touchedZones.map(z => z.id)).toEqual(['a']);
  });
  it('survives broken or missing JSON', () => {
    const note = parseZoneNote({ id: 'n2', geometry: '{oops', context: undefined });
    expect(note.geometry).toBeNull();
    expect(note.context).toBeNull();
  });
});

describe('numberZoneNotes', () => {
  const ts = seconds => ({ seconds, nanoseconds: 0 });
  it('numbers oldest first, with not-yet-saved notes last', () => {
    const numbered = numberZoneNotes([
      { id: 'late', createdAt: ts(300) },
      { id: 'pending', createdAt: null },
      { id: 'early', createdAt: ts(100) },
      { id: 'mid', createdAt: ts(200) },
    ]);
    expect(numbered.map(n => [n.id, n.number])).toEqual([['early', 1], ['mid', 2], ['late', 3], ['pending', 4]]);
  });
  it('accepts ISO strings too (the reader script gets those from REST)', () => {
    const numbered = numberZoneNotes([
      { id: 'b', createdAt: '2026-12-12T10:00:00Z' },
      { id: 'a', createdAt: '2026-12-11T10:00:00Z' },
    ]);
    expect(numbered.map(n => n.id)).toEqual(['a', 'b']);
  });
});

describe('noteLabelPoint', () => {
  it('is the point itself, the middle of a line, and a spot inside an area', () => {
    expect(noteLabelPoint({ type: 'Point', coordinates: [3, 4] })).toEqual([3, 4]);
    const mid = noteLabelPoint({ type: 'LineString', coordinates: [[0, 0], [2, 0]] });
    expect(mid[0]).toBeCloseTo(1, 3);
    expect(mid[1]).toBeCloseTo(0, 3);
    const inside = noteLabelPoint(square(0, 0, 2));
    expect(inside[0]).toBeGreaterThan(0);
    expect(inside[0]).toBeLessThan(2);
    expect(noteLabelPoint(null)).toBeNull();
  });
});

describe('zoneNotesToFeatures', () => {
  const notes = [
    { id: 'n1', number: 1, status: 'new', tag: 'good', comment: 'ok', geometry: square(0, 0) },
    { id: 'n2', number: 2, status: 'resolved', tag: 'other', comment: 'done', geometry: { type: 'Point', coordinates: [1, 1] } },
    { id: 'n3', number: 3, status: 'new', tag: 'other', comment: 'broken', geometry: null },
  ];
  it('hides resolved notes unless asked, and skips notes with no geometry', () => {
    const { shapes, labels } = zoneNotesToFeatures(notes, { showResolved: false, selectedId: 'n1' });
    expect(shapes.features.map(f => f.properties.id)).toEqual(['n1']);
    expect(shapes.features[0].properties).toEqual({ id: 'n1', number: '1', selected: true, resolved: false });
    expect(labels.features).toHaveLength(1);
    expect(labels.features[0].geometry.type).toBe('Point');
    const all = zoneNotesToFeatures(notes, { showResolved: true });
    expect(all.shapes.features.map(f => f.properties.id)).toEqual(['n1', 'n2']);
  });
});

describe('ZONE_NOTE_TAGS', () => {
  it('lists the five tags', () => {
    expect(ZONE_NOTE_TAGS.map(t => t.label)).toEqual(['Bad border', 'Bad size', 'Bad shape', 'Good', 'Other']);
  });
});
