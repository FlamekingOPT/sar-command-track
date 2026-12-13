import { useEffect, useState } from 'react';

// Phones, tablets and foldables get the compact layout (full-screen map, ☰
// menu, bottom sheet). `pointer: coarse` catches touch-first devices wider
// than 1023px — an iPad in landscape or an unfolded fold — that would
// otherwise get the mouse-only desktop layout (spec 2026-12-12-mobile-command).
export const COMPACT_QUERY = '(max-width: 1023px), (pointer: coarse)';

export function useIsCompact() {
  const [compact, setCompact] = useState(
    () => typeof window !== 'undefined' && !!window.matchMedia?.(COMPACT_QUERY).matches,
  );
  useEffect(() => {
    const mql = window.matchMedia?.(COMPACT_QUERY);
    if (!mql) return undefined;
    const onChange = () => setCompact(mql.matches);
    onChange();
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, []);
  return compact;
}
