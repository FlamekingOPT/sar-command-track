import { describe, it, expect } from 'vitest';
import { buildSearchActions } from '../../src/search/searchActions.js';

const base = {
  readOnly: false, searchStatus: 'active', drawMode: 'idle',
  hasBoundaries: true, hasZones: true, boundaryNeedsZones: false,
  selectedZoneNumber: null, zoneEditing: false,
  boundariesUnlocked: false, showLockToggle: true,
  pinDropMode: false, commandBase: null,
  generatingZones: false, generatingStatus: '', copiedLink: false,
  searchCode: 'KUWY', compact: false,
};
const ids = s => buildSearchActions({ ...base, ...s }, {}).map(a => a.id);
const byId = (s, id) => buildSearchActions({ ...base, ...s }, {}).find(a => a.id === id);

describe('buildSearchActions', () => {
  it('active search with zones, desktop', () => {
    expect(ids({})).toEqual(['drawBoundary', 'lockBoundaries', 'dropPin', 'commandBase', 'copyLink', 'complete', 'reportIssue', 'signOut']);
    expect(byId({}, 'drawBoundary').label).toBe('📍 Add Boundary');
    expect(byId({}, 'lockBoundaries').label).toBe('🔒 Boundaries Locked');
    expect(byId({}, 'dropPin').label).toBe('📌 Drop Pin');
    expect(byId({}, 'commandBase').label).toBe('🏠 Set Command Base');
    expect(byId({}, 'copyLink').label).toBe('🔗 Copy Sign-Up Link');
    expect(byId({}, 'complete').label).toBe('■ Complete Search');
    expect(byId({}, 'reportIssue').label).toBe('🐛 Report Issue');
    expect(byId({}, 'signOut').label).toBe('Sign Out');
  });

  it('setup search with no boundaries', () => {
    const s = { searchStatus: 'setup', hasBoundaries: false, hasZones: false, showLockToggle: false };
    expect(byId(s, 'drawBoundary').label).toBe('📍 Step 1: Draw Search Boundary');
    expect(ids(s)).not.toContain('generate');
    expect(ids(s)).not.toContain('sendOut');
    expect(ids(s)).not.toContain('lockBoundaries');
  });

  it('setup search with zones offers send out', () => {
    expect(byId({ searchStatus: 'setup' }, 'sendOut').label).toBe('Step 3: Send Out Search');
  });

  it('boundary needing zones offers generate', () => {
    const a = byId({ boundaryNeedsZones: true }, 'generate');
    expect(a.kind).toBe('generate');
  });

  it('active-mode labels', () => {
    expect(byId({ drawMode: 'boundary' }, 'drawBoundary').label).toBe('✏ Drawing boundary… (double-click to finish)');
    expect(byId({ drawMode: 'boundary', compact: true }, 'drawBoundary').label).toBe('✏ Drawing boundary…');
    expect(byId({ pinDropMode: true }, 'dropPin').label).toBe('📌 Click map to drop pin…');
    expect(byId({ boundariesUnlocked: true }, 'lockBoundaries').label).toBe('🔓 Boundaries Unlocked');
    expect(byId({ commandBase: { address: '1 Main St' } }, 'commandBase').label).toBe('🏠 1 Main St');
    expect(byId({ copiedLink: true }, 'copyLink').label).toBe('✓ Copied');
  });

  it('reshape label follows selection and editing', () => {
    expect(byId({ selectedZoneNumber: 8 }, 'reshapeZone').label).toBe('✎ Reshape zone 8');
    expect(byId({ selectedZoneNumber: 8, zoneEditing: true }, 'reshapeZone').label).toBe('✓ Done reshaping');
    expect(ids({})).not.toContain('reshapeZone');
  });

  it('read-only search', () => {
    expect(ids({ readOnly: true, searchStatus: 'complete' })).toEqual(['reportIssue', 'signOut']);
    expect(ids({ readOnly: true, searchStatus: 'complete', compact: true })).toEqual(['bindCode', 'reportIssue', 'signOut']);
  });

  it('compact lock toggle is Edit boundaries and shows whenever there are boundaries', () => {
    const a = byId({ compact: true, showLockToggle: false }, 'lockBoundaries');
    expect(a.label).toBe('Edit boundaries');
    expect(a.tone).toBe('default');
    expect(byId({ compact: true, boundariesUnlocked: true }, 'lockBoundaries').tone).toBe('active');
    expect(ids({ compact: true, hasBoundaries: false, hasZones: false })).not.toContain('lockBoundaries');
  });

  it('passes handlers through as onClick', () => {
    const onDropPin = () => {};
    const a = buildSearchActions(base, { onDropPin }).find(x => x.id === 'dropPin');
    expect(a.onClick).toBe(onDropPin);
  });
});
