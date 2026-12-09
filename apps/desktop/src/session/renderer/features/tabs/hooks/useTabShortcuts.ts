import { aModalIsOpen } from '@renderer/lib/modal/modal-open';
import { useCommandDocument, useCommandProvider } from '@renderer/lib/commands/use-command-provider';

/**
 * Minimal interface required for tab navigation shortcuts.
 * Both PaneStore and EditorViewStore satisfy this shape.
 */
interface TabNavigationProvider {
  setNextTabActive: () => void;
  setPreviousTabActive: () => void;
  setTabActiveIndex: (index: number) => void;
  /** Returns false when there was no tab to close or the caller yields on an immediate veto. */
  closeActiveTab: (yieldOnVeto?: boolean) => boolean | void;
  reopenClosedTab?: () => void;
  /** Triggers inline rename of the active tab. Returns true when handled. */
  renameActiveTab?: () => boolean;
}

interface UseTabShortcutsOptions {
  /**
   * When false, all tab shortcuts are disabled. Use this to scope shortcuts
   * to a specific panel so they only fire when that panel is focused.
   * Defaults to true (always enabled when store is present).
   */
  focused?: boolean;
}

/** The focused pane owns both palette actions and their configurable keys. */
export function useTabShortcuts(store: TabNavigationProvider | undefined, options?: UseTabShortcutsOptions): void {
  const enabled = !!store && (options?.focused ?? true);
  const yieldOnVeto = useCommandDocument() !== globalThis.document;
  useCommandProvider({
    scopeId: 'session-sub',
    getCommands: () => !enabled || !store ? [] : [
      { id: 'session.tabNext', execute: () => store.setNextTabActive() },
      { id: 'session.tabPrev', execute: () => store.setPreviousTabActive() },
      // A modal over the pane owns ⌘W (app.closeWindow closes it): the tab behind it stays.
      { id: 'session.tabClose', execute: () => !aModalIsOpen() && store.closeActiveTab(yieldOnVeto) !== false },
      { id: 'session.tabReopen', execute: () => { store.reopenClosedTab?.(); } },
      { id: 'session.tabRename', enabled: !!store.renameActiveTab, execute: () => { store.renameActiveTab?.(); } },
      ...([1, 2, 3, 4, 5, 6, 7, 8, 9] as const).map((n) => ({
        id: `session.tab${n}` as const, execute: () => store.setTabActiveIndex(n - 1),
      })),
    ],
  });
}
