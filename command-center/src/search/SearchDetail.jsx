import { useState, useEffect, useRef, useMemo } from 'react';
import * as turf from '@turf/turf';
import { CommandMap } from '../map/CommandMap';
import { ZonePanel } from '../ui/ZonePanel';
import { PinForm } from '../ui/PinForm';
import { allocateZoneCounts, orderZonesForNumbering } from '../zones/subdivider';
import { gridZones } from '../zones/grid';
import { validateZonePolygon, zonesToGenerate } from '../zones/reshape';
import { createZones, updateZoneStatus, updateZonePolygon, deleteZone, watchZones, deleteZonesForBoundary } from '../firebase/zones';
import { updateSearchBoundaries, updateSearchCommandBase, publishSearch, completeSearch, watchSearch } from '../firebase/searches';
import { watchTracks, watchMarkers, deleteMarker } from '../firebase/live';
import { buildPinLedger } from '../pins/pinLedger';
import { createPin, deletePin, watchPins } from '../firebase/pins';
import { createMessage, watchMessages } from '../firebase/messages';
import { geocodeAddress } from '../map/geocode';
import { FeedbackForm } from '../feedback/FeedbackForm';
import { buildSearchActions } from './searchActions';
import { DesktopToolbar } from './DesktopToolbar';

const DAY_ID = 'day-1';

export function SearchDetail({ searchId, volunteers, onBack, onLogout }) {
  const [searchName, setSearchName] = useState('');
  const [searchStatus, setSearchStatus] = useState('setup');
  const [drawMode, setDrawMode] = useState('idle');
  const [boundaries, setBoundaries] = useState([]);
  const [zoneCount, setZoneCount] = useState(25);
  const [generateNotice, setGenerateNotice] = useState('');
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
    mapRef.current?.flyToZone(zone);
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
      await updateZonePolygon(searchId, DAY_ID, id, result.geometry);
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
    mapRef.current?.flyToPoint(entry);
  }

  function handlePinSelectFromMap(key) {
    setSelectedPinKey(key);
    setPanelTab('pins');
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

  // Legacy zones predate boundaryId — the shim calls their boundary 'legacy-1',
  // so a missing boundaryId is attributed there. Keeps "does this boundary have
  // zones?" true for old searches.
  const zoneBelongsTo = (z, boundaryId) => (z.boundaryId ?? 'legacy-1') === boundaryId;

  // Boundaries with zones already generated stay locked (visible, not
  // draggable) unless explicitly unlocked — see CommandMap's comment on
  // unlockedBoundaryIds for why (field bug: an accidental whole-boundary
  // drag silently deleted all its zones). A boundary with no zones yet is
  // always safe to drag freely, so it's included here regardless.
  // Memoized: CommandMap's boundary-sync effect depends on this Set by
  // reference, and calls draw.set(...) whenever it changes — which Mapbox
  // GL Draw implicitly resets to simple_select mode. A plain `new Set(...)`
  // here was a fresh object on every render, including the render from
  // toggling draw mode, so every "Draw Boundary" click immediately undid
  // itself: the button's state flipped, but Draw silently snapped back out
  // of draw_polygon with no error, and clicking the map placed nothing.
  const unlockedBoundaryIds = useMemo(() => new Set(
    boundaries
      .filter(b => boundariesUnlocked || !zones.some(z => zoneBelongsTo(z, b.id)))
      .map(b => b.id)
  ), [boundaries, boundariesUnlocked, zones]);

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
      targets.forEach((t, i) => {
        const polys = gridZones(t.feature, alloc[i]);
        for (const p of polys) all.push({ poly: p, boundaryId: t.id });
      });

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
    compact: false,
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

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100vh' }}>
      <DesktopToolbar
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
        generateError={generateError}
        generateNotice={generateNotice}
      />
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
          />
          {pendingPinLocation && (
            <PinForm
              location={pendingPinLocation}
              onSave={handleSavePin}
              onCancel={() => setPendingPinLocation(null)}
            />
          )}
          {showFeedback && (
            <div style={{
              position: 'absolute', top: 12, right: 12, zIndex: 10, width: 320,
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
        </div>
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
        />
      </div>
    </div>
  );
}
