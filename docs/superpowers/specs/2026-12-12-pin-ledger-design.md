# Pin Ledger — Design

**Source:** tester feature request "pin ledger" (feedback, 2026-09-17, search "6609 Gooldand"):
> build a ledger of pins so command can see all as a "menu" clicking scrolls to them

## Intent

Mid-search the map fills up with command pins and searcher-dropped markers.
Command needs one place to see every pin as a list and jump the map to any of
them, instead of hunting visually.

## Goals

- List **both** kinds of pins (Jack's call):
  - **Searcher finds** — `searches/{id}/days/{day}/markers` (red, written by the Searcher PWA; fields `volunteerId, lat, lng, note, createdAt`).
  - **Command pins** — `searches/{id}/days/{day}/pins` (purple; fields `lat, lng, note, createdAt`).
- Click a ledger row → map flies to that pin and briefly highlights it.
- Click a pin on the map → ledger opens on the Pins tab with that row highlighted and scrolled into view.

## Non-goals

- Editing pin notes, filtering/search within the ledger.
- Any Firestore schema or rules change — command center already reads both collections, and `firestore.rules` already allows signed-in delete on `markers` and `pins`.

## Anti-goals

- Must not shrink or bury the zone list — zones are command's primary workflow.
- Must not make deleting a pin easier to do by accident than today.

## Approaches considered

1. **Pins tab in the existing right-side panel (Zones | Pins)** — chosen. Reuses the panel command already uses, keeps the map clear, maps naturally onto a mobile bottom-sheet later. Trade-off: zones and pins not visible at the same moment.
2. Floating collapsible box over the map — both visible, but covers map, collides with geocoder and PinForm (top-left), poor on mobile.
3. Pins section above the zone list — always visible, but pushes zones down as pins accumulate.

Jack picked option 1 after mockups.

## Design

**Panel tabs.** `ZonePanel` header gains two tabs: `Zones (N)` and `Pins (M)`. Zones tab = today's content unchanged. Selected tab is local panel state; default Zones.

**Pins tab content.** Two sections, each newest first (by `createdAt`; pending server timestamps sort as newest):
- *Searcher finds* — red dot, note (or "No note"), volunteer name from the `volunteers` map (fallback "Unknown searcher"), time `HH:MM`.
- *Command pins* — purple dot, note, time.
- Every row (both sections) has a ✕ delete button, hidden when `readOnly`, behind a `window.confirm` naming the pin. Command can delete searcher finds (Jack's call) — e.g. false alarms or duplicates. Needs a new `deleteMarker` in `firebase/live.js`. Known limitation (my call, out of scope): the Searcher PWA draws its own markers from in-memory `localMarkers` (`searcher-app/src/App.jsx`), not a Firestore listener, so a deleted find stays on that searcher's phone until the app reloads. Command's view and every other command screen update immediately.
- Empty section shows a one-line hint ("No searcher finds yet" / "No command pins — use Drop Pin").

**Selection.** `SearchDetail` holds `selectedPinKey` (`marker:<id>` or `pin:<id>`), mirroring `selectedZoneId`.
- Row click → set selection, `mapRef.current.flyToPoint({lat,lng})` (new imperative method, `flyTo` zoom ≥ 17), map highlights the selected pin (larger ring via a filtered layer, like `zones-selected-line`).
- Map click on `command-pins-dot` or `live-markers-dot` → set selection, panel switches to Pins tab, row scrolls into view.

**Map click behavior change (my call).** Clicking a command pin on the map no longer prompts to delete; it selects it. Delete lives only on the ledger row ✕. Reason: a click meant to inspect a pin currently pops a delete prompt — easy misfire, and the ledger makes the delete target explicit.

## Left to the builder

- Exact highlight styling and tab styling (match existing panel look).
- Whether highlight clears on its own or stays until something else is selected (suggest: stays, like zone selection).
