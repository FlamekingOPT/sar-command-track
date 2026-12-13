import { useEffect, useRef } from 'react';
import { formatPinTime } from '../pins/pinLedger';

// Same colors as the map layers (live-markers-dot / command-pins-dot) so a
// row reads as "that dot".
const DOT_COLOR = { marker: '#ef4444', pin: '#7c3aed' };

function Section({ title, entries, emptyText, selectedPinKey, onSelect, onDelete, readOnly, rowRefs }) {
  return (
    <div style={{ marginBottom: 16 }}>
      <div style={{ fontSize: 11, fontWeight: 700, color: '#6b7280', textTransform: 'uppercase', letterSpacing: 0.4, margin: '0 2px 6px' }}>
        {title} ({entries.length})
      </div>
      {entries.length === 0 && (
        <p style={{ color: '#9ca3af', fontSize: 13, margin: '0 2px' }}>{emptyText}</p>
      )}
      {entries.map(entry => {
        const selected = entry.key === selectedPinKey;
        const time = formatPinTime(entry.timeMs);
        const sub = entry.kind === 'marker' ? [entry.by, time].filter(Boolean).join(' · ') : time;
        return (
          <div key={entry.key}
            ref={el => { if (el) rowRefs.current.set(entry.key, el); else rowRefs.current.delete(entry.key); }}
            onClick={() => onSelect?.(entry)}
            style={{
              display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8, cursor: 'pointer',
              background: selected ? '#eff6ff' : '#fff',
              border: selected ? '1px solid #2563eb' : '1px solid #ececec',
              borderRadius: 10, padding: '10px 12px', boxShadow: '0 1px 2px rgba(0,0,0,0.03)',
            }}>
            <span style={{ width: 12, height: 12, borderRadius: '50%', background: DOT_COLOR[entry.kind], border: '2px solid #fff', boxShadow: '0 0 0 1px #e5e7eb', flexShrink: 0 }} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div title={entry.note} style={{ fontSize: 13, fontWeight: 600, color: '#111827', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {entry.note}
              </div>
              {sub && <div style={{ fontSize: 11, color: '#9ca3af' }}>{sub}</div>}
            </div>
            {!readOnly && (
              <button
                onClick={e => { e.stopPropagation(); onDelete?.(entry); }}
                title={entry.kind === 'marker' ? 'Delete searcher find' : 'Delete pin'}
                aria-label={entry.kind === 'marker' ? 'Delete searcher find' : 'Delete pin'}
                style={{ background: 'transparent', color: '#9ca3af', border: 'none', fontSize: 14, padding: '2px 6px', cursor: 'pointer', flexShrink: 0 }}>
                ✕
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function PinLedger({ ledger, selectedPinKey = null, onSelect, onDelete, readOnly = false }) {
  const rowRefs = useRef(new Map());

  // A pin selected on the MAP must be findable in the list without hunting —
  // bring its row into view whenever the selection changes.
  useEffect(() => {
    if (!selectedPinKey) return;
    rowRefs.current.get(selectedPinKey)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [selectedPinKey]);

  const shared = { selectedPinKey, onSelect, onDelete, readOnly, rowRefs };
  return (
    <div style={{ padding: 12 }}>
      <Section title="Searcher finds" entries={ledger.finds} emptyText="No searcher finds yet" {...shared} />
      <Section title="Command pins" entries={ledger.commandPins} emptyText="No command pins — use Drop Pin" {...shared} />
    </div>
  );
}
