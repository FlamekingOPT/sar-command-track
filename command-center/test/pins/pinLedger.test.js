import { describe, it, expect } from 'vitest';
import { buildPinLedger, pinKey, formatPinTime } from '../../src/pins/pinLedger.js';

function ts(ms) {
  return { toMillis: () => ms }; // mimics a Firestore Timestamp
}

describe('pinKey', () => {
  it('joins kind and id', () => {
    expect(pinKey('pin', 'abc')).toBe('pin:abc');
    expect(pinKey('marker', 'xyz')).toBe('marker:xyz');
  });
});

describe('buildPinLedger', () => {
  it('keys entries by kind and id', () => {
    const { finds, commandPins } = buildPinLedger({
      pins: [{ id: 'p1', lat: 1, lng: 2, note: 'Staging', createdAt: ts(5) }],
      markers: [{ id: 'm1', volunteerId: 'v1', lat: 3, lng: 4, note: 'Shoe', createdAt: ts(6) }],
      volunteers: { v1: { name: 'Dovid' } },
    });
    expect(commandPins[0]).toMatchObject({ key: 'pin:p1', kind: 'pin', id: 'p1', lat: 1, lng: 2, note: 'Staging', by: null, timeMs: 5 });
    expect(finds[0]).toMatchObject({ key: 'marker:m1', kind: 'marker', id: 'm1', lat: 3, lng: 4, note: 'Shoe', by: 'Dovid', timeMs: 6 });
  });

  it('sorts newest first with pending (null createdAt) on top', () => {
    const { commandPins } = buildPinLedger({
      pins: [
        { id: 'old', lat: 0, lng: 0, note: 'a', createdAt: ts(1) },
        { id: 'pending', lat: 0, lng: 0, note: 'b', createdAt: null },
        { id: 'new', lat: 0, lng: 0, note: 'c', createdAt: ts(9) },
      ],
      markers: [],
      volunteers: {},
    });
    expect(commandPins.map(e => e.id)).toEqual(['pending', 'new', 'old']);
    expect(commandPins[0].timeMs).toBeNull();
  });

  it('falls back to Unknown searcher and No note', () => {
    const { finds } = buildPinLedger({
      pins: [],
      markers: [{ id: 'm1', volunteerId: 'ghost', lat: 0, lng: 0, note: '', createdAt: ts(1) }],
      volunteers: {},
    });
    expect(finds[0].by).toBe('Unknown searcher');
    expect(finds[0].note).toBe('No note');
  });

  it('tolerates missing inputs', () => {
    expect(buildPinLedger({})).toEqual({ finds: [], commandPins: [] });
  });
});

describe('formatPinTime', () => {
  it('pads to HH:MM and returns empty for null', () => {
    const ms = new Date(2026, 0, 1, 9, 5).getTime();
    expect(formatPinTime(ms)).toBe('09:05');
    expect(formatPinTime(null)).toBe('');
  });
});
