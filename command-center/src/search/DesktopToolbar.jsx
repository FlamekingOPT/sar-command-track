// Desktop (≥1024px, mouse) toolbar — renders the shared action list with the
// exact look the toolbar had before the mobile work. Compact screens render
// the same list as a ☰ menu instead (CompactChrome).

const TONE_BG = {
  default: '#334155', active: '#f59e0b', pin: '#7c3aed',
  primary: '#3b82f6', success: '#22c55e', danger: '#7f1d1d',
};

function toneStyle(action) {
  const style = { background: TONE_BG[action.tone] ?? TONE_BG.default, padding: '4px 12px' };
  if (action.tone === 'primary') style.fontWeight = 600;
  if (action.tone === 'success') style.fontWeight = 700;
  return style;
}

const inputStyle = { padding: '3px 6px', background: '#334155', border: 'none', color: '#f8fafc', borderRadius: 4 };

export function DesktopToolbar({
  actions, searchName, searchCode, readOnly, onBack,
  zoneEditError,
  commandBaseEditor, // { editing, value, onChange, onSave, onCancel, saving, error }
  zoneCount, onZoneCountChange, generateError, generateNotice,
  zoneMethod, onZoneMethodChange, // live only: undefined zoneMethod hides the choice (the test bar has its own)
}) {
  const items = [];
  for (const a of actions) {
    if (a.id === 'copyLink') {
      items.push(<span key="active-badge" style={{ color: '#22c55e', fontWeight: 700, fontSize: 14 }}>● ACTIVE</span>);
    }
    if (a.id === 'reportIssue') {
      if (readOnly) {
        items.push(<span key="readonly" style={{ color: '#9ca3af', fontWeight: 700, fontSize: 14 }}>VIEWING COMPLETED SEARCH — READ ONLY</span>);
      }
      items.push(<span key="spacer" style={{ flex: 1 }} />);
    }

    if (a.kind === 'commandBase') {
      const ed = commandBaseEditor;
      if (ed.editing) {
        items.push(
          <input key="cb-input" value={ed.value} onChange={e => ed.onChange(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') ed.onSave(); if (e.key === 'Escape') ed.onCancel(); }}
            placeholder="Command base address" autoFocus style={{ ...inputStyle, width: 220 }} />,
          <button key="cb-save" onClick={ed.onSave} disabled={ed.saving} style={{ background: '#3b82f6', padding: '4px 12px', fontWeight: 600 }}>
            {ed.saving ? 'Saving…' : 'Save'}
          </button>,
          <button key="cb-cancel" onClick={ed.onCancel} style={{ background: '#334155', padding: '4px 12px' }}>Cancel</button>,
        );
      } else {
        items.push(
          <button key={a.id} onClick={a.onClick} title={a.title}
            style={{ ...toneStyle(a), maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {a.label}
          </button>,
        );
      }
      if (ed.error) items.push(<span key="cb-error" style={{ color: '#fca5a5', fontSize: 13 }}>{ed.error}</span>);
      continue;
    }

    if (a.kind === 'generate') {
      items.push(
        <span key="gen-prompt" style={{ fontSize: 13, opacity: 0.7 }}>{a.prompt}</span>,
        <input key="gen-count" type="number" min={1} value={zoneCount}
          onChange={e => onZoneCountChange(Math.max(1, Number(e.target.value)))}
          style={{ ...inputStyle, width: 64 }} />,
      );
      if (zoneMethod) {
        items.push(
          <select key="gen-method" value={zoneMethod === 'grid' ? 'grid' : 'cells'} onChange={e => onZoneMethodChange(e.target.value)}
            aria-label="Zone type"
            title="Zones follow streets: borders run along streets and main roads, workloads balanced by street length. Plain grid (old): even squares that ignore streets — use if the new zones look wrong."
            style={inputStyle}>
            <option value="cells">Zones follow streets</option>
            <option value="grid">Plain grid (old)</option>
          </select>,
        );
      }
      items.push(
        <button key={a.id} onClick={a.onClick} disabled={a.busy} style={toneStyle(a)}>{a.label}</button>,
      );
      if (generateError) items.push(<span key="gen-error" style={{ color: '#fca5a5', fontSize: 13 }}>{generateError}</span>);
      if (generateNotice) items.push(<span key="gen-notice" style={{ color: '#fcd34d', fontSize: 13 }}>{generateNotice}</span>);
      continue;
    }

    if (a.kind === 'info') continue; // compact-only

    items.push(<button key={a.id} onClick={a.onClick} title={a.title} style={toneStyle(a)}>{a.label}</button>);
    if (a.id === 'reshapeZone' && zoneEditError) {
      items.push(<span key="zone-error" style={{ color: '#fca5a5', fontSize: 13 }}>{zoneEditError}</span>);
    }
  }

  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, padding: '8px 16px', background: '#1e293b', color: '#f8fafc', alignItems: 'center' }}>
      <button onClick={onBack} style={{ background: 'transparent', padding: '4px 8px' }}>← Searches</button>
      <span style={{ fontWeight: 700, marginRight: 8 }}>{searchName || 'SAR Command'}</span>
      {searchCode && (
        <span title="Telegram bind code — send /bind {code} in the group"
          style={{ fontSize: 12, fontFamily: 'monospace', background: '#334155', color: '#f8fafc', padding: '3px 8px', borderRadius: 4, marginRight: 8 }}>
          Bind: {searchCode}
        </span>
      )}
      {items}
    </div>
  );
}
