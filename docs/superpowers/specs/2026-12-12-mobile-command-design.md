# Mobile-Friendly Command Center — Design

**Source:** tester feature request "Mobile friendly" (feedback, 2026-09-17, search "Testing 9/17/26"):
> Need to be able to use my mobile fold or iPad to do this on the fly doesn't really allow me to make boundaries or drop lima[pins]

## Intent

Command must be able to run a search from a phone, foldable or iPad in the
field — not just a laptop at base. Today on a 375px phone the 320px zone
panel takes the whole screen (map is a ~50px strip, address search hidden),
the toolbar wraps to 5 rows, the searches list overflows sideways, and
"double-click to finish" a boundary doesn't work on touch (double-tap zooms).

## Goals

- Below **1024px** viewport width ("compact layout"): full-screen map; every toolbar action still available via a **☰ popover menu**; Zones/Pins panel becomes a **bottom sheet** over the map (Jack's calls).
- Drawing a boundary and dropping a pin work by touch, with a floating action bar while either mode is active.
- Searches list (home) usable at 375px with no sideways scroll.
- ≥1024px (laptop/desktop): **unchanged**.

## Non-goals

- Searcher PWA (separate app, already mobile).
- Offline support, native app, landscape-specific layouts.
- Reworking zone reshape (vertex drag) for touch beyond making it reachable — Mapbox Draw's direct_select already handles touch drags.
- Feedback page / New Search page polish beyond "no sideways overflow" (check during verification, fix only if broken).

## Anti-goals

- Hiding any action on small screens — everything in today's toolbar must be reachable (Jack: "so it can do all the work").
- Any change to the desktop layout or behavior.
- A sheet that blocks the map so command can't see what they're acting on.

## Approaches considered

Zones panel on small screens:
1. **Bottom sheet** — chosen. Peeks at the bottom with counts, expands to about half the screen; map stays usable above it. Familiar maps-app pattern.
2. Side drawer from the right — covers most of a phone's width while open; constant open/close.

Toolbar on small screens: Jack chose a popover menu holding all actions over a phone-only subset.

Breakpoint: one compact layout for everything under 1024px (phones, iPad, folded and unfolded foldables) rather than a separate tablet layout — simpler to build and to learn (my call, Jack accepted).

## Design

**Detection.** A `useIsCompact()` hook: `matchMedia('(max-width: 1023px), (pointer: coarse)')`, live-updating on resize/rotation/fold. The `pointer: coarse` clause (my call) puts every touch-primary device in compact — an iPad in landscape (1180px) or an unfolded fold would otherwise get the desktop layout with "double-click to finish", the exact complaint. Touchscreen laptops report `pointer: fine` and stay desktop. `SearchDetail` renders compact or desktop chrome from it. Desktop path keeps today's JSX.

**Compact top bar** (one row): `←` back, search name (ellipsized), status dot (green ACTIVE / gray READ ONLY), `☰` button. Bind code moves into the menu.

**☰ popover menu.** Anchored under ☰, closes on outside tap, Escape, or after choosing an item. Contains exactly today's toolbar actions with today's visibility rules (readOnly, setup/active, has-zones, etc.):
Add/Draw boundary · Reshape zone N (when a zone is selected) · Lock/Unlock boundaries · Drop pin · Command base (opens an inline address field inside the menu/sheet, same save flow) · Zone count + Generate zones · Send out search · Copy sign-up link · Telegram bind code (display) · Report issue · Complete search · Sign out.
Errors/notices that today render inline in the toolbar (generate error/notice, command base error, zone edit error) render as a dismissible banner under the top bar.
Implementation note (builder): extract the action list once so desktop toolbar and compact menu render from the same source of truth for labels/visibility/handlers — avoids the two drifting.

**Boundaries are locked by default in compact (my call).** On desktop a boundary with no zones yet is always draggable; on touch, a one-finger pan over it is the same gesture and would silently drag it (the 2026-09-17 field bug). In compact, every boundary is locked (read-only source, not in Draw) unless command turns on **Edit boundaries** in the menu (today's Lock/Unlock toggle, relabelled). While editing: drag corners to reshape; tap a boundary to select it and the mode bar offers **Delete boundary** (same confirm rules as today's trash) · **Done**. This is how a mis-drawn boundary is fixed or removed on touch, since Draw's trash button is hidden.

**Floating mode bar.** When any of: drawing a boundary, pin-drop mode, reshaping a zone — a bar floats at top of the map (below the top bar), sheet collapses to peek:
- Boundary: "Tap points on the map" · **Finish** (enabled at ≥3 points) · **Cancel**. Finish = `draw.changeMode('simple_select')` (Draw's `onStop` fires `draw.create` for a valid polygon); Cancel = delete the in-progress feature, back to idle. Compact only — desktop keeps "double-click to finish".
- Pin drop: "Tap the map to drop a pin" · **Cancel**.
- Reshape: "Drag the corners" · **Done**.
- Edit boundaries: "Drag corners · tap a boundary to delete it" · **Delete boundary** (when one is selected) · **Done**.
Risk for builder to verify on touch: Draw's `onStop` removes "the last added coordinate" (the mouse-follow vertex on desktop). If touch emulation shows Finish dropping the last tapped point, Finish first re-adds that point (duplicate the last coordinate) before `changeMode` — no custom Draw mode.

**Bottom sheet.** Wraps the existing `ZonePanel` content (tabs, zone rows, pins ledger, compose box) — no fork of panel logic.
- States: **peek** (~64px: handle + "Zones 25 · Pins 3 · 3 assigned") and **half** (~50% viewport height, content scrolls inside). Tap handle/peek toggles; drag handle up/down snaps to nearest state. No full-screen state (anti-goal: map must stay visible).
- Selecting a zone/pin from the sheet flies the map; `flyToZone` and `flyToPoint` take a bottom inset equal to the sheet's current height (read at call time) so the target isn't hidden behind it.
- Map tap on a pin (pin ledger behavior) opens the sheet to half on the Pins tab.
- Map tap on a zone (my call) does NOT expand the sheet — the peek strip changes to that zone's summary ("Zone 8 · Jack · assigned") with a **Reshape** button (when editable) and tap-to-expand. Keeps the map clear and gives reshape a one-tap path; the menu item stays too.
- On-screen keyboard over the compose box: left to the browser for now (my call); revisit if testers hit it.
- `ZonePanel`'s mouse-drag resize handle and fixed width are desktop-only.
- PinForm (pin note entry) and the Report Issue panel render as centered/top cards sized to viewport width in compact mode, not 260/320px fixed boxes.

**Map controls in compact.** Geocoder visible (full-width minus controls at top-left, collapsible to icon is acceptable); Mapbox Draw's own polygon/trash buttons hidden in compact (menu + mode bar replace them); nav control stays. Touch targets ≥ 40px for anything new.

**Home (searches list).** `SearchRow` wraps: name/date on one line, status + actions on the next; header buttons wrap. No horizontal overflow at 375px.

## Left to the builder

- Sheet animation and drag implementation (pointer events; no new dependency unless trivial).
- Exact peek/half heights and menu styling (match existing dark toolbar palette).
- Whether the geocoder collapses to an icon on phones.
