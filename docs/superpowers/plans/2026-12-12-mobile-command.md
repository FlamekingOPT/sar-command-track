# Mobile-Friendly Command Center Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On phones, tablets and foldables, Command Center shows a full-screen map with a ☰ popover menu holding every toolbar action, a bottom sheet for Zones/Pins, and a floating mode bar for touch drawing; desktop is unchanged.

**Architecture:** Toolbar actions are extracted into one pure builder (`buildSearchActions`) that both the desktop toolbar and the compact ☰ menu render from. A `useIsCompact()` hook picks desktop or compact chrome in `SearchDetail`. `CommandMap` gains imperative Draw controls (finish/cancel/delete-selected) and a bottom inset for fly-to; `ZonePanel` renders unchanged inside a new `BottomSheet` in compact.

**Tech Stack:** React 19, Vite, mapbox-gl 3, @mapbox/mapbox-gl-draw 1.5, vitest 1 (node env, pure-logic tests only — no React test library).

**Spec:** `docs/superpowers/specs/2026-12-12-mobile-command-design.md`

## Global Constraints

- Compact query, verbatim: `(max-width: 1023px), (pointer: coarse)`. Outside it, desktop UI and behavior must be byte-for-byte the same experience as today.
- No new runtime dependency.
- Every action in today's toolbar must be reachable in compact, with today's visibility rules.
- Sheet has two states only: **peek** (~64px) and **half** (~50% viewport). No full-screen state.
- In compact, all boundaries are locked unless **Edit boundaries** is on (desktop rule unchanged: no-zone boundaries always unlocked).
- New touch targets ≥ 40px tall.
- Copy (exact): mode bar — `Tap points on the map` / `Finish` / `Cancel`; `Tap the map to drop a pin` / `Cancel`; `Drag the corners` / `Done`; `Drag corners · tap a boundary to delete it` / `Delete boundary` / `Done`. Menu toggle label: `Edit boundaries`.

## Review Focus

1. **Rotation / fold change mid-mode** — rotating an iPad or unfolding a fold while drawing a boundary switches layouts; the in-progress Draw feature and mode must survive (CommandMap must not remount). (Task 5 verification step.)
2. **Finish with < 3 points** — Finish must be disabled until 3 points; tapping Cancel mid-draw leaves no stray feature and drawMode idle. (Task 3 test of `canFinishPolygon`, Task 7 check.)
3. **Desktop regression** — at 1280px with a mouse, toolbar labels, order and visibility identical to master. (Task 1 tests pin labels/visibility; Task 7 side-by-side check.)
4. **Read-only search in compact** — menu shows only Report issue, Sign out, bind code; no mode bar entry points; sheet still works. (Task 1 test.)
5. **Fly-to hidden behind sheet** — selecting zone/pin with sheet at half must land the target in the visible map area above the sheet. (Task 3 inset, Task 7 check.)

---

### Task 1: Single source of truth for search actions

**Files:**
- Create: `command-center/src/search/searchActions.js`
- Test: `command-center/test/search/searchActions.test.js`
- Modify: `command-center/src/search/SearchDetail.jsx:319-472` (desktop toolbar renders from the builder; no visual change)

**Interfaces:**
- Produces: `buildSearchActions(state, handlers) => Action[]`
  - `state = { readOnly, searchStatus, drawMode, hasBoundaries, hasZones, boundaryNeedsZones, selectedZoneNumber|null, zoneEditing, boundariesUnlocked, showLockToggle, pinDropMode, commandBase|null, generatingZones, generatingStatus, copiedLink, searchCode, compact }`
  - `Action = { id, label, kind: 'button'|'commandBase'|'generate'|'info', tone: 'default'|'active'|'primary'|'success'|'danger', title?, onClick? }`
  - ids (stable, used by both chromes): `drawBoundary, reshapeZone, lockBoundaries, dropPin, commandBase, generate, sendOut, copyLink, complete, bindCode, reportIssue, signOut`.
  - Labels: desktop labels exactly as today's JSX (e.g. `📍 Step 1: Draw Search Boundary`, `✏ Drawing boundary… (double-click to finish)`, `🔒 Boundaries Locked`). When `compact`, `lockBoundaries` label is `Edit boundaries` (tone `active` when on) and `drawBoundary` active label is `✏ Drawing boundary…`.
  - `bindCode`: `kind:'info'`, compact only (desktop shows its badge as today).

- [ ] **Step 1: Write failing tests**
  - `active search with zones, desktop` → ids in order `['drawBoundary','lockBoundaries','dropPin','commandBase','copyLink','complete','reportIssue','signOut']`, and `drawBoundary.label === '📍 Add Boundary'`.
  - `setup search, no boundaries` → includes `drawBoundary` labelled `📍 Step 1: Draw Search Boundary`; excludes `generate`, `sendOut`, `lockBoundaries`.
  - `setup with zones` → includes `sendOut` label `Step 3: Send Out Search`.
  - `boundaryNeedsZones` → includes `generate` (kind `generate`).
  - `selectedZoneNumber: 8` → `reshapeZone.label === '✎ Reshape zone 8'`; with `zoneEditing` → `'✓ Done reshaping'`.
  - `readOnly` → ids exactly `['reportIssue','signOut']` desktop; `['bindCode','reportIssue','signOut']` compact.
  - `compact` + `boundariesUnlocked:false` → `lockBoundaries.label === 'Edit boundaries'`, shown even when no boundary has zones (as long as `hasBoundaries`).
- [ ] **Step 2: Run, expect FAIL** — `npm test --prefix command-center -- searchActions`
- [ ] **Step 3: Implement `buildSearchActions`.** Pure; handlers passed through as `onClick`. Visibility rules transcribed from current `SearchDetail` JSX conditions.
- [ ] **Step 4: Run, expect PASS**; full suite green.
- [ ] **Step 5: Render desktop toolbar from the builder.** Map each Action to today's button styles by `tone`; `commandBase`/`generate` kinds render today's inline editor / count input+button+error/notice spans. Errors stay inline on desktop.
- [ ] **Step 6: Verify** — `npm run build --prefix command-center`; at desktop width, toolbar visually identical (screenshot compare against master in browser).
- [ ] **Step 7: Commit** — `refactor(command): build toolbar from one action list`

---

### Task 2: Compact detection + boundary lock rule

**Files:**
- Create: `command-center/src/ui/useIsCompact.js`
- Create: `command-center/src/search/boundaryLocks.js`
- Test: `command-center/test/search/boundaryLocks.test.js`
- Modify: `command-center/src/search/SearchDetail.jsx:184-193` (use helper)

**Interfaces:**
- Produces:
  - `COMPACT_QUERY = '(max-width: 1023px), (pointer: coarse)'`; `useIsCompact(): boolean` (matchMedia + `change` listener; SSR-safe default `false`).
  - `unlockedBoundaryIdsFor({ boundaries, zones, unlocked, compact }) => Set<string>` — desktop: today's rule (unlocked, or boundary has no zones); compact: all boundaries if `unlocked`, else empty set. Zone→boundary attribution keeps the `'legacy-1'` fallback.

- [ ] **Step 1: Failing tests** — desktop no-zone boundary unlocked; desktop zoned boundary locked unless `unlocked`; compact no-zone boundary locked when `!unlocked`; compact all unlocked when `unlocked`; legacy zone without `boundaryId` locks boundary `legacy-1`.
- [ ] **Step 2: Run, expect FAIL** — `npm test --prefix command-center -- boundaryLocks`
- [ ] **Step 3: Implement both modules; replace inline computation in SearchDetail.**
- [ ] **Step 4: Run, expect PASS**; full suite green.
- [ ] **Step 5: Commit** — `feat(command): compact detection and touch-safe boundary locking`

---

### Task 3: CommandMap touch-drawing controls and inset fly-to

**Files:**
- Create: `command-center/src/map/drawHelpers.js`
- Test: `command-center/test/map/drawHelpers.test.js`
- Modify: `command-center/src/map/CommandMap.jsx`

**Interfaces:**
- Produces:
  - `canFinishPolygon(ring: number[][]|undefined) => boolean` — true when the in-progress polygon has ≥ 3 distinct tapped points (Draw's in-progress ring may include a trailing mouse-follow vertex and a closing duplicate; count distinct coordinates).
  - CommandMap props: `compact: boolean` (hides Draw's polygon/trash controls via `draw` control container `display:none`), `onDrawPointCount(n)`, `onBoundarySelect(id|null)` (from `draw.selectionchange`, boundaries only, not while reshaping).
  - Imperative: `finishDrawing()`, `cancelDrawing()`, `deleteSelectedBoundary()` (fires the existing `draw.delete` path → `onBoundaryDeleted`), `flyToZone(zone, { bottomInset = 0 } = {})`, `flyToPoint({lat,lng}, { bottomInset = 0 } = {})` — inset applied as fitBounds/flyTo `padding.bottom` (zone: `{top:120,left:120,right:120,bottom:120+bottomInset}`).

- [ ] **Step 1: Failing tests for `canFinishPolygon`** — `undefined`→false; 2 points + follow vertex + close →false; 3 distinct + close →true; duplicates collapsed.
- [ ] **Step 2: Run, expect FAIL** — `npm test --prefix command-center -- drawHelpers`
- [ ] **Step 3: Implement `canFinishPolygon`; wire `draw.render`/`draw.modechange` to report point count while `draw_polygon`.**
- [ ] **Step 4: Implement imperative methods + props.** `finishDrawing` = `draw.changeMode('simple_select')`. Verify in Task 7 that the last tapped point survives on touch; if not, ruling: before changeMode, re-add the last tapped coordinate (spec).
- [ ] **Step 5: Run tests PASS; build passes.**
- [ ] **Step 6: Commit** — `feat(command): touch drawing controls and sheet-aware fly-to`

---

### Task 4: Bottom sheet

**Files:**
- Create: `command-center/src/ui/BottomSheet.jsx`, `command-center/src/ui/sheetSnap.js`
- Test: `command-center/test/ui/sheetSnap.test.js`
- Modify: `command-center/src/ui/ZonePanel.jsx` (prop `compact`: no fixed width, no resize handle, `width:100%`)

**Interfaces:**
- Produces:
  - `PEEK_HEIGHT = 64`; `halfHeight(viewportH) => Math.round(viewportH * 0.5)`; `snapSheet(dragHeightPx, viewportH) => 'peek'|'half'` (nearest of the two).
  - `<BottomSheet state="peek"|"half" onStateChange peek={ReactNode} onHeightChange={(px) => void}>{children}</BottomSheet>` — handle tap toggles; pointer-drag on handle resizes live, snaps on release; children scroll inside at half; peek shows only the `peek` node.

- [ ] **Step 1: Failing tests** — `snapSheet(70, 800)==='peek'`, `snapSheet(300, 800)==='half'`, `snapSheet(233, 800)` (just above midpoint of 64 and 400) `==='half'`, `halfHeight(812)===406`.
- [ ] **Step 2: Run, expect FAIL** — `npm test --prefix command-center -- sheetSnap`
- [ ] **Step 3: Implement `sheetSnap.js`, `BottomSheet.jsx`, ZonePanel `compact` prop.**
- [ ] **Step 4: Tests PASS; build passes.**
- [ ] **Step 5: Commit** — `feat(command): bottom sheet for compact layout`

---

### Task 5: Compact search screen

**Files:**
- Create: `command-center/src/search/CompactChrome.jsx` (top bar, ☰ menu, banner, mode bar)
- Modify: `command-center/src/search/SearchDetail.jsx`, `command-center/src/ui/PinForm.jsx`

**Interfaces:**
- Consumes: Tasks 1-4.
- Produces (SearchDetail-internal state): `sheetState`, `sheetHeight`, `selectedBoundaryId`, `drawPointCount`, `menuOpen`, `banner` (`{tone, text}|null`).

- [ ] **Step 1: Layout switch.** `const compact = useIsCompact()`. One `CommandMap` element in a stable tree position for both layouts (Review Focus 1 — do not remount on switch); desktop toolbar + side `ZonePanel` vs compact top bar + `BottomSheet(ZonePanel compact)`.
- [ ] **Step 2: Top bar + ☰ menu** from `buildSearchActions(..., compact:true)`. Closes on outside tap, Escape, or after a button action. `commandBase` kind = inline address field inside the menu; `generate` kind = count input + Generate.
- [ ] **Step 3: Banner** under top bar for generate error/notice, command base error, zone edit error (dismiss ✕). Desktop keeps inline spans.
- [ ] **Step 4: Mode bar** (exact copy from Global Constraints): drawing (`Finish` disabled until `canFinishPolygon`), pin drop, reshaping, edit boundaries (`Delete boundary` only when `selectedBoundaryId`; uses today's confirm rules via `onBoundaryDeleted`). Any mode start collapses sheet to peek.
- [ ] **Step 5: Sheet behaviors** — peek content: counts (`Zones N · Pins M · K assigned`), or selected zone summary `Zone 8 · Jack · assigned` + `Reshape` (when editable) after a map zone tap; map pin tap → `half` + Pins tab; list selections call fly-to with `bottomInset: sheetHeight`.
- [ ] **Step 6: PinForm and Report Issue panel** — compact: `left:12, right:12, width:auto`.
- [ ] **Step 7: Verify** — build + full tests pass.
- [ ] **Step 8: Commit** — `feat(command): compact search screen with menu, sheet and mode bar`

---

### Task 6: Home list on phones

**Files:**
- Modify: `command-center/src/home/SearchRow.jsx`, `command-center/src/home/HomeDashboard.jsx`

- [ ] **Step 1:** Row: `flexWrap:'wrap'`; name/date block `flex:'1 1 180px', minWidth:0`; actions group wraps to next line. Header buttons `flexWrap:'wrap'`. No layout change ≥1024px with mouse.
- [ ] **Step 2: Verify** at 375px: `document.documentElement.scrollWidth <= innerWidth`.
- [ ] **Step 3: Commit** — `fix(command): searches list fits phone screens`

---

### Task 7: Browser verification

- [ ] **Step 1:** `preview_start command-center`; Jack signs in.
- [ ] **Step 2: Phone (mobile preset)** on test search "Toolbar wrap test": one-row top bar; menu lists all actions; sheet peek/half, tabs, zone tap peek summary + Reshape, pin tap opens Pins; fly-to lands above sheet.
- [ ] **Step 3: Draw a boundary by tapping** 4 points → Finish → boundary saved with 4 corners (then delete it via Edit boundaries → tap → Delete boundary). Cancel mid-draw leaves nothing. Finish disabled at 2 points.
- [ ] **Step 4: Drop a pin** by tap, then delete it from the ledger (test data cleaned up).
- [ ] **Step 5: Edit boundaries off** — one-finger drag over boundary pans map, boundary unmoved.
- [ ] **Step 6: Rotation** — resize mobile→1280 mid-draw: drawing continues (Review Focus 1).
- [ ] **Step 7: Tablet preset** and **desktop** — desktop toolbar identical to master screenshot.
- [ ] **Step 8: Home list** at 375px: no sideways scroll. Completed search in compact: read-only menu.
- [ ] **Step 9:** Screenshots for Jack; reset viewport to desktop.
