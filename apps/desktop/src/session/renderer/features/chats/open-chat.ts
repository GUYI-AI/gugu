import { isScreenView, navigateToGroupRoot, showBesideOnScreen, showInWindow, showOnScreen } from '@renderer/app/screen-layout-actions';
import { placeWindowId } from '@renderer/app/aux-windows';
import { appState } from '@renderer/lib/stores/app-state-ref';
import { contentKey, screenLayout, type ScreenBlockContent } from '@renderer/app/screen-layout';
import { openOwnedAgentEntry } from '@/lib/ownedAgentConversation';
import { requestComposerEntryFocus } from '@/lib/composerEntryFocus';

/**
 * 壳要打开一条对话(侧栏「对话」里点一行、通知、链接、「发消息」……,gugu-dev#181):对话是这屏的一块。
 * ⌘ 点只在看这屏时才拼到旁边(同会话行、项目行)。
 */
export function openChatOnScreen(chatId: string, beside: boolean, purpose?: 'resource', within = false, place?: string): void {
  // `place`: where it was opened from. A window's column (home-column @@@window-home): that window shows it (@@@open-in-place).
  const windowId = placeWindowId(place);
  if (windowId) return showInWindow(windowId, { kind: 'chat', chatId });
  // `within`: opened from inside the screen (a profile card's 「发消息」): it stays that screen's entry's (screen-layout `entry`).
  if (within) return screenLayout.withinEntry(() => openChatOnScreen(chatId, beside, purpose));
  if (openOwnedAgentEntry(chatId, undefined, undefined, undefined, purpose, beside ? 'beside' : undefined)) return;
  const content: ScreenBlockContent = { kind: 'chat', chatId };
  (beside && isScreenView(appState.navigation.currentViewId) ? showBesideOnScreen : showOnScreen)(content);
  requestComposerEntryFocus(purpose ? null : 'chat:' + chatId);
}

/**
 * The row of the conversation already open, clicked again. The screen's own conversation is back to itself, its timeline,
 * as with the group head (screen-layout `show`: the row of the screen you are in). A topic's screen belongs to its
 * group, so a topic just opens as usual.
 */
export function returnToChatOnScreen(chatId: string): void {
  if (contentKey({ kind: 'chat', chatId }) === screenLayout.currentEntry) return navigateToGroupRoot(chatId);
  openChatOnScreen(chatId, false);
}
