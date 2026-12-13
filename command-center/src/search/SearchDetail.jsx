import { useState, useEffect, useRef, useMemo } from 'react';
import * as turf from '@turf/turf';
import { CommandMap } from '../map/CommandMap';
import { ZonePanel } from '../ui/ZonePanel';
import { PinForm } from '../ui/PinForm';
import { allocateZoneCounts, orderZonesForNumbering } from '../zones/subdivider';
import { gridZones } from '../zones/grid';
import { cellZones } from '../zones/cellZones';
import { fetchCellInputs } from '../zones/cellInputs';
import { validateZonePolygon, zonesToGenerate } from '../zones/reshape';
import { createZones, updateZoneStatus, updateZonePolygon, deleteZone, watchZones, deleteZonesForBoundary } from '../firebase/zones';
import { updateSearchBoundaries, updateSearchCommandBase, publishSearch, completeSearch, watchSearch } from '../firebase/searches';
import { watchTracks, watchMarkers, deleteMarker } from '../firebase/live';
import { buildPinLedger } from '../pins/pinLedger';
import { createPin, deletePin, watchPins } from '../firebase/pins';
import { createMessage, watchMessages } from '../firebase/messages';
import { geocodeAddress } from '../map/geocode';
import { FeedbackForm } from '../feedback/FeedbackForm';
import { watchZoneNotes } from '../firebase/feedback';
import { ZoneNotesPanel } from './ZoneNotesPanel';
import { parseZoneNote, numberZoneNotes, zoneNotesToFeatures, generatorInfoFromNotice } from './zoneNotes';
import { buildSearchActions } from './searchActions';
import { DesktopToolbar } from './DesktopToolbar';
import { CompactTopBar, CompactBanner, ModeBar } from './CompactChrome';
import { BottomSheet } from '../ui/BottomSheet';
import { unlockedBoundaryIdsFor, zoneBelongsTo } from './boundaryLocks';
import { useIsCompact } from '../ui/useIsCompact';

const DAY_ID = 'day-1';
// TEST VERSION switch: a build made with VITE_ZONE_TEST=1 (the preview site)
// adds the orange test bar — generator options, Clear zones, Zone notes.
// The street-following zone generator itself is live (Jack, 2026-12-13): the
// live build uses it by default, with the plain grid as a fallback choice.
const ZONE_TEST = import.meta.env.VITE_ZONE_TEST === '1';

export function SearchDetail({ searchId, volunteers, onBack, onLogout }) {
  const [searchName, setSearchName] = useState('');
  const [searchStatus, setSearchStatus] = useState('setup');
  const [drawMode, setDrawMode] = useState('idle');
  const [boundaries, setBoundaries] = useState([]);
  const [zoneCount, setZoneCount] = useState(25);
  const [zoneMethod, setZoneMethod] = useState('cells');
  const [generateNotice, setGenerateNotice] = useState('');
  // How uneven zone workloads may get to keep borders on main roads: 'strict'
  // is 2× (Jack, 2026-12-13, after the test-site runs). The test bar can change it.
  const [mainRoads, setMainRoads] = useState('strict');
  const [zoneShape, setZoneShape] = useState('square');
  const [generatingZones, setGeneratingZones] = useState(false);
  const [generatingStatus, setGeneratingStatus] = useState('');
  const [generateError, setGenerateError] = useState('');
  const [zones, setZones] = useState([]);
  const [tracks, setTracks] = useState([]);
  const [liveMarkers, setLiveMarkers] = useState([]);
  const [copiedLink, setCopiedLink] = useState(false);
  const [searchCode, setSearchCode] = useState('');
  const [selectedZoneId, setSelectedZoneId] = useState(null);
  const [zoneEditId, setZoneEditId] = useState(null);
  const [zoneEditError, setZoneEditError] = useState('');
  const [pins, setPins] = useState([]);
  const [messages, setMessages] = useState([]);
  const [pinDropMode, setPinDropMode] = useState(false);
  const [pendingPinLocation, setPendingPinLocation] = useState(null);
  const [selectedPinKey, setSelectedPinKey] = useState(null);
  const [panelTab, setPanelTab] = useState('zones');
  const [commandBase, setCommandBase] = useState(null);
  const [commandBaseError, setCommandBaseError] = useState('');
  const [editingCommandBase, setEditingCommandBase] = useState(false);
  const [showFeedback, setShowFeedback] = useState(false);
  const [commandBaseInput, setCommandBaseInput] = useState('');
  const [savingCommandBase, setSavingCommandBase] = useState(false);
  const [boundariesUnlocked, setBoundariesUnlocked] = useState(false);
  const mapRef = useRef(null);
  const compact = useIsCompact();
  const [menuOpen, setMenuOpen] = useState(false);
  const [sheetState, setSheetState] = useState('peek');
  const [sheetHeight, setSheetHeight] = useState(0);
  const [selectedBoundaryId, setSelectedBoundaryId] = useState(null);
  const [drawCanFinish, setDrawCanFinish] = useState(false);

  // ── Zone notes (TEST VERSION only; everything here is inert unless
  // ZONE_TEST) — draw an area/line/point and comment on the generated zones.
  const [showZoneNotes, setShowZoneNotes] = useState(false);
  const [zoneNotes, setZoneNotes] = useState([]);
  const [noteDrawType, setNoteDrawType] = useState(null); // 'polygon' | 'line' | 'point' while drawing
  const [pendingNoteGeometry, setPendingNoteGeometry] = useState(null); // drawn, comment not saved yet
  const [selectedNoteId, setSelectedNoteId] = useState(null);
  const [showResolvedNotes, setShowResolvedNotes] = useState(false);

  useEffect(() => {
    if (!ZONE_TEST) return;
    return watchZoneNotes(
      searchId,
      stored => setZoneNotes(numberZoneNotes(stored.map(parseZoneNote))),
      err => console.error('watchZoneNotes failed:', err),
    );
  }, [searchId]);

  const zoneNoteFeatures = useMemo(() => {
    if (!ZONE_TEST || !showZoneNotes) return null;
    // The shape just drawn has already left Draw; keep it on the overlay while
    // its comment is being typed.
    const pending = pendingNoteGeometry ? [{ id: 'pending', number: '+', status: 'new', geometry: pendingNoteGeometry }] : [];
    return zoneNotesToFeatures([...zoneNotes, ...pending], {
      showResolved: showResolvedNotes,
      selectedId: pendingNoteGeometry ? 'pending' : selectedNoteId,
    });
  }, [showZoneNotes, zoneNotes, pendingNoteGeometry, showResolvedNotes, selectedNoteId]);

  // Draw can only do one job at a time: a note drawing gives way to boundary
  // drawing, zone reshaping and pin dropping.
  useEffect(() => {
    if (noteDrawType && (drawMode !== 'idle' || zoneEditId || pinDropMode)) setNoteDrawType(null);
  }, [noteDrawType, drawMode, zoneEditId, pinDropMode]);

  function handleToggleZoneNotes() {
    setNoteDrawType(null);
    setPendingNoteGeometry(null);
    setSelectedNoteId(null);
    setShowZoneNotes(s => !s);
  }

  function handleNoteDrawType(type) {
    setDrawMode('idle');
    setZoneEditId(null);
    setPinDropMode(false);
    setPendingNoteGeometry(null);
    setSelectedNoteId(null);
    setNoteDrawType(current => (current === type ? null : type));
  }

  function handleNoteDrawn(geometry) {
    setNoteDrawType(null);
    setPendingNoteGeometry(geometry);
  }

  function handleSelectNote(noteId, { fly = false } = {}) {
    setSelectedNoteId(noteId);
    const note = fly ? zoneNotes.find(n => n.id === noteId) : null;
    if (note?.geometry) mapRef.current?.flyToZone({ polygon: note.geometry });
  }
  // ── end zone notes

  useEffect(() => {
    if (!showFeedback) return;
    const onKeyDown = e => { if (e.key === 'Escape') setShowFeedback(false); };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showFeedback]);

  function handleOpenCommandBaseEditor() {
    if (readOnly) return;
    setCommandBaseInput(commandBase?.address ?? '');
    setCommandBaseError('');
    setEditingCommandBase(true);
  }

  async function handleSaveCommandBase() {
    const address = commandBaseInput.trim();
    setSavingCommandBase(true);
    try {
      setCommandBaseError('');
      const base = address ? await geocodeAddress(address) : null;
      await updateSearchCommandBase(searchId, base);
      setEditingCommandBase(false);
    } catch (err) {
      console.error('handleSaveCommandBase failed:', err);
      setCommandBaseError(err.message ?? 'Could not find that address.');
    } finally {
      setSavingCommandBase(false);
    }
  }

  function handleZoneClick(zone) {
    setSelectedZoneId(zone.id);
    mapRef.current?.flyToZone(zone, { bottomInset: compact ? sheetHeight : 0 });
  }

  // The map hands back an id (layer features carry properties, not documents).
  function handleZoneClickById(zoneId) {
    if (zoneEditId) return; // clicks belong to Draw while reshaping
    const zone = zones.find(z => z.id === zoneId);
    if (zone) setSelectedZoneId(zone.id);
  }

  function handleToggleZoneEdit() {
    setZoneEditError('');
    setZoneEditId(current => (current ? null : selectedZoneId));
  }

  async function handleZoneReshaped({ id, geometry }) {
    const result = validateZonePolygon(geometry);
    if (!result.ok) {
      // Leave Draw holding the bad shape so the user can keep dragging it back
      // into something valid; nothing is written until it validates.
      setZoneEditError(result.error);
      return;
    }
    setZoneEditError('');
    try {
      // Test version: the first reshape also keeps the generator's original
      // shape on the zone (generatedPolygon), for comparing against the edit.
      const previous = ZONE_TEST ? zones.find(z => z.id === id)?.polygon ?? null : null;
      await updateZonePolygon(searchId, DAY_ID, id, result.geometry, previous);
    } catch (err) {
      console.error('handleZoneReshaped failed:', err);
      setZoneEditError('Could not save the new shape — check your connection.');
    }
  }

  async function handleZoneDeleted(id) {
    const zone = zones.find(z => z.id === id);
    // Draw already dropped the feature locally; either way exit reshape mode —
    // on cancel the zone itself is untouched (nothing was written to
    // Firestore yet) and re-renders normally from the zones layer once Draw
    // releases it.
    setZoneEditId(null);
    if (!window.confirm(`Delete zone ${zone?.number ?? ''}? This cannot be undone.`)) return;
    setSelectedZoneId(null);
    try {
      await deleteZone(searchId, DAY_ID, id);
    } catch (err) {
      console.error('handleZoneDeleted failed:', err);
      setZoneEditError('Could not delete the zone — check your connection.');
    }
  }

  useEffect(() => watchZones(searchId, DAY_ID, setZones), [searchId]);

  // Never leave a zone in Draw that the panel no longer points at.
  useEffect(() => {
    if (zoneEditId && zoneEditId !== selectedZoneId) setZoneEditId(null);
  }, [selectedZoneId, zoneEditId]);

  useEffect(() => {
    const stopTracks = watchTracks(searchId, DAY_ID, setTracks);
    const stopMarkers = watchMarkers(searchId, DAY_ID, setLiveMarkers);
    const stopPins = watchPins(searchId, DAY_ID, setPins);
    const stopMessages = watchMessages(searchId, DAY_ID, setMessages);
    return () => { stopTracks(); stopMarkers(); stopPins(); stopMessages(); };
  }, [searchId]);

  function handleTogglePinDrop() {
    setPendingPinLocation(null);
    setPinDropMode(m => !m);
  }

  function handlePinDrop(location) {
    setPendingPinLocation(location);
  }

  async function handleSavePin(note) {
    if (readOnly) return;
    const location = pendingPinLocation;
    setPendingPinLocation(null);
    setPinDropMode(false);
    try {
      await createPin(searchId, DAY_ID, { ...location, note });
    } catch (err) {
      console.error('handleSavePin failed:', err);
    }
  }

  function handlePinSelectFromLedger(entry) {
    setSelectedPinKey(entry.key);
    mapRef.current?.flyToPoint(entry, { bottomInset: compact ? sheetHeight : 0 });
  }

  function handlePinSelectFromMap(key) {
    setSelectedPinKey(key);
    setPanelTab('pins');
    setSheetState('half'); // compact: bring the row up; no effect on desktop
  }

  async function handlePinDelete(entry) {
    if (readOnly) return;
    const what = entry.kind === 'marker' ? 'searcher find' : 'pin';
    if (!window.confirm(`Delete this ${what}? (${entry.note})`)) return;
    try {
      if (entry.kind === 'marker') await deleteMarker(searchId, DAY_ID, entry.id);
      else await deletePin(searchId, DAY_ID, entry.id);
      setSelectedPinKey(k => (k === entry.key ? null : k));
    } catch (err) {
      console.error('handlePinDelete failed:', err);
    }
  }

  useEffect(() => {
    return watchSearch(searchId, search => {
      if (search.name) setSearchName(search.name);
      if (search.code) setSearchCode(search.code);
      if (search.status) setSearchStatus(search.status);
      setBoundaries(search.boundaries ?? []);
      setCommandBase(search.commandBase ?? null);
    });
  }, [searchId]);

  const readOnly = searchStatus === 'complete';

  const pinLedger = buildPinLedger({ pins, markers: liveMarkers, volunteers });

  // A selected pin can vanish under us (deleted here, by another command
  // screen, or the searcher's marker removed) — don't leave the map ring and
  // row highlight pointing at a ghost.
  const ledgerKeys = [...pinLedger.finds, ...pinLedger.commandPins].map(e => e.key).join('|');
  useEffect(() => {
    if (selectedPinKey && !ledgerKeys.split('|').includes(selectedPinKey)) setSelectedPinKey(null);
  }, [ledgerKeys, selectedPinKey]);

  // Line stays visible forever (the walked path is the record); only the live
  // position dot should disappear once that volunteer's zone is marked searched.
  const statusByVolunteer = Object.fromEntries(
    zones.filter(z => z.assignedTo).map(z => [z.assignedTo, z.status])
  );
  const tracksWithStatus = tracks.map(t => ({ ...t, zoneStatus: statusByVolunteer[t.volunteerId] }));

  // Locking rules live in boundaryLocks.js (desktop vs. compact/touch).
  // Memoized: CommandMap's boundary-sync effect depends on this Set by
  // reference, and calls draw.set(...) whenever it changes — which Mapbox
  // GL Draw implicitly resets to simple_select mode. A fresh Set on every
  // render (including the one from toggling draw mode) made every "Draw
  // Boundary" click silently undo itself (fae2ac8).
  const unlockedBoundaryIds = useMemo(
    () => unlockedBoundaryIdsFor({ boundaries, zones, unlocked: boundariesUnlocked, compact }),
    [boundaries, zones, boundariesUnlocked, compact],
  );

  async function handleFeatureDrawn(feature) {
    if (readOnly) return;
    setDrawMode('idle');
    try {
      const next = [...boundaries, { id: String(feature.id ?? crypto.randomUUID()), geometry: feature.geometry }];
      setBoundaries(next);
      await updateSearchBoundaries(searchId, next);
    } catch (err) {
      console.error('handleFeatureDrawn failed:', err);
    }
  }

  async function handleBoundaryEdited(updated) {
    if (readOnly) return;
    const hasZones = zones.some(z => zoneBelongsTo(z, updated.id));
    if (hasZones && searchStatus === 'active'
        && !window.confirm("Searchers may already be assigned to this boundary's zones. Editing deletes its zones — continue?")) {
      setBoundaries(prev => [...prev]); // re-sync the map back to the stored shape
      return;
    }
    const next = boundaries.map(b => (b.id === updated.id ? { ...b, geometry: updated.geometry } : b));
    setBoundaries(next);
    await updateSearchBoundaries(searchId, next);
    if (hasZones) await deleteZonesForBoundary(searchId, DAY_ID, updated.id);
  }

  async function handleBoundaryDeleted(boundaryId) {
    if (readOnly) return;
    const hasZones = zones.some(z => zoneBelongsTo(z, boundaryId));
    if (hasZones && searchStatus === 'active'
        && !window.confirm("Searchers may already be assigned to this boundary's zones. Deleting removes them — continue?")) {
      setBoundaries(prev => [...prev]);
      return;
    }
    const next = boundaries.filter(b => b.id !== boundaryId);
    setBoundaries(next);
    await updateSearchBoundaries(searchId, next);
    if (hasZones) await deleteZonesForBoundary(searchId, DAY_ID, boundaryId);
  }

  // Test version only: lets the lab copy the exact boundaries and zones of a
  // test search (read from the browser console as window.__zoneTest).
  useEffect(() => {
    if (!ZONE_TEST) return undefined;
    window.__zoneTest = { boundaries, zones, generateNotice };
    return () => { delete window.__zoneTest; };
  }, [boundaries, zones, generateNotice]);

  async function handleGenerateZones() {
    if (!boundaries.length) return;
    setGeneratingZones(true);
    setGenerateError('');
    setGenerateNotice('');
    const failures = [];
    try {
      // Per-boundary retry for free: only boundaries with no zones yet are
      // (re)generated, and the requested total is reduced by what already exists.
      const targets = boundaries
        .map(b => ({ ...b, feature: { type: 'Feature', geometry: b.geometry, properties: {} } }))
        .filter(b => !zones.some(z => zoneBelongsTo(z, b.id)));
      if (!targets.length) { setGeneratingZones(false); return; }
      const remaining = zonesToGenerate(zoneCount);

      // No street data, no rules — a plain even grid clipped to each
      // boundary, split by AREA share across boundaries (2026-09-17: dropped
      // the street/hard-barrier logic entirely per command's call; zone
      // quality is being tackled separately).
      const notices = [];
      const alloc = allocateZoneCounts(remaining, targets.map(t => turf.area(t.feature)));
      const all = []; // { poly, boundaryId } across every target boundary
      if (zoneMethod !== 'grid') {
        // Street-effort-balanced zones that respect freeways/rivers and follow streets.
        const info = [];
        for (let i = 0; i < targets.length; i++) {
          const t = targets[i];
          let inputs;
          try {
            inputs = await fetchCellInputs(t.feature, {
              mapboxToken: import.meta.env.VITE_MAPBOX_TOKEN,
              onProgress: (done, total) => setGeneratingStatus(done < total ? `Loading streets ${done}/${total} (uncached areas can take a minute)…` : "Building zones…"),
            });
          } catch (err) {
            // Never leave command with no zones: without street data the
            // generator still makes even, gap-free zones (balanced by area).
            console.warn('[zone test] street data unavailable:', err);
            inputs = { streetLines: [], barrierLines: [], tiles: 0, fromOverpass: 0, failed: err.message };
          }
          setGeneratingStatus('Building zones…');
          await new Promise(resolve => setTimeout(resolve, 0)); // let the status paint
          const started = performance.now();
          const { zones: made, stats } = cellZones(t.feature, alloc[i], { ...inputs, snapToStreets: zoneMethod === 'cells', mainRoads, shape: zoneShape });
          for (const z of made) {
            // A zone in several pieces is saved as one zone per piece, so
            // every stored zone stays a plain Polygon like the grid's.
            const parts = z.geometry.type === 'MultiPolygon'
              ? z.geometry.coordinates.map(c => turf.polygon(c))
              : [turf.polygon(z.geometry.coordinates)];
            for (const p of parts) all.push({ poly: p, boundaryId: t.id });
          }
          const efforts = made.map(z => z.properties.effort).filter(e => e > 0);
          const spread = efforts.length ? Math.max(...efforts) / Math.min(...efforts) : 0;
          if (!ZONE_TEST) {
            // Live: say only what command needs to act on.
            if (inputs.failed) info.push(`No street data (${inputs.failed}): zones are even by area only and their edges do not follow streets. To retry, delete the boundary's zones and Generate again, or switch to "Plain grid (old)"`);
            continue;
          }
          info.push(`${made.length} zones, workload spread ${spread.toFixed(2)}×, `
            + `${inputs.streetLines.length} streets, ${inputs.barrierLines.length} barrier lines, `
            + `${stats.compartments} compartments, `
            + `main roads ${mainRoads}${stats.mainRoadProfile ? ` (held ${stats.mainRoadProfile}, limit ${stats.maxSpreadAllowed}×)` : ''}: ${stats.zonesCutByMajor} zones have a main road inside (~${stats.majorInsideM} m), `
            + `${stats.leftoversHandedOver} main-road leftovers and ${stats.sliversHandedOver} slivers handed to neighbours, ${stats.thinStripsHandedOver} thin strips straightened, ${stats.bordersStraightened} interlocking borders re-split straight, `
            + `${stats.turnsPerZone} corners per zone, thinnest zone shape ${stats.shapeWorst} (floor 0.36, ${stats.zonesBelowShapeFloor} below), `
            + (stats.corners ? `${Math.round((100 * (stats.snappedCorners - stats.snapsUndone)) / stats.corners)}% of corners on a street, ` : '')
            + `${Math.round(performance.now() - started)} ms`
            + (inputs.fromMapbox ? ', street data from Mapbox' : '')
            + (inputs.fromOverpass ? ', street data from public Overpass servers' : '')
            + (inputs.failed ? ` — NO STREET DATA (${inputs.failed}). Zones are even by area only and edges do not follow streets. To retry: delete the zones and Generate again` : ''));
          console.info('[zone test] cellZones', { boundaryId: t.id, stats, spread });
        }
        if (info.length) notices.push(ZONE_TEST ? `TEST generator: ${info.join(' | ')}.` : `${info.join(' | ')}.`);
      } else {
        targets.forEach((t, i) => {
          const polys = gridZones(t.feature, alloc[i]);
          for (const p of polys) all.push({ poly: p, boundaryId: t.id });
        });
      }

      if (all.length) {
        // Numbering reads like a page ACROSS all boundaries: north rows first,
        // west→east — zone 47 sits next to zone 46 on the map.
        const boundaryIdByPoly = new Map(all.map(a => [a.poly, a.boundaryId]));
        const ordered = orderZonesForNumbering(all.map(a => a.poly));
        const firstNumber = zones.reduce((m, z) => Math.max(m, z.number), 0) + 1;
        const toCreate = ordered.map((p, k) => ({
          number: firstNumber + k,
          polygon: p.geometry,
          boundaryId: boundaryIdByPoly.get(p),
        }));
        setGeneratingStatus(`Saving ${toCreate.length} zones…`);
        await createZones(searchId, DAY_ID, toCreate);
        if (toCreate.length !== remaining && !notices.length) {
          notices.push(`Generated ${toCreate.length} zones (requested ${remaining}).`);
        }
      }
      if (notices.length) setGenerateNotice(notices.join(' '));
    } catch (err) {
      console.error('handleGenerateZones failed:', err);
      failures.push(err.message);
    }
    if (failures.length) {
      setGenerateError(`${failures.join(' — ')}. Other boundaries' zones were saved; press Generate again to retry just the failed ones.`);
    }
    setGeneratingStatus('');
    setGeneratingZones(false);
  }

  async function handleStatusChange(zoneId, status) {
    await updateZoneStatus(searchId, DAY_ID, zoneId, status);
  }

  async function handleSendMessage({ to, text }) {
    if (readOnly) return;
    await createMessage(searchId, DAY_ID, { to, text });
  }

  async function handleComplete() {
    if (!window.confirm('Complete this search? Volunteers will no longer be able to sign up.')) return;
    await completeSearch(searchId);
    onBack();
  }

  function handleCopyPickerLink() {
    const url = `${import.meta.env.VITE_SEARCHER_APP_URL}/pick/${searchId}`;
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(url).catch(() => window.prompt('Copy this link:', url));
    } else {
      window.prompt('Copy this link:', url);
    }
    setCopiedLink(true);
    setTimeout(() => setCopiedLink(false), 2000);
  }

  const selectedZone = zones.find(z => z.id === selectedZoneId);
  const actions = buildSearchActions({
    readOnly, searchStatus, drawMode,
    hasBoundaries: boundaries.length > 0,
    hasZones: zones.length > 0,
    boundaryNeedsZones: boundaries.some(b => !zones.some(z => zoneBelongsTo(z, b.id))),
    selectedZoneNumber: selectedZoneId ? (selectedZone?.number ?? '') : null,
    zoneEditing: !!zoneEditId,
    boundariesUnlocked,
    showLockToggle: boundaries.some(b => zones.some(z => zoneBelongsTo(z, b.id))),
    pinDropMode, commandBase, generatingZones, generatingStatus, copiedLink, searchCode,
    feedbackOpen: showFeedback,
    compact,
  }, {
    onToggleDrawBoundary: () => setDrawMode(m => (m === 'boundary' ? 'idle' : 'boundary')),
    onToggleZoneEdit: handleToggleZoneEdit,
    onToggleBoundaryLock: () => setBoundariesUnlocked(u => !u),
    onDropPin: handleTogglePinDrop,
    onEditCommandBase: handleOpenCommandBaseEditor,
    onGenerate: handleGenerateZones,
    onSendOut: async () => { await publishSearch(searchId); },
    onCopyLink: handleCopyPickerLink,
    onComplete: handleComplete,
    onReportIssue: () => setShowFeedback(s => !s),
    onSignOut: onLogout,
  });

  // Compact-only: which floating mode bar (if any) is showing.
  const mode = !compact || readOnly ? null
    : drawMode === 'boundary' ? 'draw'
    : zoneEditId ? 'reshape'
    : pinDropMode && !pendingPinLocation ? 'pin'
    : boundariesUnlocked ? 'editBoundaries'
    : null;

  // Starting any mode collapses the sheet so the map is free to tap.
  useEffect(() => { if (mode) setSheetState('peek'); }, [mode]);
  // Leaving boundary edit drops the stale selection (Delete would target it).
  useEffect(() => { if (!boundariesUnlocked) setSelectedBoundaryId(null); }, [boundariesUnlocked]);
  // Draw's trash doesn't fire selectionchange — drop a selection whose
  // boundary is gone so Delete boundary doesn't linger.
  useEffect(() => {
    if (selectedBoundaryId && !boundaries.some(b => b.id === selectedBoundaryId)) setSelectedBoundaryId(null);
  }, [boundaries, selectedBoundaryId]);

  const bannerItems = [
    generateError && { key: 'gen-error', tone: 'error', text: generateError, onDismiss: () => setGenerateError('') },
    generateNotice && { key: 'gen-notice', tone: 'notice', text: generateNotice, onDismiss: () => setGenerateNotice('') },
    commandBaseError && { key: 'cb-error', tone: 'error', text: commandBaseError, onDismiss: () => setCommandBaseError('') },
    zoneEditError && { key: 'zone-error', tone: 'error', text: zoneEditError, onDismiss: () => setZoneEditError('') },
  ].filter(Boolean);

  const assignedCount = new Set(zones.filter(z => z.assignedTo).map(z => z.assignedTo)).size;
  const pinCount = pinLedger.finds.length + pinLedger.commandPins.length;
  const peekContent = selectedZone ? (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14, color: '#111827' }}>
      <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        <b>Zone {selectedZone.number}</b>
        {' · '}{selectedZone.assignedTo ? (volunteers[selectedZone.assignedTo]?.name ?? 'Unknown searcher') : 'Open'}
        {' · '}{(selectedZone.status ?? '').replace(/_/g, ' ')}
      </span>
      {!readOnly && (
        <button onClick={handleToggleZoneEdit} style={{ minHeight: 36, padding: '6px 12px', background: zoneEditId ? '#f59e0b' : '#1e3a5f', color: '#fff', borderRadius: 8, fontSize: 13 }}>
          {zoneEditId ? 'Done' : 'Reshape'}
        </button>
      )}
      <button onClick={() => setSelectedZoneId(null)} aria-label="Clear zone selection" style={{ minHeight: 36, padding: '6px 10px', background: 'transparent', color: '#6b7280' }}>✕</button>
    </div>
  ) : (
    <div style={{ fontSize: 14, color: '#111827', textAlign: 'center' }}>
      <b>Zones {zones.length}</b> · <b>Pins {pinCount}</b> <span style={{ color: '#6b7280' }}>· {assignedCount} assigned</span>
    </div>
  );

  const zonePanel = (
    <ZonePanel
      zones={zones}
      volunteers={volunteers}
      messages={messages}
      onStatusChange={handleStatusChange}
      onZoneClick={handleZoneClick}
      onSendMessage={handleSendMessage}
      selectedZoneId={selectedZoneId}
      readOnly={readOnly}
      tab={panelTab}
      onTabChange={setPanelTab}
      ledger={pinLedger}
      selectedPinKey={selectedPinKey}
      onPinSelect={handlePinSelectFromLedger}
      onPinDelete={handlePinDelete}
      compact={compact}
    />
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: compact ? '100dvh' : '100vh' }}>
      {/* TEST VERSION bar: everything the zone generator test adds sits here,
          so the toolbar below stays exactly the live one. */}
      {ZONE_TEST && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center', justifyContent: 'center', background: '#f59e0b', color: '#1e293b', fontWeight: 700, fontSize: 13, padding: '3px 8px' }}>
          <span>{compact ? 'TEST VERSION — real database' : 'TEST VERSION — zone generator prototype. Uses the REAL database: name test searches "TEST".'}</span>
          {!readOnly && (
            <select
              value={zoneMethod} onChange={e => setZoneMethod(e.target.value)}
              title="Test version only: which zone generator to use"
              style={{ padding: '3px 6px', background: '#fff7ed', border: '1px solid #b45309', color: '#1e293b', borderRadius: 4, fontSize: 13, maxWidth: '100%' }}>
              <option value="cells">New: edges follow streets (test)</option>
              <option value="cells-hex">New: hexagon edges (test)</option>
              <option value="grid">Current: plain grid (live)</option>
            </select>
          )}
          {!readOnly && zoneMethod === 'cells' && (
            <select
              value={zoneShape} onChange={e => setZoneShape(e.target.value)}
              title="Test version only. Main-road blocks: each area between main roads gets whole zones. Straight cuts only: square zones along the street grid; main roads can end up inside zones. Follow main roads: borders hold to main roads; zones can interlock."
              style={{ padding: '3px 6px', background: '#fff7ed', border: '1px solid #b45309', color: '#1e293b', borderRadius: 4, fontSize: 13, maxWidth: '100%' }}>
              <option value="square">Shape: main-road blocks</option>
              <option value="grid">Shape: straight cuts only</option>
              <option value="roads">Shape: follow main roads</option>
            </select>
          )}
          {!readOnly && zoneMethod === 'cells' && (
            <select
              value={mainRoads} onChange={e => setMainRoads(e.target.value)}
              title="Test version only: how uneven zone workloads may get in exchange for keeping zone borders on main roads. The generator holds main roads as hard as it can within this limit."
              style={{ padding: '3px 6px', background: '#fff7ed', border: '1px solid #b45309', color: '#1e293b', borderRadius: 4, fontSize: 13, maxWidth: '100%' }}>
              <option value="strict">Uneven up to 2× (live)</option>
              <option value="balanced">Uneven up to 1.7×</option>
              <option value="off">Main roads: ignore</option>
            </select>
          )}
          {/* Clear every zone so Generate can run again on the same boundaries. */}
          {searchStatus === 'setup' && zones.length > 0 && (
            <button
              title="Test version only: deletes all zones of this search (boundaries and zone notes stay) so you can Generate again."
              onClick={async () => {
                if (!window.confirm('Delete all zones of this search? Boundaries and zone notes stay.')) return;
                setGenerateNotice('');
                for (const b of boundaries) await deleteZonesForBoundary(searchId, DAY_ID, b.id);
              }}
              style={{ background: '#b45309', color: '#fff', padding: '3px 10px', fontWeight: 600, fontSize: 13 }}>
              ♻ Clear zones (test)
            </button>
          )}
          <button onClick={handleToggleZoneNotes} style={{ background: showZoneNotes ? '#ea580c' : '#334155', color: '#fff', padding: '3px 10px', fontSize: 13 }}>
            ✍ Zone notes{zoneNotes.some(n => n.status !== 'resolved') ? ` (${zoneNotes.filter(n => n.status !== 'resolved').length})` : ''}
          </button>
        </div>
      )}
      {compact ? (
        <CompactTopBar
          searchName={searchName}
          searchStatus={searchStatus}
          readOnly={readOnly}
          onBack={onBack}
          actions={actions}
          menuOpen={menuOpen}
          onMenuOpenChange={setMenuOpen}
          commandBaseEditor={{
            editing: !readOnly && editingCommandBase,
            value: commandBaseInput,
            onChange: setCommandBaseInput,
            onSave: handleSaveCommandBase,
            onCancel: () => setEditingCommandBase(false),
            saving: savingCommandBase,
          }}
          zoneCount={zoneCount}
          onZoneCountChange={setZoneCount}
          zoneMethod={ZONE_TEST ? undefined : zoneMethod}
          onZoneMethodChange={setZoneMethod}
        />
      ) : <DesktopToolbar
        actions={actions}
        searchName={searchName}
        searchCode={searchCode}
        readOnly={readOnly}
        onBack={onBack}
        zoneEditError={zoneEditError}
        commandBaseEditor={{
          editing: !readOnly && editingCommandBase,
          value: commandBaseInput,
          onChange: setCommandBaseInput,
          onSave: handleSaveCommandBase,
          onCancel: () => setEditingCommandBase(false),
          saving: savingCommandBase,
          error: commandBaseError,
        }}
        zoneCount={zoneCount}
        onZoneCountChange={setZoneCount}
        zoneMethod={ZONE_TEST ? undefined : zoneMethod}
        onZoneMethodChange={setZoneMethod}
        generateError={generateError}
        generateNotice={generateNotice}
      />}
      <div style={{ display: 'flex', flex: 1, overflow: 'hidden' }}>
        <div style={{ position: 'relative', flex: 1, height: '100%' }}>
          <CommandMap
            ref={mapRef}
            commandBase={commandBase}
            drawMode={readOnly ? 'idle' : drawMode}
            onFeatureDrawn={handleFeatureDrawn}
            boundaries={boundaries}
            editable={!readOnly}
            unlockedBoundaryIds={unlockedBoundaryIds}
            onBoundaryEdited={handleBoundaryEdited}
            onBoundaryDeleted={handleBoundaryDeleted}
            zones={zones}
            tracks={tracksWithStatus}
            liveMarkers={liveMarkers}
            volunteers={volunteers}
            selectedZoneId={selectedZoneId}
            onZoneClick={handleZoneClickById}
            zoneEditId={zoneEditId}
            onZoneReshaped={handleZoneReshaped}
            onZoneDeleted={handleZoneDeleted}
            pins={pins}
            pinDropMode={pinDropMode}
            onPinDrop={handlePinDrop}
            onPinSelect={handlePinSelectFromMap}
            selectedPinKey={selectedPinKey}
            compact={compact}
            onDrawCanFinishChange={setDrawCanFinish}
            onBoundarySelect={setSelectedBoundaryId}
            onDrawExit={() => setDrawMode('idle')}
            noteDrawType={ZONE_TEST && showZoneNotes ? noteDrawType : null}
            onNoteDrawn={handleNoteDrawn}
            onNoteDrawCancelled={() => setNoteDrawType(null)}
            zoneNotes={zoneNoteFeatures}
            onNoteClick={handleSelectNote}
          />
          {ZONE_TEST && showZoneNotes && (
            <ZoneNotesPanel
              notes={zoneNotes}
              snapshot={{
                searchId, searchName, dayId: DAY_ID, zones, boundaries,
                zoneCountRequested: zoneCount, zoneMethod, mainRoads, zoneShape,
                generatorInfo: generatorInfoFromNotice(generateNotice),
              }}
              drawType={noteDrawType}
              onDrawTypeChange={handleNoteDrawType}
              pendingGeometry={pendingNoteGeometry}
              onPendingDone={() => setPendingNoteGeometry(null)}
              selectedNoteId={selectedNoteId}
              onSelectNote={handleSelectNote}
              showResolved={showResolvedNotes}
              onShowResolvedChange={setShowResolvedNotes}
              onClose={handleToggleZoneNotes}
            />
          )}
          {compact && (
            <ModeBar
              mode={mode}
              canFinish={drawCanFinish}
              hasSelectedBoundary={!!selectedBoundaryId}
              onFinish={() => mapRef.current?.finishDrawing()}
              onCancel={() => {
                if (mode === 'draw') { mapRef.current?.cancelDrawing(); setDrawMode('idle'); }
                else handleTogglePinDrop();
              }}
              onDone={() => (mode === 'reshape' ? handleToggleZoneEdit() : setBoundariesUnlocked(false))}
              onDeleteBoundary={() => mapRef.current?.deleteSelectedBoundary()}
            />
          )}
          {compact && <CompactBanner items={bannerItems} top={mode ? 72 : 8} />}
          {pendingPinLocation && (
            <PinForm
              compact={compact}
              location={pendingPinLocation}
              onSave={handleSavePin}
              onCancel={() => setPendingPinLocation(null)}
            />
          )}
          {showFeedback && (
            <div style={{
              position: 'absolute', top: 12, right: 12, zIndex: 10, ...(compact ? { left: 12 } : { width: 320 }),
              maxHeight: 'calc(100% - 24px)', overflowY: 'auto',
              background: '#fff', borderRadius: 10, boxShadow: '0 4px 16px rgba(0,0,0,0.25)',
            }}>
              {/* Sticky, not just top-of-flow: the form scrolls (recording
                  preview + severity + fields can exceed the panel height),
                  and a close button that scrolls away with it is no close
                  button at all — that was the actual bug report. */}
              <div style={{
                position: 'sticky', top: 0, zIndex: 1, background: '#fff',
                display: 'flex', alignItems: 'center', padding: '10px 12px',
                borderBottom: '1px solid #e5e7eb', borderRadius: '10px 10px 0 0',
              }}>
                <strong style={{ flex: 1, fontSize: 14 }}>🐛 Report Issue</strong>
                <button onClick={() => setShowFeedback(false)} style={{ background: 'transparent', color: '#111827', padding: '2px 6px', fontSize: 16 }}>✕</button>
              </div>
              <div style={{ padding: 12 }}>
                <FeedbackForm
                  searchContext={{ searchId, searchName }}
                  onSubmitted={() => setShowFeedback(false)}
                />
              </div>
            </div>
          )}
          {compact && (
            <BottomSheet state={sheetState} onStateChange={setSheetState} peek={peekContent} onHeightChange={setSheetHeight}>
              {zonePanel}
            </BottomSheet>
          )}
        </div>
        {!compact && zonePanel}
      </div>
    </div>
  );
}
