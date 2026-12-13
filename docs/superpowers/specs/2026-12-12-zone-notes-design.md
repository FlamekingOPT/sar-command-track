# Zone notes — draw-and-comment feedback for the zone generator (test version)

## Intent
Jack tests the cell-based zone generator on the test site and needs to tell Claude what is wrong (or right) with the zones it produced, pointing at the exact place on the map. Claude reads the notes later and uses them to improve generation. Like commenting on an artifact: mark a spot, write a comment.

## Goals
- On the current search map, draw an **area** (polygon), a **line** (e.g. "the border should run along this street"), or a **point**, then type a comment.
- Notes sync through Firestore so Claude can read them from any machine.
- Each note captures enough context to reproduce the case without asking Jack.

## Non-goals / anti-goals
- Not a field feature: never shown on the live site, never seen by searchers.
- No rules deploy, no production hosting deploy (test-before-production rule).
- No auto-learning: notes inform Claude's code changes, the generator does not train on them.

## Approaches
- **A. Existing `feedback` collection, tagged `kind: 'zone-note'` — picked by Jack.** Already writable by logged-in users; no rules change; syncs across devices. Tradeoff: shares the bin with tester bug reports, so the Feedback page filters zone notes out.
- B. New `zoneNotes` collection — cleaner, but needs a Firestore rules deploy (shared with live).
- C. Browser-local + export file — no Firestore, but notes stuck on one device and need manual export.

## Design
- **UI (only when `ZONE_TEST`):** a "Zone notes" toggle in SearchDetail. When on: buttons Area / Line / Point; drawing uses the map's existing MapboxDraw instance (`draw_polygon`, `draw_line_string`, `draw_point`). On finish, a small popup with a textarea + optional tag (Bad border / Bad size / Bad shape / Good / Other) + Save / Cancel.
- **Display:** saved notes for the current search render as an orange dashed overlay layer (separate from zones and Draw features) with a numbered marker; clicking one shows its comment with Edit / Resolve / Delete. Resolved notes hidden by default.
- **Stored doc** (in `feedback`):
  - `kind: 'zone-note'`, `type: 'zone-note'`, `status: 'new' | 'resolved'`, `createdAt`
  - `comment`, `tag`, `geometry` (GeoJSON, stored as a JSON string — Firestore rejects nested arrays)
  - `searchId`, `searchName`, `dayId`, `reporter`
  - **context snapshot:** ids + numbers of zones the drawing touches, their polygons (JSON string), the zone count requested, zone method, boundary polygon(s), and build commit hash (`VITE_BUILD_SHA` injected at build time)
- **Feedback page:** filters out `kind === 'zone-note'`.
- **Claude's side:** `tools/read-zone-notes.mjs` — pulls open zone notes via Firestore REST using the Firebase CLI's login token, writes them as GeoJSON + markdown summary for review. Claude marks notes resolved after acting on them.

## Builder's calls (Claude)
- Tag list, colours, popup layout.
- Exact snapshot fields beyond the above.
- How reading script authenticates (CLI token first; fall back to asking Jack).
