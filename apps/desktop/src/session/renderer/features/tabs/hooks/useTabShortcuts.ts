import { aModalIsOpen } from '@renderer/lib/modal/modal-open';
import { useCommandProvider } from '@renderer/lib/commands/use-command-provider';

/**
 * Minimal interface required for tab navigation shortcuts.
 * Both PaneStore and EditorViewStore satisfy this shape.
 */
interface TabNavigationProvider {
  setNextTabActive: () => void;
  setPreviousTabActive: () => void;
  readonly activeTabId: string | undefined;
  readonly activeTabFixed: boolean;
  closeActiveTab: () => void;
  reopenClosedTab?: () => void;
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
  useCommandProvider({
    scopeId: 'session-sub',
    getCommands: (doc = document) => !enabled || !store ? [] : [
      { id: 'session.tabNext', execute: () => store.setNextTabActive() },
      { id: 'session.tabPrev', execute: () => store.setPreviousTabActive() },
      // A permanent conversation keeps its main window open. In a pop-out the window owns Close instead.
      { id: 'session.tabClose', enabled: !!store.activeTabId && !aModalIsOpen(doc) && (doc === document || !store.activeTabFixed),
        execute: () => store.closeActiveTab() },
      { id: 'session.tabReopen', execute: () => { store.reopenClosedTab?.(); } },
    ],
  });
}
