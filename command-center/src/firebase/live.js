import { collection, doc, deleteDoc, onSnapshot } from 'firebase/firestore';
import { db } from './config';

// Live volunteer data for an active search: GPS tracks and dropped markers.
// Written by the Searcher PWA; the Command Center reads both and may delete a
// marker (false alarm / duplicate find) from the Pins tab.

export function watchTracks(searchId, dayId, cb) {
  return onSnapshot(collection(db, 'searches', searchId, 'days', dayId, 'tracks'), snap =>
    cb(snap.docs.map(d => ({ volunteerId: d.id, ...d.data() })))
  );
}

export function watchMarkers(searchId, dayId, cb) {
  return onSnapshot(collection(db, 'searches', searchId, 'days', dayId, 'markers'), snap =>
    cb(snap.docs.map(d => ({ id: d.id, ...d.data() })))
  );
}

export async function deleteMarker(searchId, dayId, markerId) {
  await deleteDoc(doc(db, 'searches', searchId, 'days', dayId, 'markers', markerId));
}
