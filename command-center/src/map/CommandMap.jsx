import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import mapboxgl from 'mapbox-gl';
import MapboxDraw from '@mapbox/mapbox-gl-draw';
import MapboxGeocoder from '@mapbox/mapbox-gl-geocoder';
import * as turf from '@turf/turf';
import { pinKey } from '../pins/pinLedger';
import { canFinishPolygon, fitPadding } from './drawHelpers';
import 'mapbox-gl/dist/mapbox-gl.css';
import '@mapbox/mapbox-gl-draw/dist/mapbox-gl-draw.css';
import '@mapbox/mapbox-gl-geocoder/dist/mapbox-gl-geocoder.css';

mapboxgl.accessToken = import.meta.env.VITE_MAPBOX_TOKEN;

const STATUS_COLORS = {
  unassigned: '#9ca3af', assigned: '#3b82f6',
  in_progress: '#f59e0b', searched: '#22c55e', needs_re_search: '#ef4444',
};

export const CommandMap = forwardRef(function CommandMap({ commandBase = null, drawMode, onFeatureDrawn, boundaries = [], editable = false, unlockedBoundaryIds = null, onBoundaryEdited, onBoundaryDeleted, zones = [], tracks = [], liveMarkers = [], volunteers = {}, selectedZoneId = null, onZoneClick, zoneEditId = null, onZoneReshaped, onZoneDeleted, pins = [], pinDropMode = false, onPinDrop, onPinSelect, selectedPinKey = null, compact = false, onDrawCanFinishChange, onBoundarySelect, onDrawExit, noteDrawType = null, onNoteDrawn, onNoteDrawCancelled, zoneNotes = null, onNoteClick }, ref) {
  const containerRef = useRef(null);
  const mapRef = useRef(null);
  const drawRef = useRef(null);
  const drawModeRef = useRef(drawMode);
  const onFeatureDrawnRef = useRef(onFeatureDrawn);
  const pinDropModeRef = useRef(pinDropMode);
  const onPinDropRef = useRef(onPinDrop);
  const onPinSelectRef = useRef(onPinSelect);
  const onDrawCanFinishChangeRef = useRef(onDrawCanFinishChange);
  const onBoundarySelectRef = useRef(onBoundarySelect);
  useEffect(() => { onDrawCanFinishChangeRef.current = onDrawCanFinishChange; }, [onDrawCanFinishChange]);
  useEffect(() => { onBoundarySelectRef.current = onBoundarySelect; }, [onBoundarySelect]);
  const onDrawExitRef = useRef(onDrawExit);
  useEffect(() => { onDrawExitRef.current = onDrawExit; }, [onDrawExit]);
  useEffect(() => { pinDropModeRef.current = pinDropMode; }, [pinDropMode]);
  useEffect(() => { onPinDropRef.current = onPinDrop; }, [onPinDrop]);
  useEffect(() => { onPinSelectRef.current = onPinSelect; }, [onPinSelect]);
  // State (not a ref/isStyleLoaded check) so the data effects below re-run once
  // the map + sources are ready. Firestore data usually arrives before the map
  // finishes loading; without this the effects return early and never retry,
  // leaving every overlay (boundary, zones, tracks) empty.
  const [mapLoaded, setMapLoaded] = useState(false);

  const onBoundaryEditedRef = useRef(onBoundaryEdited);
  const onBoundaryDeletedRef = useRef(onBoundaryDeleted);
  const onZoneClickRef = useRef(onZoneClick);
  const onZoneReshapedRef = useRef(onZoneReshaped);
  const onZoneDeletedRef = useRef(onZoneDeleted);
  // draw.update fires from the same Draw instance for both a boundary and a
  // zone being reshaped, and the handler is bound once on mount — it needs the
  // CURRENT edit target to tell the two apart.
  const zoneEditIdRef = useRef(zoneEditId);
  // Read through a ref, not the prop, so the Draw-sync effect below does NOT
  // re-run on every zones snapshot: each reshape write echoes back from
  // Firestore, and re-seeding Draw mid-edit would drop the vertex selection.
  const zonesRef = useRef(zones);

  useEffect(() => { drawModeRef.current = drawMode; }, [drawMode]);
  useEffect(() => { onFeatureDrawnRef.current = onFeatureDrawn; }, [onFeatureDrawn]);
  useEffect(() => { onBoundaryEditedRef.current = onBoundaryEdited; }, [onBoundaryEdited]);
  useEffect(() => { onBoundaryDeletedRef.current = onBoundaryDeleted; }, [onBoundaryDeleted]);
  useEffect(() => { onZoneClickRef.current = onZoneClick; }, [onZoneClick]);
  useEffect(() => { onZoneReshapedRef.current = onZoneReshaped; }, [onZoneReshaped]);
  useEffect(() => { onZoneDeletedRef.current = onZoneDeleted; }, [onZoneDeleted]);
  useEffect(() => { zoneEditIdRef.current = zoneEditId; }, [zoneEditId]);
  useEffect(() => { zonesRef.current = zones; }, [zones]);

  // Zone notes (test version only — the parent never sets these props on the
  // live build). noteDrawType is 'polygon' | 'line' | 'point' while a note is
  // being drawn with the same Draw instance boundaries use; the ref lets the
  // once-bound draw.create handler tell a note from a new boundary.
  const noteDrawTypeRef = useRef(noteDrawType);
  const onNoteDrawnRef = useRef(onNoteDrawn);
  const onNoteDrawCancelledRef = useRef(onNoteDrawCancelled);
  const onNoteClickRef = useRef(onNoteClick);
  useEffect(() => { noteDrawTypeRef.current = noteDrawType; }, [noteDrawType]);
  useEffect(() => { onNoteDrawnRef.current = onNoteDrawn; }, [onNoteDrawn]);
  useEffect(() => { onNoteDrawCancelledRef.current = onNoteDrawCancelled; }, [onNoteDrawCancelled]);
  useEffect(() => { onNoteClickRef.current = onNoteClick; }, [onNoteClick]);

  useEffect(() => {
    const map = new mapboxgl.Map({
      container: containerRef.current,
      style: 'mapbox://styles/mapbox/streets-v12',
      center: [-118.25, 34.05],
      zoom: 11,
    });
    const draw = new MapboxDraw({ displayControlsDefault: false, controls: { polygon: true, trash: true } });
    map.addControl(draw);
    map.addControl(new mapboxgl.NavigationControl(), 'top-right');
    map.addControl(new MapboxGeocoder({
      accessToken: mapboxgl.accessToken,
      mapboxgl,
      marker: true,
      placeholder: 'Search address...',
    }), 'top-left');

    // Generic medical/EMS marker (white cross on red, not the literal
    // protected Red Cross emblem which is reversed — red cross on white).
    // Mapbox GL's symbol text-field only renders glyphs from its own hosted
    // glyph ranges, which don't cover color emoji, so a plain '🚑' text-field
    // silently renders nothing — an actual icon image is the only reliable way.
    const EMS_ICON_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48">'
      + '<circle cx="24" cy="24" r="22" fill="#dc2626" stroke="#ffffff" stroke-width="3"/>'
      + '<rect x="20" y="10" width="8" height="28" rx="2" fill="#ffffff"/>'
      + '<rect x="10" y="20" width="28" height="8" rx="2" fill="#ffffff"/>'
      + '</svg>';
    const emsIcon = new Image(48, 48);
    emsIcon.onload = () => { if (!map.hasImage('ems-icon')) map.addImage('ems-icon', emsIcon); };
    emsIcon.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(EMS_ICON_SVG)}`;

    map.on('load', () => {
      map.addSource('boundary', { type: 'geojson', data: turf.featureCollection([]) });
      map.addLayer({ id: 'boundary-fill', type: 'fill', source: 'boundary',
        paint: { 'fill-color': '#f59e0b', 'fill-opacity': 0.08 } });
      map.addLayer({ id: 'boundary-line', type: 'line', source: 'boundary',
        paint: { 'line-color': '#f59e0b', 'line-width': 3, 'line-dasharray': [4, 2] } });

      map.addSource('zones', { type: 'geojson', data: turf.featureCollection([]) });
      map.addLayer({ id: 'zones-fill', type: 'fill', source: 'zones',
        paint: { 'fill-color': ['get', 'color'], 'fill-opacity': 0.25 } });
      map.addLayer({ id: 'zones-line', type: 'line', source: 'zones',
        paint: { 'line-color': '#374151', 'line-width': 1.5 } });
      map.addLayer({ id: 'zones-labels', type: 'symbol', source: 'zones',
        layout: {
          'text-field': ['get', 'number'],
          'text-size': 16,
          'text-font': ['DIN Offc Pro Medium', 'Arial Unicode MS Regular'],
          'text-anchor': 'center',
          'text-allow-overlap': false,
        },
        paint: { 'text-color': '#374151', 'text-halo-color': '#ffffff', 'text-halo-width': 1.5 } });
      map.addLayer({ id: 'zones-selected-line', type: 'line', source: 'zones',
        filter: ['==', ['get', 'id'], ''],
        paint: { 'line-color': '#2563eb', 'line-width': 4 } });

      map.addSource('tracks', { type: 'geojson', data: turf.featureCollection([]) });
      map.addLayer({ id: 'tracks-line', type: 'line', source: 'tracks',
        paint: { 'line-color': '#16a34a', 'line-width': 3, 'line-opacity': 0.9 } });

      map.addSource('searcher-positions', { type: 'geojson', data: turf.featureCollection([]) });
      map.addLayer({ id: 'searcher-positions-dot', type: 'circle', source: 'searcher-positions',
        paint: { 'circle-radius': 7, 'circle-color': '#16a34a', 'circle-stroke-width': 3, 'circle-stroke-color': '#fff' } });
      // Command needs to know WHO is where without cross-referencing the panel:
      // the dot alone can't answer "who is in zone 14?" during a live search.
      map.addLayer({ id: 'searcher-positions-labels', type: 'symbol', source: 'searcher-positions',
        layout: {
          'text-field': ['get', 'label'],
          'text-size': 12,
          'text-font': ['DIN Offc Pro Medium', 'Arial Unicode MS Regular'],
          'text-anchor': 'top',
          'text-offset': [0, 0.7],
          'text-allow-overlap': false,
        },
        paint: { 'text-color': '#14532d', 'text-halo-color': '#ffffff', 'text-halo-width': 2 } });

      map.addSource('live-markers', { type: 'geojson', data: turf.featureCollection([]) });
      map.addLayer({ id: 'live-markers-dot', type: 'circle', source: 'live-markers',
        paint: { 'circle-radius': 8, 'circle-color': '#ef4444', 'circle-stroke-width': 2, 'circle-stroke-color': '#fff' } });
      map.addLayer({ id: 'live-markers-labels', type: 'symbol', source: 'live-markers',
        layout: {
          'text-field': ['get', 'note'],
          'text-size': 11,
          'text-font': ['DIN Offc Pro Medium', 'Arial Unicode MS Regular'],
          'text-anchor': 'top',
          'text-offset': [0, 0.8],
        },
        paint: { 'text-color': '#991b1b', 'text-halo-color': '#ffffff', 'text-halo-width': 1.5 } });

      map.addSource('command-pins', { type: 'geojson', data: turf.featureCollection([]) });
      map.addLayer({ id: 'command-pins-dot', type: 'circle', source: 'command-pins',
        paint: { 'circle-radius': 8, 'circle-color': '#7c3aed', 'circle-stroke-width': 2, 'circle-stroke-color': '#fff' } });
      map.addLayer({ id: 'command-pins-labels', type: 'symbol', source: 'command-pins',
        layout: {
          'text-field': ['get', 'note'],
          'text-size': 11,
          'text-font': ['DIN Offc Pro Medium', 'Arial Unicode MS Regular'],
          'text-anchor': 'top',
          'text-offset': [0, 0.8],
        },
        paint: { 'text-color': '#5b21b6', 'text-halo-color': '#ffffff', 'text-halo-width': 1.5 } });

      // Ring around whichever pin is selected in the Pins tab — one ring layer
      // per source (command pins and searcher finds live in separate sources),
      // both filtered on the namespaced `key` so only one can ever match.
      for (const source of ['command-pins', 'live-markers']) {
        map.addLayer({ id: `${source}-selected-ring`, type: 'circle', source,
          filter: ['==', ['get', 'key'], ''],
          paint: { 'circle-radius': 14, 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-width': 3, 'circle-stroke-color': '#2563eb' } });
      }

      // The search's command base — one point, always visible over everything
      // else on the map (it's the one landmark that never gets buried under
      // zones/tracks).
      map.addSource('command-base', { type: 'geojson', data: turf.featureCollection([]) });
      map.addLayer({ id: 'command-base-icon', type: 'symbol', source: 'command-base',
        layout: {
          'icon-image': 'ems-icon',
          'icon-size': 0.85,
          'icon-allow-overlap': true,
          'icon-anchor': 'center',
        } });
      map.addLayer({ id: 'command-base-label', type: 'symbol', source: 'command-base',
        layout: {
          'text-field': ['get', 'address'],
          'text-size': 12,
          'text-font': ['DIN Offc Pro Medium', 'Arial Unicode MS Regular'],
          'text-anchor': 'top',
          'text-offset': [0, 1.1],
          'text-allow-overlap': true,
        },
        paint: { 'text-color': '#991b1b', 'text-halo-color': '#ffffff', 'text-halo-width': 1.5 } });

      // Zone notes overlay (test version only; stays empty on the live build).
      // Own sources, separate from zones and from Draw: the drawn shapes, plus
      // one numbered marker per note.
      map.addSource('zone-notes', { type: 'geojson', data: turf.featureCollection([]) });
      map.addLayer({ id: 'zone-notes-fill', type: 'fill', source: 'zone-notes',
        filter: ['==', ['geometry-type'], 'Polygon'],
        paint: { 'fill-color': '#f97316', 'fill-opacity': 0.12 } });
      map.addLayer({ id: 'zone-notes-line', type: 'line', source: 'zone-notes',
        filter: ['!=', ['geometry-type'], 'Point'],
        paint: {
          'line-color': '#ea580c',
          'line-width': ['case', ['get', 'selected'], 5, 3],
          'line-opacity': ['case', ['get', 'resolved'], 0.45, 1],
          'line-dasharray': [2, 2],
        } });
      map.addLayer({ id: 'zone-notes-point', type: 'circle', source: 'zone-notes',
        filter: ['==', ['geometry-type'], 'Point'],
        paint: {
          'circle-radius': 17, 'circle-color': '#f97316', 'circle-opacity': 0.2,
          'circle-stroke-width': 2, 'circle-stroke-color': '#ea580c',
        } });
      map.addSource('zone-note-markers', { type: 'geojson', data: turf.featureCollection([]) });
      map.addLayer({ id: 'zone-notes-marker', type: 'circle', source: 'zone-note-markers',
        paint: {
          'circle-radius': ['case', ['get', 'selected'], 14, 11],
          'circle-color': ['case', ['get', 'resolved'], '#9ca3af', '#ea580c'],
          'circle-stroke-width': 2, 'circle-stroke-color': '#ffffff',
        } });
      map.addLayer({ id: 'zone-notes-number', type: 'symbol', source: 'zone-note-markers',
        layout: {
          'text-field': ['get', 'number'],
          'text-size': 12,
          'text-font': ['DIN Offc Pro Medium', 'Arial Unicode MS Regular'],
          'text-allow-overlap': true,
          'text-ignore-placement': true,
        },
        paint: { 'text-color': '#ffffff' } });

      setMapLoaded(true); // sources + layers now exist — let the data effects push
    });

    // No deleteAll after create: the boundaries/editable sync effect below
    // reconciles Draw against the boundaries prop (stable feature ids make
    // the echo-back idempotent); deleting here would wipe other boundaries.
    // True for the rest of the click that finished a note drawing, so that
    // same click does not also select the zone (or note) underneath it.
    let noteJustDrawn = false;
    map.on('draw.create', e => {
      const feature = e.features[0];
      if (noteDrawTypeRef.current) {
        // A zone note, not a boundary. Cleared first so the mode change Draw
        // fires right after this is not read as a cancelled drawing, and the
        // feature is taken straight back out of Draw — it must never linger
        // there looking like an editable boundary.
        noteDrawTypeRef.current = null;
        noteJustDrawn = true;
        setTimeout(() => { noteJustDrawn = false; }, 0);
        try { draw.delete(String(feature.id)); } catch { /* already gone */ }
        onNoteDrawnRef.current?.(feature.geometry);
        return;
      }
      onFeatureDrawnRef.current?.(feature);
    });
    // A note drawing that ends without a feature (Escape, trash, or too few
    // points) leaves Draw back in simple_select: tell the parent so its
    // "drawing…" state does not stick. Escape/trash announce the mode change;
    // a too-short shape is dropped silently, hence the check after each click.
    const noteDrawDropped = () => {
      if (!noteDrawTypeRef.current || draw.getMode() !== 'simple_select') return;
      noteDrawTypeRef.current = null;
      onNoteDrawCancelledRef.current?.();
    };
    map.on('draw.modechange', noteDrawDropped);
    map.on('click', () => { if (noteDrawTypeRef.current) setTimeout(noteDrawDropped, 0); });
    map.on('draw.update', e => {
      for (const f of e.features) {
        const id = String(f.id);
        // While a zone is being reshaped it is the only feature inside Draw,
        // so anything else coming back is a boundary edit.
        if (id === zoneEditIdRef.current) onZoneReshapedRef.current?.({ id, geometry: f.geometry });
        else onBoundaryEditedRef.current?.({ id, geometry: f.geometry });
      }
    });
    // Touch drawing (compact mode bar): report whether the in-progress
    // polygon has enough points for Finish. The shape being drawn is the
    // newest feature in Draw while in draw_polygon.
    let lastCanFinish = null;
    const reportCanFinish = () => {
      let can = false;
      if (draw.getMode() === 'draw_polygon') {
        const all = draw.getAll().features;
        can = canFinishPolygon(all[all.length - 1]?.geometry?.coordinates?.[0]);
      }
      if (can !== lastCanFinish) { lastCanFinish = can; onDrawCanFinishChangeRef.current?.(can); }
    };
    map.on('draw.render', reportCanFinish);
    map.on('draw.modechange', reportCanFinish);
    // Draw can leave draw_polygon on its own (tapping a placed vertex, Esc,
    // Enter). With fewer than 3 points it discards the shape without a
    // draw.create, so drawMode would stay 'boundary' with Draw no longer
    // drawing — taps do nothing and only Cancel gets out. Tell the parent.
    // (Our own changeMode calls are silent and don't land here.)
    map.on('draw.modechange', e => {
      if (e.mode !== 'draw_polygon' && drawModeRef.current !== 'idle' && !zoneEditIdRef.current) {
        onDrawExitRef.current?.();
      }
    });
    map.on('draw.selectionchange', e => {
      if (zoneEditIdRef.current) return; // the zone under reshape isn't a boundary
      onBoundarySelectRef.current?.(e.features?.[0] ? String(e.features[0].id) : null);
    });

    map.on('draw.delete', e => {
      for (const f of e.features) {
        const id = String(f.id);
        // Trash while reshaping targets the zone being reshaped, not a
        // boundary — route it to the zone-delete callback instead. (Normally
        // intercepted below before Draw gets here; this stays as a fallback
        // for the Backspace/Delete keybinding, which isn't intercepted.)
        if (id === zoneEditIdRef.current) onZoneDeletedRef.current?.(id);
        else onBoundaryDeletedRef.current?.(id);
      }
    });

    // Draw's trash button deletes whichever sub-feature is selected, not
    // necessarily the whole zone: after dragging a vertex to reshape, that
    // vertex stays selected, so trash removes just the point (a draw.update,
    // not a draw.delete) instead of the zone — the zone looked like it
    // couldn't be deleted at all. Intercepting the click at the capture phase
    // on an ancestor runs before Draw's own listener on the button, so we can
    // always route a trash click straight to the zone-delete callback while
    // reshaping, regardless of what Draw has sub-selected.
    const handleTrashCapture = e => {
      if (!zoneEditIdRef.current) return;
      if (!e.target.closest?.('.mapbox-gl-draw_trash')) return;
      e.preventDefault();
      e.stopPropagation();
      onZoneDeletedRef.current?.(zoneEditIdRef.current);
    };
    map.getContainer().addEventListener('click', handleTrashCapture, true);

    map.on('click', 'zones-fill', e => {
      if (pinDropModeRef.current) return; // dropping a pin takes priority over zone selection
      if (noteDrawTypeRef.current || noteJustDrawn) return; // clicks are drawing a zone note
      // A pin sits on top of a zone; the click belongs to the pin (its own
      // handler selects it), not to the zone underneath as well.
      if (map.queryRenderedFeatures(e.point, { layers: ['command-pins-dot', 'live-markers-dot'] }).length) return;
      const hit = e.features?.[0];
      if (hit) onZoneClickRef.current?.(hit.properties.id);
    });
    map.on('mouseenter', 'zones-fill', () => { map.getCanvas().style.cursor = 'pointer'; });
    map.on('mouseleave', 'zones-fill', () => { map.getCanvas().style.cursor = ''; });

    // Clicking a pin (command's or a searcher's find) SELECTS it — the Pins
    // tab opens on its row. It used to pop a delete confirm, which turned any
    // click meant to inspect a pin into a misfire risk; delete now lives only
    // on the ledger row's ✕ (spec 2026-12-12-pin-ledger).
    for (const layer of ['command-pins-dot', 'live-markers-dot']) {
      map.on('click', layer, e => {
        if (pinDropModeRef.current) return; // let the generic handler below drop a new pin instead
        const hit = e.features?.[0];
        if (hit) onPinSelectRef.current?.(hit.properties.key);
      });
      map.on('mouseenter', layer, () => {
        if (!pinDropModeRef.current) map.getCanvas().style.cursor = 'pointer';
      });
      map.on('mouseleave', layer, () => { map.getCanvas().style.cursor = pinDropModeRef.current ? 'crosshair' : ''; });
    }

    // Zone notes open from their outline or numbered marker, not their fill —
    // an area note can cover many zones and must not swallow clicks on them.
    for (const layer of ['zone-notes-line', 'zone-notes-point', 'zone-notes-marker']) {
      map.on('click', layer, e => {
        if (pinDropModeRef.current || noteDrawTypeRef.current || noteJustDrawn) return;
        if (drawModeRef.current !== 'idle' || zoneEditIdRef.current) return;
        const hit = e.features?.[0];
        if (hit) onNoteClickRef.current?.(hit.properties.id);
      });
    }
    map.on('mouseenter', 'zone-notes-marker', () => {
      if (!pinDropModeRef.current && !noteDrawTypeRef.current) map.getCanvas().style.cursor = 'pointer';
    });
    map.on('mouseleave', 'zone-notes-marker', () => { map.getCanvas().style.cursor = pinDropModeRef.current ? 'crosshair' : ''; });

    // Plain map click (not tied to a layer) so dropping a pin works anywhere,
    // including empty water/unmapped areas that have no zones-fill feature.
    // Boundary drawing and zone reshaping both put Mapbox Draw in an active
    // editing mode — a pin-drop click landing on top of that would silently
    // fight Draw for the same click (losing a boundary vertex, or dropping a
    // pin mid-drag) instead of doing either cleanly, so pin-drop mode defers
    // to whichever of those is active.
    map.on('click', e => {
      if (!pinDropModeRef.current) return;
      if (drawModeRef.current !== 'idle' || zoneEditIdRef.current || noteDrawTypeRef.current) return;
      onPinDropRef.current?.({ lat: e.lngLat.lat, lng: e.lngLat.lng });
    });

    // Mapbox only listens to window resizes. The container also changes size
    // without one — switching desktop ↔ compact layout (side panel appears or
    // goes), or dragging the panel's width — and the canvas would stay at its
    // old size, leaving blank map.
    const resizeObserver = new ResizeObserver(() => map.resize());
    resizeObserver.observe(containerRef.current);
    map.on('remove', () => resizeObserver.disconnect());

    mapRef.current = map;
    drawRef.current = draw;
    return () => {
      setMapLoaded(false);
      map.getContainer().removeEventListener('click', handleTrashCapture, true);
      map.remove();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // bottomInset: px hidden behind the compact bottom sheet, so the target
  // lands in the visible part of the map rather than under the sheet.
  useImperativeHandle(ref, () => ({
    flyToZone(zone, { bottomInset = 0 } = {}) {
      const map = mapRef.current;
      if (!map || !zone?.polygon) return;
      const [minX, minY, maxX, maxY] = turf.bbox(zone.polygon);
      const { clientWidth: width, clientHeight: height } = map.getContainer();
      // retainPadding: false — otherwise Mapbox keeps the sheet inset as the
      // camera's padding afterwards, shifting the centre and later flies.
      map.fitBounds([[minX, minY], [maxX, maxY]], {
        padding: fitPadding({ width, height, bottomInset }), maxZoom: 18, duration: 800, retainPadding: false,
      });
    },
    flyToPoint({ lat, lng }, { bottomInset = 0 } = {}) {
      const map = mapRef.current;
      if (!map || typeof lat !== 'number' || typeof lng !== 'number') return;
      map.flyTo({ center: [lng, lat], zoom: Math.max(map.getZoom(), 17), duration: 800, retainPadding: false,
        padding: { top: 0, left: 0, right: 0, bottom: Math.min(bottomInset, Math.max(0, map.getContainer().clientHeight - 60)) } });
    },
    // Compact mode bar: Finish keeps every tapped point — on touch, Draw
    // keeps a follow vertex at the last tap, which is what onStop removes.
    finishDrawing() {
      const draw = drawRef.current;
      if (draw?.getMode() === 'draw_polygon') draw.changeMode('simple_select');
    },
    cancelDrawing() {
      const draw = drawRef.current;
      if (draw?.getMode() === 'draw_polygon') draw.trash(); // deletes the in-progress shape silently
    },
    // Deletes the boundary selected in Draw through the normal draw.delete
    // path, so onBoundaryDeleted's confirm rules apply.
    deleteSelectedBoundary() {
      const draw = drawRef.current;
      if (!draw) return;
      const [id] = draw.getSelectedIds();
      if (!id) return;
      // A second tap on a selected boundary puts Draw in direct_select
      // (corner editing), where trash would remove a vertex instead.
      if (draw.getMode() === 'direct_select') draw.changeMode('simple_select', { featureIds: [id] });
      if (draw.getMode() === 'simple_select') draw.trash();
    },
  }), []);

  useEffect(() => {
    const draw = drawRef.current;
    if (!draw || zoneEditId) return; // reshaping owns Draw's mode
    if (noteDrawType) {
      draw.changeMode({ polygon: 'draw_polygon', line: 'draw_line_string', point: 'draw_point' }[noteDrawType] ?? 'simple_select');
      return;
    }
    draw.changeMode(drawMode === 'idle' ? 'simple_select' : 'draw_polygon');
  }, [drawMode, zoneEditId, noteDrawType]);

  // Boundaries live INSIDE Mapbox Draw while editable (giving click-to-select
  // and vertex editing for free); on completed searches they render read-only
  // on the plain geojson source. draw.set is idempotent — echoing the prop
  // back after a create/update round-trips through the parent without flicker
  // because feature ids are stable.
  //
  // unlockedBoundaryIds gates which editable boundaries actually go into
  // Draw: a boundary NOT in that set is locked — visible but not draggable,
  // even though editable=true. Without this, a boundary with zones already
  // generated stayed a full-canvas draggable Draw feature for the entire
  // life of an active search, so any accidental click-drag on it (reaching
  // for a zone, panning) silently relocated the whole boundary and, because
  // it already had zones, fired the "editing deletes its zones" confirm —
  // easy to click through without registering what it does (field bug
  // 2026-09-17: "moving polygon deletes the zones"). A boundary with no
  // zones yet is always unlocked regardless of this set — nothing to lose
  // while it's still being positioned during initial setup.
  useEffect(() => {
    const map = mapRef.current;
    const draw = drawRef.current;
    if (!map || !draw || !mapLoaded) return;
    // draw.set drops Draw back to simple_select, which would throw away a
    // zone note half-way through being drawn (a zones snapshot arriving is
    // enough to get here). Wait; this re-runs when the note drawing ends, and
    // the draw.set below then also clears anything the note left behind.
    if (noteDrawType) return;
    // draw.set() replaces every Draw feature — including a boundary still
    // being drawn — and drops Draw out of draw_polygon. Hold the sync until
    // drawing ends (drawMode is a dep, so it runs then). Seen when rotating /
    // unfolding mid-draw switches layout and the lock set changes.
    if (drawMode !== 'idle' && draw.getMode() === 'draw_polygon') return;
    const editingZone = zoneEditId ? zonesRef.current.find(z => z.id === zoneEditId) : null;
    if (editingZone?.polygon) {
      // Reshaping puts ONLY that zone in Draw: boundaries drop to the read-only
      // source so a stray drag can't reshape the search area by accident, and
      // draw.update stays unambiguous.
      draw.set({
        type: 'FeatureCollection',
        features: [{ type: 'Feature', id: editingZone.id, geometry: editingZone.polygon, properties: {} }],
      });
      map.getSource('boundary')?.setData(turf.featureCollection(
        boundaries.map(b => ({ type: 'Feature', geometry: b.geometry, properties: {} }))
      ));
      draw.changeMode('direct_select', { featureId: editingZone.id });
    } else if (editable) {
      const isLocked = b => unlockedBoundaryIds && !unlockedBoundaryIds.has(b.id);
      const live = boundaries.filter(b => !isLocked(b));
      const locked = boundaries.filter(isLocked);
      draw.set({
        type: 'FeatureCollection',
        features: live.map(b => ({ type: 'Feature', id: b.id, geometry: b.geometry, properties: {} })),
      });
      map.getSource('boundary')?.setData(turf.featureCollection(
        locked.map(b => ({ type: 'Feature', geometry: b.geometry, properties: {} }))
      ));
      // draw.set() clears Draw's selection without a selectionchange event
      // (e.g. after a cancelled delete confirm) — keep the parent in step.
      onBoundarySelectRef.current?.(draw.getSelectedIds()[0] ?? null);
    } else {
      draw.set({ type: 'FeatureCollection', features: [] });
      map.getSource('boundary')?.setData(turf.featureCollection(
        boundaries.map(b => ({ type: 'Feature', geometry: b.geometry, properties: {} }))
      ));
    }
  }, [boundaries, editable, mapLoaded, zoneEditId, unlockedBoundaryIds, noteDrawType, drawMode]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded) return;
    map.getSource('zones')?.setData(
      turf.featureCollection(zones.map(z => ({
        type: 'Feature', geometry: z.polygon,
        properties: { id: z.id, number: z.number, color: STATUS_COLORS[z.status] ?? '#9ca3af' },
      })))
    );
  }, [zones, mapLoaded]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded) return;
    map.setFilter('zones-selected-line', ['==', ['get', 'id'], selectedZoneId ?? '']);
  }, [selectedZoneId, mapLoaded]);

  // Draw draws its own copy of the zone under edit; without this the stale
  // pre-drag polygon stays painted underneath the vertices.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded) return;
    const hide = ['!=', ['get', 'id'], zoneEditId ?? ''];
    for (const layer of ['zones-fill', 'zones-line', 'zones-labels']) map.setFilter(layer, hide);
    map.setFilter('zones-selected-line', [
      'all', hide, ['==', ['get', 'id'], selectedZoneId ?? ''],
    ]);
  }, [zoneEditId, selectedZoneId, mapLoaded]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded) return;
    const lines = tracks
      .filter(t => t.points?.length >= 2)
      .map(t => turf.lineString(t.points.map(p => [p.lng, p.lat]), { volunteerId: t.volunteerId }));
    map.getSource('tracks')?.setData(turf.featureCollection(lines));
    const positions = tracks
      .filter(t => t.points?.length >= 1 && t.zoneStatus !== 'searched')
      .map(t => turf.point(
        [t.points[t.points.length - 1].lng, t.points[t.points.length - 1].lat],
        // An unregistered id would render as a UUID next to the dot — worse
        // than nothing, so those stay unlabelled.
        { volunteerId: t.volunteerId, label: volunteers[t.volunteerId]?.name ?? '' }
      ));
    map.getSource('searcher-positions')?.setData(turf.featureCollection(positions));
  }, [tracks, volunteers, mapLoaded]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded) return;
    map.getSource('live-markers')?.setData(
      turf.featureCollection(liveMarkers.map(m => turf.point([m.lng, m.lat], { id: m.id, key: pinKey('marker', m.id), note: m.note ?? '' })))
    );
  }, [liveMarkers, mapLoaded]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded) return;
    map.getSource('command-pins')?.setData(
      turf.featureCollection(pins.map(p => turf.point([p.lng, p.lat], { id: p.id, key: pinKey('pin', p.id), note: p.note ?? '' })))
    );
  }, [pins, mapLoaded]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded) return;
    for (const source of ['command-pins', 'live-markers']) {
      map.setFilter(`${source}-selected-ring`, ['==', ['get', 'key'], selectedPinKey ?? '']);
    }
  }, [selectedPinKey, mapLoaded]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded) return;
    const valid = typeof commandBase?.lat === 'number' && typeof commandBase?.lng === 'number';
    map.getSource('command-base')?.setData(turf.featureCollection(
      valid ? [turf.point([commandBase.lng, commandBase.lat], { address: commandBase.address ?? '' })] : []
    ));
  }, [commandBase, mapLoaded]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded) return;
    map.getSource('zone-notes')?.setData(zoneNotes?.shapes ?? turf.featureCollection([]));
    map.getSource('zone-note-markers')?.setData(zoneNotes?.labels ?? turf.featureCollection([]));
  }, [zoneNotes, mapLoaded]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    map.getCanvas().style.cursor = pinDropMode ? 'crosshair' : '';
  }, [pinDropMode]);

  // Auto-navigate to the search's command base once when it's first opened —
  // NOT on every commandBase prop change, or setting/editing the base later
  // (or any other search-doc snapshot re-delivering the same value) would
  // yank the view out from under command mid-work.
  const flownToCommandBaseRef = useRef(false);
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded || flownToCommandBaseRef.current) return;
    if (typeof commandBase?.lat !== 'number' || typeof commandBase?.lng !== 'number') return;
    flownToCommandBaseRef.current = true;
    map.flyTo({ center: [commandBase.lng, commandBase.lat], zoom: 13, duration: 1200 });
  }, [commandBase, mapLoaded]);

  // Compact: the mode bar and ☰ menu replace Draw's own polygon/trash
  // buttons (too small for touch, and trash would bypass the mode bar).
  useEffect(() => {
    const group = containerRef.current?.querySelector('.mapbox-gl-draw_polygon')?.parentElement;
    if (group) group.style.display = compact ? 'none' : '';
  }, [compact, mapLoaded]);

  return <div ref={containerRef} style={{ flex: 1, height: '100%' }} />;
});
