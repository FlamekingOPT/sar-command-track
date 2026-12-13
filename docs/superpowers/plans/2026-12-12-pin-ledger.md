# Pin Ledger Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a Pins tab to command-center's right panel listing every searcher find and command pin; clicking a row flies the map there, clicking a pin on the map selects its row, and any row can be deleted.

**Architecture:** A pure `buildPinLedger` helper turns the two Firestore streams (`pins`, `markers`) into sorted ledger entries keyed `pin:<id>` / `marker:<id>`. `SearchDetail` owns selection (`selectedPinKey`) and the panel's active tab, mirroring how it already owns `selectedZoneId`. `CommandMap` gains a `flyToPoint` imperative method and a selected-pin highlight layer; `ZonePanel` gains Zones | Pins tabs and renders a new `PinLedger` component.

**Tech Stack:** React 19, Vite, mapbox-gl 3, Firebase 10 (Firestore), vitest 1 (node env, pure-logic tests only — no React test library in repo).

**Spec:** `docs/superpowers/specs/2026-12-12-pin-ledger-design.md`

## Global Constraints

- No Firestore schema or `firestore.rules` change.
- Searcher finds = `searches/{id}/days/{day}/markers` (red `#ef4444`); command pins = `.../pins` (purple `#7c3aed`) — match existing map colors.
- Sections ordered newest first by `createdAt`; a pending server timestamp (`createdAt` null) sorts as newest.
- Fallback copy: note → `No note`; unknown volunteer → `Unknown searcher`; empty sections → `No searcher finds yet` / `No command pins — use Drop Pin`.
- ✕ delete on every row, hidden when `readOnly`, behind `window.confirm` naming the pin.
- Map click on a pin selects it; it never deletes. Existing pin-drop mode still wins over pin clicks.
- Styling inline, matching `ZonePanel` (no CSS framework in repo).

## Review Focus

1. **Pending timestamp** — a just-dropped pin has `createdAt: null` until the server echoes; it must sort to the top and render with an empty time, not crash on `.toMillis()`. (Task 1 test.)
2. **Selected pin deleted** — deleting (from ledger, or by another command user) the selected pin must clear `selectedPinKey` so the map highlight and row highlight don't point at a ghost. (Task 4 step.)
3. **Volunteer not in `volunteers` map** — searcher id with no volunteer doc must show `Unknown searcher`, never the raw UUID. (Task 1 test.)
4. **Completed search (`readOnly`)** — ledger still lists and selects, but no ✕ anywhere. (Task 3 manual check, Task 5 verification.)
5. **Pin-drop mode active** — clicking on an existing pin while dropping must drop a new pin, not select the old one (current behavior). (Task 2 guard, Task 5 verification.)

---

### Task 1: Ledger data helper

**Files:**
- Create: `command-center/src/pins/pinLedger.js`
- Test: `command-center/test/pins/pinLedger.test.js`

**Interfaces:**
- Produces:
  - `pinKey(kind: 'pin'|'marker', id: string) => string` → `"pin:abc"`
  - `buildPinLedger({ pins, markers, volunteers }) => { finds: Entry[], commandPins: Entry[] }`
  - `Entry = { key, kind, id, lat, lng, note: string, by: string|null, timeMs: number|null }` — `note` already falls back to `'No note'`; `by` is volunteer name / `'Unknown searcher'` for markers, `null` for pins.
  - `formatPinTime(ms: number|null) => string` → `'HH:MM'` 24h local, `''` for null.

- [ ] **Step 1: Write failing tests** (style: `test/home/sortSearches.test.js`, fake Timestamp `{ toMillis: () => ms }`)

```js
it('keys entries by kind and id', () => {
  const { finds, commandPins } = buildPinLedger({
    pins: [{ id: 'p1', lat: 1, lng: 2, note: 'Staging', createdAt: ts(5) }],
    markers: [{ id: 'm1', volunteerId: 'v1', lat: 3, lng: 4, note: 'Shoe', createdAt: ts(6) }],
    volunteers: { v1: { name: 'Dovid' } },
  });
  expect(commandPins[0]).toMatchObject({ key: 'pin:p1', kind: 'pin', note: 'Staging', by: null, timeMs: 5 });
  expect(finds[0]).toMatchObject({ key: 'marker:m1', kind: 'marker', note: 'Shoe', by: 'Dovid', timeMs: 6 });
});
it('sorts newest first with pending (null createdAt) on top', () => {
  // pins createdAt ts(1), ts(9), null → ids order [null-one, 9, 1]
});
it('falls back to Unknown searcher and No note', () => {
  // marker volunteerId 'ghost' not in volunteers, note '' → by 'Unknown searcher', note 'No note'
});
it('formatPinTime pads to HH:MM and returns empty for null', () => {
  const ms = new Date(2026, 0, 1, 9, 5).getTime();
  expect(formatPinTime(ms)).toBe('09:05');
  expect(formatPinTime(null)).toBe('');
});
```

- [ ] **Step 2: Run, expect FAIL (module not found)**
Run: `npm test --prefix command-center -- pinLedger`

- [ ] **Step 3: Implement the three exports in `src/pins/pinLedger.js`**
`timeMs = createdAt?.toMillis?.() ?? null`; sort comparator treats null as `Infinity`.

- [ ] **Step 4: Run, expect PASS** — same command, plus full `npm test --prefix command-center` stays green.

- [ ] **Step 5: Commit** — `feat(command): pin ledger data helper`

---

### Task 2: Map — select, highlight, fly to pins; delete marker API

**Files:**
- Modify: `command-center/src/map/CommandMap.jsx` (props line 17; layers ~133-157; click handlers ~216-224; imperative handle ~244-251; pin/marker data effects ~359-373)
- Modify: `command-center/src/firebase/live.js`

**Interfaces:**
- Consumes: `pinKey` (Task 1).
- Produces:
  - `CommandMap` props: replace `onPinClick` with `onPinSelect(key: string)`; add `selectedPinKey: string|null`.
  - Imperative: `mapRef.current.flyToPoint({ lat, lng })` — `map.flyTo({ center, zoom: Math.max(map.getZoom(), 17), duration: 800 })`.
  - `deleteMarker(searchId, dayId, markerId): Promise<void>` in `firebase/live.js` (mirror `deletePin`; update the file's "Command Center only reads" comment).

- [ ] **Step 1: Add `key` property to features** — command-pins features get `key: pinKey('pin', p.id)`, live-markers features get `id` and `key: pinKey('marker', m.id)`.
- [ ] **Step 2: Add `pins-selected-ring` layer** — one circle layer per source or a shared approach; ring radius 14, transparent fill, stroke 3px `#2563eb`, filter `['==', ['get','key'], selectedPinKey ?? '']`, added after the dot layers. Effect updates filter on `selectedPinKey`.
- [ ] **Step 3: Click handlers** — `command-pins-dot` and `live-markers-dot` click → if `pinDropModeRef.current` return; else `onPinSelectRef.current?.(hit.properties.key)`. Pointer cursor on hover for both. Remove the delete path.
- [ ] **Step 4: Add `flyToPoint` to `useImperativeHandle`; add `deleteMarker` to `live.js`.**
- [ ] **Step 5: Verify** — `npm run build --prefix command-center` succeeds; `npm run lint --prefix command-center` no new errors.
- [ ] **Step 6: Commit** — `feat(command): select and highlight pins on map`

---

### Task 3: PinLedger component + panel tabs

**Files:**
- Create: `command-center/src/ui/PinLedger.jsx`
- Modify: `command-center/src/ui/ZonePanel.jsx`

**Interfaces:**
- Consumes: `Entry`, `formatPinTime` (Task 1).
- Produces:
  - `<PinLedger ledger={{finds, commandPins}} selectedPinKey onSelect={(entry) => void} onDelete={(entry) => void} readOnly />`
  - `ZonePanel` new props: `tab: 'zones'|'pins'`, `onTabChange(tab)`, `ledger`, `selectedPinKey`, `onPinSelect(entry)`, `onPinDelete(entry)`.

- [ ] **Step 1: `PinLedger`** — two sections (`Searcher finds`, `Command pins`), row = colored dot, note, sub-line (`by · time` for finds, `time` for pins), ✕ button unless `readOnly` (`onClick` stops propagation, calls `onDelete`). Selected row: light blue background. Selected row calls `scrollIntoView({ block: 'nearest' })` when `selectedPinKey` changes (ref per row or `data-key` lookup). Empty-section copy per Global Constraints.
- [ ] **Step 2: Tabs in `ZonePanel`** — inside the sticky header, above the existing title block: two buttons `Zones (N)` / `Pins (M)` (M = finds + commandPins). `tab === 'zones'` renders today's content unchanged (including compose/broadcast); `tab === 'pins'` renders `PinLedger`.
- [ ] **Step 3: Verify** — `npm run build --prefix command-center` succeeds.
- [ ] **Step 4: Commit** — `feat(command): pins tab in side panel`

---

### Task 4: Wire it up in SearchDetail

**Files:**
- Modify: `command-center/src/search/SearchDetail.jsx`

**Interfaces:**
- Consumes: Tasks 1-3.

- [ ] **Step 1: State** — `selectedPinKey` (null), `panelTab` ('zones'). `ledger = buildPinLedger({ pins, markers: liveMarkers, volunteers })`.
- [ ] **Step 2: Handlers**
  - `handlePinSelectFromLedger(entry)` → set key, `mapRef.current?.flyToPoint(entry)`.
  - `handlePinSelectFromMap(key)` → set key, `setPanelTab('pins')`.
  - `handlePinDelete(entry)` → return if `readOnly`; confirm `Delete this ${entry.kind === 'marker' ? 'searcher find' : 'pin'}? (${entry.note})`; call `deletePin` or `deleteMarker`; clear selection if it was selected; `console.error` on failure (existing pattern).
  - Remove `handlePinClick`.
- [ ] **Step 3: Ghost-selection guard** — effect: if `selectedPinKey` not among ledger keys, set null.
- [ ] **Step 4: Pass props** to `CommandMap` (`selectedPinKey`, `onPinSelect`) and `ZonePanel` (tab, ledger, handlers).
- [ ] **Step 5: Verify** — `npm test --prefix command-center` and `npm run build --prefix command-center` pass.
- [ ] **Step 6: Commit** — `feat(command): wire pin ledger into search screen`

---

### Task 5: Browser verification

**Files:**
- Modify: `.claude/launch.json` — give `command-center` config `runtimeExecutable: "npm"`, `runtimeArgs: ["run","dev","--prefix","command-center"]` so `preview_start` can launch it.

- [ ] **Step 1:** `preview_start command-center`, sign in, open a search with zones (or create a test search: draw boundary, drop 2 pins).
- [ ] **Step 2:** Pins tab shows counts and sections; empty-state copy where empty.
- [ ] **Step 3:** Click row → map flies, ring shows on pin, row highlighted. Click pin on map → tab switches to Pins, row highlighted.
- [ ] **Step 4:** Drop Pin mode on, click on existing pin → new pin form appears (not selection).
- [ ] **Step 5:** ✕ on selected command pin → confirm → row and ring gone. (Searcher find delete: verify if test search has a marker; otherwise note unverified.)
- [ ] **Step 6:** Open a completed search → no ✕, selection still works. No console errors.
- [ ] **Step 7:** Screenshot for Jack; commit launch.json change — `chore: launch config for command-center dev server`.
