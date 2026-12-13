// The search screen's actions, built once so the desktop toolbar and the
// compact ☰ menu render from the same labels and visibility rules and can
// never drift apart (spec 2026-12-12-mobile-command §☰ popover menu).
//
// Pure: every input arrives in `state`, every handler in `handlers`.
// kinds: 'button' (plain click), 'commandBase' (address editor),
//        'generate' (zone count + Generate), 'info' (display only).
// tones: 'default' | 'active' (amber, a mode is on) | 'pin' (purple, pin drop)
//        | 'primary' (blue) | 'success' (green) | 'danger' (dark red).

export function buildSearchActions(state, handlers = {}) {
  const {
    readOnly, searchStatus, drawMode, hasBoundaries, hasZones, boundaryNeedsZones,
    selectedZoneNumber, zoneEditing, boundariesUnlocked, showLockToggle,
    pinDropMode, commandBase, generatingZones, generatingStatus, copiedLink,
    searchCode, compact,
  } = state;
  const h = handlers;
  const actions = [];

  if (!readOnly) {
    const drawing = drawMode === 'boundary';
    actions.push({
      id: 'drawBoundary', kind: 'button', tone: drawing ? 'active' : 'default',
      label: drawing
        ? (compact ? '✏ Drawing boundary…' : '✏ Drawing boundary… (double-click to finish)')
        : hasBoundaries ? '📍 Add Boundary' : '📍 Step 1: Draw Search Boundary',
      onClick: h.onToggleDrawBoundary,
    });
  }

  if (!readOnly && selectedZoneNumber != null) {
    actions.push({
      id: 'reshapeZone', kind: 'button', tone: zoneEditing ? 'active' : 'default',
      label: zoneEditing ? '✓ Done reshaping' : `✎ Reshape zone ${selectedZoneNumber}`,
      onClick: h.onToggleZoneEdit,
    });
  }

  // Desktop: only once some boundary has zones worth protecting. Compact:
  // every boundary is locked by default (touch-pan would drag it), so the
  // toggle is needed as soon as one exists.
  if (!readOnly && (compact ? hasBoundaries : showLockToggle)) {
    actions.push({
      id: 'lockBoundaries', kind: 'button', tone: boundariesUnlocked ? 'active' : 'default',
      label: compact ? 'Edit boundaries'
        : boundariesUnlocked ? '🔓 Boundaries Unlocked' : '🔒 Boundaries Locked',
      title: boundariesUnlocked ? 'Boundaries can be dragged — click to lock' : 'Boundaries are locked against accidental drags',
      onClick: h.onToggleBoundaryLock,
    });
  }

  if (!readOnly) {
    actions.push({
      id: 'dropPin', kind: 'button', tone: pinDropMode ? 'pin' : 'default',
      label: pinDropMode ? '📌 Click map to drop pin…' : '📌 Drop Pin',
      onClick: h.onDropPin,
    });
    actions.push({
      id: 'commandBase', kind: 'commandBase', tone: 'default',
      label: `🏠 ${commandBase ? commandBase.address : 'Set Command Base'}`,
      title: commandBase?.address,
      onClick: h.onEditCommandBase,
    });
  }

  if (!readOnly && hasBoundaries && boundaryNeedsZones) {
    actions.push({
      id: 'generate', kind: 'generate', tone: 'primary',
      prompt: hasZones ? 'Zones for new boundary' : 'Step 2: Zones',
      label: generatingZones ? generatingStatus || 'Generating…' : '🗺 Generate Zones',
      busy: generatingZones,
      onClick: h.onGenerate,
    });
  }

  if (searchStatus === 'setup' && hasZones) {
    actions.push({ id: 'sendOut', kind: 'button', tone: 'success', label: 'Step 3: Send Out Search', onClick: h.onSendOut });
  }

  if (searchStatus === 'active') {
    actions.push({ id: 'copyLink', kind: 'button', tone: 'default', label: copiedLink ? '✓ Copied' : '🔗 Copy Sign-Up Link', onClick: h.onCopyLink });
    actions.push({ id: 'complete', kind: 'button', tone: 'danger', label: '■ Complete Search', onClick: h.onComplete });
  }

  // Desktop shows the bind code as a badge next to the name; compact has no
  // room in the one-row top bar, so it lives in the menu.
  if (compact && searchCode) {
    actions.push({ id: 'bindCode', kind: 'info', tone: 'default', label: `Telegram bind code: ${searchCode}`, title: `Send /bind ${searchCode} in the group` });
  }

  actions.push({ id: 'reportIssue', kind: 'button', tone: state.feedbackOpen ? 'pin' : 'default', label: '🐛 Report Issue', onClick: h.onReportIssue });
  actions.push({ id: 'signOut', kind: 'button', tone: 'default', label: 'Sign Out', onClick: h.onSignOut });
  return actions;
}
