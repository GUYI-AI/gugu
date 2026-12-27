import { isScreenView, navigateToGroupRoot, showBesideOnScreen, showOnScreen } from '@renderer/app/screen-layout-actions';
import { appState } from '@renderer/lib/stores/app-state-ref';
import { contentKey, screenLayout, type ScreenBlockContent } from '@renderer/app/screen-layout';
import { openOwnedAgentEntry } from '@/lib/ownedAgentConversation';
import { requestComposerEntryFocus } from '@/lib/composerEntryFocus';

/**
 * 壳要打开一条对话(侧栏「对话」里点一行、通知、链接、「发消息」……,gugu-dev#181):对话是这屏的一块。
 * ⌘ 点只在看这屏时才拼到旁边(同会话行、项目行)。
 */
export function openChatOnScreen(chatId: string, beside: boolean, purpose?: 'resource', within = false, by: 'navigate' | 'navigateTransient' = 'navigate'): void {
  // `within`: opened from inside the screen (a profile card's 「发消息」): it stays that screen's entry's (screen-layout `entry`).
  if (within) return screenLayout.withinEntry(() => openChatOnScreen(chatId, beside, purpose, false, by));
  if (openOwnedAgentEntry(chatId, undefined, undefined, undefined, purpose, beside ? 'beside' : undefined)) return;
  const content: ScreenBlockContent = { kind: 'chat', chatId };
  if (beside && isScreenView(appState.navigation.currentViewId)) showBesideOnScreen(content);
  else showOnScreen(content, by);
  // A group reopens on what was left open in it, so the keyboard goes to that one's message box.
  const left = screenLayout.currentEntry === contentKey(content) ? screenLayout.focusedSession : undefined;
  requestComposerEntryFocus(purpose ? null : left ? 'session:' + left.sessionId : 'chat:' + chatId);
}

/**
 * The row of the conversation already open, clicked again. The screen's own conversation is back to itself, its timeline,
 * as with the group head (screen-layout `show`: the row of the screen you are in). A topic's screen belongs to its
 * group, so a topic just opens as usual.
 */
export function returnToChatOnScreen(chatId: string): void {
  if (contentKey({ kind: 'chat', chatId }) !== screenLayout.currentEntry) return openChatOnScreen(chatId, false);
  navigateToGroupRoot(chatId);
  requestComposerEntryFocus('chat:' + chatId);
}
