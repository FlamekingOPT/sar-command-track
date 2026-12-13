import { useEffect } from 'react';

// Compact (phone / tablet / foldable) chrome for the search screen: one-row
// top bar with a ☰ popover menu holding every toolbar action, a dismissible
// banner for errors/notices, and a floating mode bar while drawing, dropping
// a pin, reshaping or editing boundaries (spec 2026-12-12-mobile-command).

const TONE_BG = {
  default: 'transparent', active: '#f59e0b', pin: '#7c3aed',
  primary: '#3b82f6', success: '#22c55e', danger: '#7f1d1d',
};

const menuButton = {
  display: 'block', width: '100%', textAlign: 'left', minHeight: 44,
  padding: '10px 14px', border: 'none', borderRadius: 0, fontSize: 15,
  color: '#f8fafc', borderBottom: '1px solid #334155', cursor: 'pointer',
};
const inputStyle = { padding: '8px 10px', background: '#334155', border: 'none', color: '#f8fafc', borderRadius: 6, fontSize: 15 };
const barButton = { minHeight: 40, padding: '8px 14px', borderRadius: 8, border: 'none', fontSize: 14, fontWeight: 600, cursor: 'pointer' };

function MenuItem({ action, onClose, commandBaseEditor, zoneCount, onZoneCountChange, zoneMethod, onZoneMethodChange }) {
  if (action.kind === 'info') {
    return <div title={action.title} style={{ ...menuButton, cursor: 'default', fontFamily: 'monospace', fontSize: 13, color: '#cbd5e1' }}>{action.label}</div>;
  }
  if (action.kind === 'commandBase' && commandBaseEditor.editing) {
    const ed = commandBaseEditor;
    return (
      <div style={{ ...menuButton, cursor: 'default', display: 'flex', flexDirection: 'column', gap: 8 }}>
        <input value={ed.value} onChange={e => ed.onChange(e.target.value)} autoFocus placeholder="Command base address"
          onKeyDown={e => { if (e.key === 'Enter') ed.onSave(); }} style={inputStyle} />
        <div style={{ display: 'flex', gap: 8 }}>
          <button onClick={ed.onSave} disabled={ed.saving} style={{ ...barButton, flex: 1, background: '#3b82f6', color: '#fff' }}>{ed.saving ? 'Saving…' : 'Save'}</button>
          <button onClick={ed.onCancel} style={{ ...barButton, flex: 1, background: '#334155', color: '#f8fafc' }}>Cancel</button>
        </div>
      </div>
    );
  }
  if (action.kind === 'generate') {
    return (
      <div style={{ ...menuButton, cursor: 'default', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
        <span style={{ fontSize: 13, color: '#cbd5e1' }}>{action.prompt}</span>
        <input type="number" min={1} value={zoneCount} aria-label="Number of zones"
          onChange={e => onZoneCountChange(Math.max(1, Number(e.target.value)))} style={{ ...inputStyle, width: 64 }} />
        {zoneMethod && (
          <select value={zoneMethod === 'grid' ? 'grid' : 'cells'} onChange={e => onZoneMethodChange(e.target.value)}
            aria-label="Zone type" style={inputStyle}>
            <option value="cells">Zones follow streets</option>
            <option value="grid">Plain grid (old)</option>
          </select>
        )}
        <button onClick={() => { action.onClick?.(); onClose(); }} disabled={action.busy}
          style={{ ...barButton, flex: 1, background: '#3b82f6', color: '#fff' }}>{action.label}</button>
      </div>
    );
  }
  const keepOpen = action.kind === 'commandBase'; // opens its editor in place
  return (
    <button onClick={() => { action.onClick?.(); if (!keepOpen) onClose(); }} title={action.title}
      style={{ ...menuButton, background: TONE_BG[action.tone] ?? 'transparent' }}>
      {action.label}
    </button>
  );
}

export function CompactTopBar({
  searchName, searchStatus, readOnly, onBack,
  actions, menuOpen, onMenuOpenChange, commandBaseEditor, zoneCount, onZoneCountChange,
  zoneMethod, onZoneMethodChange,
}) {
  useEffect(() => {
    if (!menuOpen) return undefined;
    const onKey = e => { if (e.key === 'Escape') onMenuOpenChange(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [menuOpen, onMenuOpenChange]);

  const close = () => onMenuOpenChange(false);
  return (
    <div style={{ position: 'relative', zIndex: 20, display: 'flex', alignItems: 'center', gap: 8, padding: '6px 8px', background: '#1e293b', color: '#f8fafc', minHeight: 52, boxSizing: 'border-box' }}>
      <button onClick={onBack} aria-label="Back to searches" style={{ background: 'transparent', minWidth: 44, minHeight: 40, padding: 0, fontSize: 18 }}>←</button>
      <span style={{ flex: 1, minWidth: 0, fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{searchName || 'SAR Command'}</span>
      {searchStatus === 'active' && <span title="Active" style={{ color: '#22c55e', fontSize: 12, fontWeight: 700 }}>● ACTIVE</span>}
      {readOnly && <span title="Completed search — read only" style={{ color: '#9ca3af', fontSize: 12, fontWeight: 700 }}>● READ ONLY</span>}
      <button onClick={() => onMenuOpenChange(!menuOpen)} aria-label="Menu" aria-expanded={menuOpen}
        style={{ background: menuOpen ? '#334155' : 'transparent', minWidth: 44, minHeight: 40, padding: 0, fontSize: 22 }}>☰</button>

      {menuOpen && (
        <>
          <div onClick={close} style={{ position: 'fixed', inset: 0, zIndex: 0 }} />
          <div role="menu" style={{
            position: 'absolute', top: '100%', right: 8, zIndex: 1, width: 'min(320px, calc(100vw - 16px))',
            maxHeight: 'calc(100dvh - 70px)', overflowY: 'auto', background: '#1e293b',
            border: '1px solid #334155', borderRadius: 10, boxShadow: '0 8px 24px rgba(0,0,0,0.35)',
          }}>
            {actions.map(a => (
              <MenuItem key={a.id} action={a} onClose={close}
                commandBaseEditor={commandBaseEditor} zoneCount={zoneCount} onZoneCountChange={onZoneCountChange}
                zoneMethod={zoneMethod} onZoneMethodChange={onZoneMethodChange} />
            ))}
          </div>
        </>
      )}
    </div>
  );
}

// items: [{ key, tone: 'error'|'notice', text, onDismiss }]
export function CompactBanner({ items, top = 8 }) {
  if (!items.length) return null;
  return (
    <div style={{ position: 'absolute', top, left: 8, right: 8, zIndex: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
      {items.map(item => (
        <div key={item.key} role="status" style={{
          display: 'flex', alignItems: 'flex-start', gap: 8, padding: '8px 10px', borderRadius: 8, fontSize: 13,
          background: item.tone === 'error' ? '#fef2f2' : '#fffbeb',
          color: item.tone === 'error' ? '#991b1b' : '#92400e',
          border: `1px solid ${item.tone === 'error' ? '#fecaca' : '#fde68a'}`,
        }}>
          <span style={{ flex: 1 }}>{item.text}</span>
          <button onClick={item.onDismiss} aria-label="Dismiss" style={{ background: 'transparent', color: 'inherit', padding: '0 4px', minHeight: 24 }}>✕</button>
        </div>
      ))}
    </div>
  );
}

// mode: 'draw' | 'reshape' | 'pin' | 'editBoundaries' | null
export function ModeBar({ mode, canFinish, hasSelectedBoundary, onFinish, onCancel, onDone, onDeleteBoundary }) {
  if (!mode) return null;
  const text = {
    draw: 'Tap points on the map',
    pin: 'Tap the map to drop a pin',
    reshape: 'Drag the corners',
    editBoundaries: 'Drag corners · tap a boundary to delete it',
  }[mode];
  return (
    <div style={{
      position: 'absolute', top: 8, left: '50%', transform: 'translateX(-50%)', zIndex: 9,
      width: 'min(480px, calc(100% - 16px))', boxSizing: 'border-box',
      display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8, padding: '8px 10px',
      background: '#1e293b', color: '#f8fafc', borderRadius: 10, boxShadow: '0 4px 16px rgba(0,0,0,0.3)',
    }}>
      <span style={{ flex: '1 1 140px', fontSize: 14 }}>{text}</span>
      {mode === 'draw' && (
        <button onClick={onFinish} disabled={!canFinish}
          style={{ ...barButton, background: '#22c55e', color: '#fff', opacity: canFinish ? 1 : 0.45 }}>Finish</button>
      )}
      {mode === 'editBoundaries' && hasSelectedBoundary && (
        <button onClick={onDeleteBoundary} style={{ ...barButton, background: '#7f1d1d', color: '#fff' }}>Delete boundary</button>
      )}
      {(mode === 'draw' || mode === 'pin') && (
        <button onClick={onCancel} style={{ ...barButton, background: '#334155', color: '#f8fafc' }}>Cancel</button>
      )}
      {(mode === 'reshape' || mode === 'editBoundaries') && (
        <button onClick={onDone} style={{ ...barButton, background: '#3b82f6', color: '#fff' }}>Done</button>
      )}
    </div>
  );
}
