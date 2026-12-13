// Turns the two pin streams on a search day — command's own pins and the
// markers searchers drop in the field — into the rows the Pins tab lists.
// Keys are namespaced by kind because the two collections can, in
// principle, hand out the same document id.

export function pinKey(kind, id) {
  return `${kind}:${id}`;
}

// A just-dropped pin carries a pending serverTimestamp (null) until Firestore
// echoes it back — it is the newest thing on the map, so it sorts on top.
function timeOf(doc) {
  return doc.createdAt?.toMillis?.() ?? null;
}

function newestFirst(a, b) {
  return (b.timeMs ?? Infinity) - (a.timeMs ?? Infinity);
}

export function buildPinLedger({ pins = [], markers = [], volunteers = {} } = {}) {
  const commandPins = pins
    .map(p => ({
      key: pinKey('pin', p.id), kind: 'pin', id: p.id,
      lat: p.lat, lng: p.lng,
      note: p.note || 'No note',
      by: null,
      timeMs: timeOf(p),
    }))
    .sort(newestFirst);
  const finds = markers
    .map(m => ({
      key: pinKey('marker', m.id), kind: 'marker', id: m.id,
      lat: m.lat, lng: m.lng,
      note: m.note || 'No note',
      // Never show the raw volunteer UUID — it means nothing to command.
      by: volunteers[m.volunteerId]?.name || 'Unknown searcher',
      timeMs: timeOf(m),
    }))
    .sort(newestFirst);
  return { finds, commandPins };
}

export function formatPinTime(ms) {
  if (ms == null) return '';
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
