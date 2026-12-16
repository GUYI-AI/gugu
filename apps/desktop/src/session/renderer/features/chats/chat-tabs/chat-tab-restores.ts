import { log } from '@renderer/utils/logger';
import { groupPageSlot, panelItemKey, type PanelItem } from './chat-panel-item';

/** What closing a tab hands back to whoever opened it (a link's message, a topic's attachment): kept with the window, not the tab. */
const restores = new Map<string, () => void>();
const restoreKey = (chatId: string, item: PanelItem) => `${chatId}\0${panelItemKey(item)}`;

/** Kept for the tab the item opens in; the tab's dispose releases it (releaseRestore) if closing did not hand it back. */
export function keepRestore(chatId: string, item: PanelItem, restore: () => void): void {
  restores.set(restoreKey(chatId, item), restore);
}

export function releaseRestore(chatId: string, item: PanelItem): void {
  restores.delete(restoreKey(chatId, item));
}

/** Restores held now (registry check: back to what it was once their tabs are gone). */
export function heldRestoreCount(): number {
  return restores.size + closing.size;
}

// Capture the visible page at the close request. A moving pane keeps the tab until it lands.
const closing = new Map<string, () => void>();

export function stageTabRestore(chatId: string, tabId: string, item: PanelItem): void {
  const key = restoreKey(chatId, item);
  const restore = restores.get(key);
  if (!restore) return;
  restores.delete(key);
  closing.set(groupPageSlot(chatId, tabId), restore);
}

export function restoreClosedTab(slot: string): void {
  const restore = closing.get(slot);
  if (!restore) return;
  closing.delete(slot);
  // A caller's error must not interrupt the engine's remaining pane cleanup.
  try { restore(); } catch (error) { log.error('Could not restore the chat after closing a tab', error); }
}
