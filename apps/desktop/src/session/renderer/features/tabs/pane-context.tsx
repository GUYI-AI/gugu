import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { SurfaceShownContext } from '@/lib/retainedSurface';
import { useScreenBlock } from '@renderer/app/screen-block-context';
import { useTabShortcuts } from './hooks/useTabShortcuts';
import type { Pane } from './pane-layout-store';
import type { PaneStore } from './pane-store';

export interface PaneContextValue {
  paneId: string;
  pane: PaneStore;
  /** True when this pane is the focused pane in the main region. */
  isFocusedPane: boolean;
}

export const PaneContext = createContext<PaneContextValue | null>(null);

/**
 * Returns the per-pane PaneStore and paneId for the enclosing pane.
 * Must be used inside a PaneProvider (i.e. within SplitPaneLayout).
 */
export function usePaneContext(): PaneContextValue {
  const ctx = useContext(PaneContext);
  if (!ctx) {
    throw new Error('usePaneContext must be used within a PaneProvider');
  }
  return ctx;
}

interface PaneProviderProps {
  group: Pane;
  isFocusedPane: boolean;
  /** The strip drawn above a pair: the pane's page provider already answers its tab shortcuts. */
  passive?: boolean;
  children?: ReactNode;
}

/**
 * Wraps a single pane with its PaneContext value.
 * Callers (e.g. SplitPaneLayout) are responsible for composing EditorProvider
 * around the pane content outside this component.
 */
export function PaneProvider({
  group,
  isFocusedPane,
  passive,
  children,
}: PaneProviderProps) {
  // The tab shortcuts listen on the document, so a retained page that is not on screen must not count
  // as focused — ⌘W would otherwise close the active tab of every retained page at once. With several
  // blocks on the screen (#7052) only the block looked at answers them.
  const shown = useContext(SurfaceShownContext);
  const { focused: blockFocused } = useScreenBlock();
  const focused = isFocusedPane && shown && blockFocused;
  useTabShortcuts(group.pane, { focused: focused && !passive });

  return <PaneValueProvider paneId={group.paneId} pane={group.pane} isFocusedPane={focused}>{children}</PaneValueProvider>;
}

/**
 * The one way to provide a pane's context: the value keeps its identity while the three inputs do. Every consumer
 * re-renders when the value changes — each message's Markdown reads the pane for its web links — and the hosts that
 * provide it (a pane, a chat portaled into one, a tab strip) re-render constantly. A fresh object per render
 * re-rendered every mounted message on each message that arrived.
 */
export function PaneValueProvider({ paneId, pane, isFocusedPane, children }: PaneContextValue & { children?: ReactNode }) {
  const value = useMemo<PaneContextValue>(() => ({ paneId, pane, isFocusedPane }), [paneId, pane, isFocusedPane]);
  return <PaneContext.Provider value={value}>{children}</PaneContext.Provider>;
}
