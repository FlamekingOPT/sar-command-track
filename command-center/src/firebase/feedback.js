import { collection, doc, addDoc, updateDoc, deleteDoc, onSnapshot, serverTimestamp, orderBy, query, where } from 'firebase/firestore';
import { ref, uploadBytes, getDownloadURL } from 'firebase/storage';
import { db, storage } from './config';

const feedbackCol = collection(db, 'feedback');

export async function uploadFeedbackVideo(blob) {
  const path = `feedback/${crypto.randomUUID()}.webm`;
  const storageRef = ref(storage, path);
  await uploadBytes(storageRef, blob, { contentType: 'video/webm' });
  return getDownloadURL(storageRef);
}

export async function createFeedback({ type, title, description, severity, reporter, videoURL, searchId, searchName }) {
  await addDoc(feedbackCol, {
    type, title, description,
    severity: type === 'bug' ? severity : null,
    reporter: reporter || null,
    videoURL: videoURL || null,
    searchId: searchId || null,
    searchName: searchName || null,
    status: 'new',
    createdAt: serverTimestamp(),
  });
}

export async function updateFeedbackStatus(reportId, status) {
  await updateDoc(doc(db, 'feedback', reportId), { status });
}

export async function deleteFeedback(reportId) {
  await deleteDoc(doc(db, 'feedback', reportId));
}

export function watchFeedback(cb) {
  return onSnapshot(query(feedbackCol, orderBy('createdAt', 'desc')), snap =>
    cb(snap.docs.map(d => ({ id: d.id, ...d.data() })))
  );
}

// Zone notes (test version) share this collection, tagged kind: 'zone-note' —
// no rules change needed. `note` comes from search/zoneNotes.js
// (buildZoneNoteDoc): geometry and context are already JSON strings.
export async function createZoneNote(note) {
  const ref = await addDoc(feedbackCol, { ...note, createdAt: serverTimestamp() });
  return ref.id;
}

// `fields` comes from zoneNoteEdit (comment/description/title/tag) or is a
// plain { status }.
export async function updateZoneNote(noteId, fields) {
  await updateDoc(doc(db, 'feedback', noteId), fields);
}

export async function deleteZoneNote(noteId) {
  await deleteDoc(doc(db, 'feedback', noteId));
}

// One equality filter only (kind is checked here, not in the query) so no
// composite index is needed. Raw docs: the caller parses geometry/context.
export function watchZoneNotes(searchId, cb, onError) {
  return onSnapshot(query(feedbackCol, where('searchId', '==', searchId)), snap =>
    cb(snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(d => d.kind === 'zone-note')),
  onError);
}
