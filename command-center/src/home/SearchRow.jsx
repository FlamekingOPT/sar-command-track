// command-center/src/home/SearchRow.jsx
import { useState } from 'react';
import { StatusPill } from '../ui/StatusPill';
import { completeSearch, deleteSearch } from '../firebase/searches';

function copyToClipboard(text) {
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(text).catch(() => window.prompt('Copy this link:', text));
  } else {
    window.prompt('Copy this link:', text);
  }
}

export function SearchRow({ search, onOpen }) {
  const [deleting, setDeleting] = useState(false);

  async function handleComplete(e) {
    e.stopPropagation();
    if (!window.confirm(`Complete "${search.name}"? Volunteers will no longer be able to sign up.`)) return;
    await completeSearch(search.id);
  }

  async function handleDelete(e) {
    e.stopPropagation();
    if (!window.confirm(`Permanently delete "${search.name}" and all its zones/tracks/markers? This can't be undone.`)) return;
    setDeleting(true);
    try {
      await deleteSearch(search.id);
    } catch (err) {
      console.error('deleteSearch failed:', err);
      setDeleting(false);
    }
  }

  function handleCopyInvite(e) {
    e.stopPropagation();
    copyToClipboard(search.inviteLink);
  }

  function handleCopyPicker(e) {
    e.stopPropagation();
    copyToClipboard(`${import.meta.env.VITE_SEARCHER_APP_URL}/pick/${search.id}`);
  }

  return (
    <div onClick={onOpen} style={{
      display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12, padding: '12px 16px',
      border: '1px solid #e5e7eb', borderRadius: 10, marginBottom: 10, cursor: 'pointer',
    }}>
      {/* Wraps on phones: name/date take the first line, status + actions
          drop to the next instead of overflowing sideways. */}
      <div style={{ flex: '1 1 180px', minWidth: 0 }}>
        <div style={{ fontWeight: 700, overflowWrap: 'anywhere' }}>{search.name}</div>
        <div style={{ fontSize: 12, color: '#6b7280' }}>
          {search.date}
          {search.code && <span style={{ fontFamily: 'monospace', marginLeft: 8 }}>· Bind: {search.code}</span>}
        </div>
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12 }}>
      <StatusPill status={search.status} />
      {search.inviteLink && (
        <button onClick={handleCopyInvite} style={{ background: '#334155', padding: '4px 10px', fontSize: 12 }}>
          Copy Invite Link
        </button>
      )}
      {search.status !== 'complete' && (
        <button onClick={handleCopyPicker} style={{ background: '#334155', padding: '4px 10px', fontSize: 12 }}>
          Copy Picker Link
        </button>
      )}
      {search.status === 'active' && (
        <button onClick={handleComplete} style={{ background: '#7f1d1d', padding: '4px 12px' }}>
          Complete
        </button>
      )}
      <button onClick={handleDelete} disabled={deleting} style={{ background: 'transparent', color: '#7f1d1d', padding: '4px 10px', fontSize: 12 }}>
        {deleting ? 'Deleting…' : 'Delete'}
      </button>
      </div>
    </div>
  );
}
