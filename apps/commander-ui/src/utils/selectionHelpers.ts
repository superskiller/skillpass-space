export interface PaneSelectionState {
  selected: Set<string>;
  cursorIndex: number;
  anchorIndex: number;
}

export interface PaneClickArgs {
  orderedUris: string[];
  currentSelected: Set<string>;
  cursorIndex: number;
  anchorIndex: number | null;
  clickedIndex: number;
  shiftKey: boolean;
  ctrlOrMetaKey: boolean;
}

/**
 * Unified Total Commander + macOS Finder + Windows Explorer click selection rules:
 * - Plain click: moves cursor & anchor, clears multi-selection.
 * - Ctrl+Click (Win/Linux) / Cmd+Click (macOS): if nothing is selected yet, includes the
 *   currently focused row first (Explorer/Finder parity), then toggles the clicked row.
 * - Shift+Click: selects contiguous range [anchor..clickedIndex] (preserves anchorIndex).
 * - Ctrl/Cmd+Shift+Click: adds contiguous range [anchor..clickedIndex] to existing selection.
 */
export function applyPaneClickSelection(args: PaneClickArgs): PaneSelectionState {
  const {
    orderedUris,
    currentSelected,
    cursorIndex,
    anchorIndex,
    clickedIndex,
    shiftKey,
    ctrlOrMetaKey,
  } = args;
  const len = orderedUris.length;
  if (len === 0 || clickedIndex < 0 || clickedIndex >= len) {
    return {
      selected: new Set(currentSelected),
      cursorIndex: Math.max(0, Math.min(len - 1, cursorIndex)),
      anchorIndex: anchorIndex ?? 0,
    };
  }
  const clickedUri = orderedUris[clickedIndex];

  if (shiftKey) {
    const anchor =
      anchorIndex !== null && anchorIndex >= 0 && anchorIndex < len
        ? anchorIndex
        : cursorIndex >= 0 && cursorIndex < len
          ? cursorIndex
          : clickedIndex;
    const start = Math.min(anchor, clickedIndex);
    const end = Math.max(anchor, clickedIndex);
    const next = ctrlOrMetaKey ? new Set(currentSelected) : new Set<string>();
    for (let i = start; i <= end; i += 1) {
      next.add(orderedUris[i]);
    }
    return {
      selected: next,
      cursorIndex: clickedIndex,
      anchorIndex: anchor,
    };
  }

  if (ctrlOrMetaKey) {
    const next = new Set(currentSelected);
    if (
      next.size === 0 &&
      cursorIndex >= 0 &&
      cursorIndex < len &&
      cursorIndex !== clickedIndex
    ) {
      next.add(orderedUris[cursorIndex]);
    }
    if (next.has(clickedUri)) {
      next.delete(clickedUri);
    } else {
      next.add(clickedUri);
    }
    return {
      selected: next,
      cursorIndex: clickedIndex,
      anchorIndex: clickedIndex,
    };
  }

  return {
    selected: new Set<string>(),
    cursorIndex: clickedIndex,
    anchorIndex: clickedIndex,
  };
}

/**
 * Shift + ArrowUp / ArrowDown range selection (Explorer + Finder + Total Commander).
 */
export function applyShiftArrowSelection(args: {
  orderedUris: string[];
  cursorIndex: number;
  anchorIndex: number | null;
  delta: number;
}): PaneSelectionState {
  const { orderedUris, cursorIndex, anchorIndex, delta } = args;
  const len = orderedUris.length;
  if (len === 0) {
    return { selected: new Set(), cursorIndex: 0, anchorIndex: 0 };
  }
  const cur = Math.max(0, Math.min(len - 1, cursorIndex));
  const anchor =
    anchorIndex !== null && anchorIndex >= 0 && anchorIndex < len
      ? anchorIndex
      : cur;
  const nextCursor = Math.max(0, Math.min(len - 1, cur + delta));
  const start = Math.min(anchor, nextCursor);
  const end = Math.max(anchor, nextCursor);
  const next = new Set<string>();
  for (let i = start; i <= end; i += 1) {
    next.add(orderedUris[i]);
  }
  return {
    selected: next,
    cursorIndex: nextCursor,
    anchorIndex: anchor,
  };
}

/**
 * Total Commander Insert / Space selection toggle with cursor advance.
 */
export function applyInsertSpaceToggle(args: {
  orderedUris: string[];
  currentSelected: Set<string>;
  cursorIndex: number;
}): PaneSelectionState {
  const { orderedUris, currentSelected, cursorIndex } = args;
  const len = orderedUris.length;
  if (len === 0) {
    return { selected: new Set(currentSelected), cursorIndex: 0, anchorIndex: 0 };
  }
  const cur = Math.max(0, Math.min(len - 1, cursorIndex));
  const next = new Set(currentSelected);
  const uri = orderedUris[cur];
  if (next.has(uri)) {
    next.delete(uri);
  } else {
    next.add(uri);
  }
  const nextCursor = Math.min(cur + 1, len - 1);
  return {
    selected: next,
    cursorIndex: nextCursor,
    anchorIndex: cur,
  };
}
