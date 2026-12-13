import { useEffect, useRef, useState } from 'react';
import { PEEK_HEIGHT, halfHeight, snapSheet } from './sheetSnap';

// Compact-layout panel that sits over the bottom of the map. Tap the handle
// to toggle peek ↔ half; drag it to resize live and it snaps on release.
export function BottomSheet({ state, onStateChange, peek, onHeightChange, children }) {
  const [viewportH, setViewportH] = useState(() => window.innerHeight);
  const [dragHeight, setDragHeight] = useState(null);
  const drag = useRef(null);

  useEffect(() => {
    const onResize = () => setViewportH(window.innerHeight);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const restingHeight = state === 'half' ? halfHeight(viewportH) : PEEK_HEIGHT;
  const height = dragHeight ?? restingHeight;

  useEffect(() => { onHeightChange?.(restingHeight); }, [restingHeight, onHeightChange]);

  function onPointerDown(e) {
    if (e.target.closest('button, a, input, select')) return; // controls in the peek strip keep their own clicks
    drag.current = { startY: e.clientY, startH: height, moved: false };
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  function onPointerMove(e) {
    if (!drag.current) return;
    const dy = drag.current.startY - e.clientY;
    if (Math.abs(dy) > 5) drag.current.moved = true;
    if (drag.current.moved) {
      setDragHeight(Math.max(PEEK_HEIGHT, Math.min(halfHeight(viewportH), drag.current.startH + dy)));
    }
  }
  function onPointerUp() {
    if (!drag.current) return;
    const { moved } = drag.current;
    drag.current = null;
    if (moved) {
      onStateChange(snapSheet(dragHeight ?? restingHeight, viewportH));
    } else {
      onStateChange(state === 'half' ? 'peek' : 'half');
    }
    setDragHeight(null);
  }

  const expanded = (dragHeight ?? restingHeight) > PEEK_HEIGHT + 8;

  return (
    <div style={{
      position: 'absolute', left: 0, right: 0, bottom: 0, zIndex: 5, height,
      background: '#fafafa', borderTop: '1px solid #e5e7eb', borderRadius: '14px 14px 0 0',
      boxShadow: '0 -4px 16px rgba(0,0,0,0.12)', display: 'flex', flexDirection: 'column',
      transition: dragHeight == null ? 'height 180ms ease-out' : 'none', overflow: 'hidden',
    }}>
      <div
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
        role="button" aria-label={state === 'half' ? 'Collapse panel' : 'Expand panel'}
        style={{ touchAction: 'none', cursor: 'grab', flexShrink: 0, padding: '8px 16px 6px', minHeight: expanded ? 20 : PEEK_HEIGHT - 2, boxSizing: 'border-box' }}>
        <div style={{ width: 36, height: 4, borderRadius: 2, background: '#cbd5e1', margin: '0 auto 8px' }} />
        {!expanded && peek}
      </div>
      {/* Kept mounted when collapsed so a half-typed message survives. */}
      <div style={{ flex: 1, minHeight: 0, overflow: 'hidden', display: expanded ? 'flex' : 'none' }}>{children}</div>
    </div>
  );
}
