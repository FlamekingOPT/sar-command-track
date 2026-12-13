import { useEffect, useState } from 'react';
import { auth } from '../firebase/config';
import { createZoneNote, updateZoneNote, deleteZoneNote } from '../firebase/feedback';
import { ZONE_NOTE_TAGS, buildZoneNoteDoc, zoneNoteEdit, tagLabel } from './zoneNotes';

// TEST VERSION only — SearchDetail renders this behind its ZONE_TEST switch.
// Draw an area / line / point on the map, type what is wrong (or right) with
// the zones there; the note is saved to the feedback collection for the
// engineer to read with tools/read-zone-notes.mjs.

const DRAW_TYPES = [
  { value: 'polygon', label: '▱ Area', hint: 'Click the map to place corners; double-click to finish. Esc cancels.' },
  { value: 'line', label: '╱ Line', hint: 'Click the map to place points; double-click to finish. Esc cancels.' },
  { value: 'point', label: '● Point', hint: 'Click the map where the note belongs. Esc cancels.' },
];

const smallButton = { padding: '4px 10px', fontSize: 13 };
const fieldStyle = { width: '100%', boxSizing: 'border-box', fontSize: 13 };

function NoteFields({ initialComment = '', initialTag = 'other', saveLabel, busy, onSave, onCancel }) {
  const [comment, setComment] = useState(initialComment);
  const [tag, setTag] = useState(initialTag);
  // A blank "Other" note says nothing; a blank "Good"/"Bad border" still does.
  const empty = !comment.trim() && tag === 'other';
  return (
    <div>
      <textarea
        value={comment}
        onChange={e => setComment(e.target.value)}
        placeholder="What is wrong (or right) here?"
        rows={4}
        autoFocus
        style={{ ...fieldStyle, resize: 'vertical' }} />
      <select value={tag} onChange={e => setTag(e.target.value)} style={{ ...fieldStyle, marginTop: 6 }}>
        {ZONE_NOTE_TAGS.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
      </select>
      <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
        <button onClick={() => onSave({ comment, tag })} disabled={busy || empty}
          style={{ ...smallButton, flex: 1, background: '#ea580c' }}>
          {busy ? 'Saving…' : saveLabel}
        </button>
        <button onClick={onCancel} disabled={busy} style={{ ...smallButton, flex: 1, background: '#6b7280' }}>Cancel</button>
      </div>
    </div>
  );
}

export function ZoneNotesPanel({
  notes, snapshot, drawType, onDrawTypeChange, pendingGeometry, onPendingDone,
  selectedNoteId, onSelectNote, showResolved, onShowResolvedChange, onClose,
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState(false);

  const selected = notes.find(n => n.id === selectedNoteId) ?? null;
  const resolvedCount = notes.filter(n => n.status === 'resolved').length;
  const listed = notes.filter(n => showResolved || n.status !== 'resolved');

  useEffect(() => { setEditing(false); }, [selectedNoteId]);

  async function run(action, failure) {
    setBusy(true);
    setError('');
    try {
      await action();
      return true;
    } catch (err) {
      console.error('[zone notes]', err);
      setError(`${failure} — ${err.code ?? err.message ?? 'check your connection'}.`);
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveNew({ comment, tag }) {
    const ok = await run(() => createZoneNote(buildZoneNoteDoc({
      ...snapshot,
      comment, tag,
      geometry: pendingGeometry,
      reporter: auth.currentUser?.email || auth.currentUser?.displayName || null,
      buildSha: import.meta.env.VITE_BUILD_SHA,
    })), 'Could not save the note');
    if (ok) onPendingDone();
  }

  async function handleSaveEdit({ comment, tag }) {
    const ok = await run(() => updateZoneNote(selected.id, zoneNoteEdit({ comment, tag })), 'Could not save the change');
    if (ok) setEditing(false);
  }

  async function handleSetStatus(status) {
    const ok = await run(() => updateZoneNote(selected.id, { status }), 'Could not update the note');
    // A note that was just resolved disappears from the map unless resolved
    // notes are showing — close its card with it.
    if (ok && status === 'resolved' && !showResolved) onSelectNote(null);
  }

  async function handleDelete() {
    if (!window.confirm(`Delete note ${selected.number}? This cannot be undone.`)) return;
    const ok = await run(() => deleteZoneNote(selected.id), 'Could not delete the note');
    if (ok) onSelectNote(null);
  }

  const touched = selected?.context?.touchedZones ?? [];

  return (
    <div style={{
      position: 'absolute', left: 12, bottom: 36, zIndex: 10, width: 300,
      maxHeight: 'calc(100% - 120px)', overflowY: 'auto',
      background: '#fff', color: '#111827', borderRadius: 10, boxShadow: '0 4px 16px rgba(0,0,0,0.25)',
      borderTop: '4px solid #ea580c',
    }}>
      <div style={{ display: 'flex', alignItems: 'center', padding: '8px 12px', borderBottom: '1px solid #e5e7eb' }}>
        <strong style={{ flex: 1, fontSize: 14 }}>Zone notes (test)</strong>
        <button onClick={onClose} style={{ background: 'transparent', color: '#111827', padding: '2px 6px', fontSize: 16 }}>✕</button>
      </div>

      <div style={{ padding: 12 }}>
        <div style={{ display: 'flex', gap: 6 }}>
          {DRAW_TYPES.map(t => (
            <button key={t.value} onClick={() => onDrawTypeChange(t.value)} disabled={busy}
              style={{ ...smallButton, flex: 1, background: drawType === t.value ? '#ea580c' : '#334155' }}>
              {t.label}
            </button>
          ))}
        </div>
        {drawType && (
          <p style={{ margin: '8px 0 0', fontSize: 12, color: '#9a3412' }}>
            {DRAW_TYPES.find(t => t.value === drawType)?.hint}
          </p>
        )}
        {!drawType && !pendingGeometry && !selected && (
          <p style={{ margin: '8px 0 0', fontSize: 12, color: '#6b7280' }}>
            Mark a spot on the map, then say what is wrong (or right) with the zones there.
          </p>
        )}
        {error && <p style={{ margin: '8px 0 0', fontSize: 12, color: '#dc2626' }}>{error}</p>}

        {pendingGeometry && (
          <div style={{ marginTop: 10 }}>
            <p style={{ margin: '0 0 6px', fontSize: 13, fontWeight: 600 }}>New note</p>
            <NoteFields saveLabel="Save note" busy={busy} onSave={handleSaveNew} onCancel={onPendingDone} />
          </div>
        )}

        {!pendingGeometry && selected && (
          <div style={{ marginTop: 10, border: '1px solid #fdba74', borderRadius: 8, padding: 10, background: '#fff7ed' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6 }}>
              <strong style={{ fontSize: 13, flex: 1 }}>
                Note {selected.number} · {tagLabel(selected.tag)}{selected.status === 'resolved' ? ' · resolved' : ''}
              </strong>
              <button onClick={() => onSelectNote(null)} style={{ background: 'transparent', color: '#111827', padding: '0 4px', fontSize: 14 }}>✕</button>
            </div>
            {editing ? (
              <NoteFields
                key={selected.id}
                initialComment={selected.comment ?? ''} initialTag={selected.tag ?? 'other'}
                saveLabel="Save" busy={busy} onSave={handleSaveEdit} onCancel={() => setEditing(false)} />
            ) : (
              <>
                <p style={{ margin: '0 0 6px', fontSize: 13, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                  {selected.comment || <em style={{ color: '#6b7280' }}>(no comment)</em>}
                </p>
                <div style={{ fontSize: 11, color: '#6b7280', marginBottom: 8 }}>
                  {touched.length ? `Zones ${touched.map(z => z.number).join(', ')}` : 'No zone touched'}
                  {' · '}{selected.createdAt?.toDate?.().toLocaleString() ?? 'saving…'}
                  {selected.reporter ? ` · ${selected.reporter}` : ''}
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button onClick={() => setEditing(true)} disabled={busy} style={{ ...smallButton, flex: 1, background: '#334155' }}>Edit</button>
                  {selected.status === 'resolved' ? (
                    <button onClick={() => handleSetStatus('new')} disabled={busy} style={{ ...smallButton, flex: 1, background: '#334155' }}>Reopen</button>
                  ) : (
                    <button onClick={() => handleSetStatus('resolved')} disabled={busy} style={{ ...smallButton, flex: 1, background: '#16a34a' }}>Resolve</button>
                  )}
                  <button onClick={handleDelete} disabled={busy} style={{ ...smallButton, flex: 1, background: '#b91c1c' }}>Delete</button>
                </div>
              </>
            )}
          </div>
        )}

        <label style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 12, fontSize: 12, color: '#374151' }}>
          <input type="checkbox" checked={showResolved} onChange={e => onShowResolvedChange(e.target.checked)} />
          Show resolved ({resolvedCount})
        </label>

        <div style={{ marginTop: 6 }}>
          {listed.length === 0 && <p style={{ margin: 0, fontSize: 12, color: '#9ca3af' }}>{notes.length ? 'No open notes on this search.' : 'No notes on this search yet.'}</p>}
          {listed.map(n => (
            <div key={n.id} onClick={() => onSelectNote(n.id, { fly: true })}
              style={{
                display: 'flex', gap: 6, alignItems: 'baseline', padding: '4px 6px', borderRadius: 6, cursor: 'pointer',
                fontSize: 12, background: n.id === selectedNoteId ? '#ffedd5' : 'transparent',
                opacity: n.status === 'resolved' ? 0.55 : 1,
              }}>
              <strong style={{ color: '#c2410c', minWidth: 18 }}>{n.number}</strong>
              <span style={{ color: '#6b7280', whiteSpace: 'nowrap' }}>{tagLabel(n.tag)}</span>
              <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {(n.comment ?? '').split('\n')[0]}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
