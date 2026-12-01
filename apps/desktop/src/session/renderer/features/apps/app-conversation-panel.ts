import { useSyncExternalStore } from 'react';
import { readInterface, takeLegacyLocalStorage, writeInterface } from '@/lib/viewStateTable';

/**
 * #1925 Whether an App's panel beside its bound conversation is collapsed: per App, kept on this computer, and changed by
 * the frame's buttons or the App's own
 * `gugu.bindings.setPanel` (host action `conversationPanel`, main having checked the page is drawn there).
 */
const panelKey = (extensionId: string) => `gugu.app.${extensionId}.panel`;
const collapsedNow = new Map<string, boolean>();
const listeners = new Set<() => void>();

// View state of the device (lib/viewStateTable): an App's panel. Kept in localStorage before; moved over once.
takeLegacyLocalStorage(
  (key) => /^gugu\.app\..+\.panel$/.test(key),
  (key, raw) => writeInterface(key, raw || undefined),
);

function stored(extensionId: string): boolean {
  return readInterface<string>(panelKey(extensionId)) === 'closed';
}

export function appConversationPanelCollapsed(extensionId: string): boolean {
  let collapsed = collapsedNow.get(extensionId);
  if (collapsed === undefined) {
    collapsed = stored(extensionId);
    collapsedNow.set(extensionId, collapsed);
  }
  return collapsed;
}

export function setAppConversationPanelCollapsed(extensionId: string, collapsed: boolean): void {
  if (appConversationPanelCollapsed(extensionId) === collapsed) return;
  collapsedNow.set(extensionId, collapsed);
  writeInterface(panelKey(extensionId), collapsed ? 'closed' : 'open');
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useAppConversationPanelCollapsed(extensionId: string): boolean {
  return useSyncExternalStore(subscribe, () => appConversationPanelCollapsed(extensionId));
}
