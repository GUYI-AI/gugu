/**
 * 壳请会话页做事的那座桥(gugu-dev#181):壳要打开一条对话,对话是会话页这屏的一块,摆不摆、摆在哪由这一页定。
 * (#7167 曾经还经它请会话页换「编程 / 通用」展示;那个手动切换已删,展示跟设置 → 通用的「终端」开关走。)
 *
 * 两棵 React 树在同一文档里、各有一份 module graph,出口沿用既有做法:一个 window 全局对象
 * (同 session-startup-failures)。读端在 apps/desktop/src/lib/sessionpageViewRequestBridge.ts,
 * 类型只从这里 type-import。
 */
export const SESSION_VIEW_REQUEST_BRIDGE_KEY = '__GUGU_SESSIONPAGE_VIEW_REQUESTS__';

export interface SessionViewRequestBridge {
  /**
   * gugu-dev#181 壳要打开一条对话(侧栏「对话」里点一行、通知、链接……):对话是会话页这屏的一块,
   * 摆不摆、摆在哪由这一页定。`beside` = ⌘ 点,并排放在正看着那块右边。
   */
  /** Resource requests follow the same conversation destination and are hosted beside the owned session. */
  /** `within`: opened from inside the screen (a profile card's 「发消息」), so it stays that screen's entry's. */
  openChat(chatId: string, beside: boolean, purpose?: 'resource', within?: boolean): void;
  /** Contacts 「详情」: the 详情 tab beside this conversation, once it is up. */
  openDetails?(target: { projectId: string; sessionId: string }): void;
  /** The row of the conversation already open was clicked again: back to the conversation itself, its timeline. */
  returnToChat(chatId: string): void;
  /** The conversation the person is in: the pop-out asked from, else the screen's focused block (null: not a conversation). */
  focusedChat?(): string | null;
  openChatResource?(target: { projectId: string; sessionId: string; chatId: string; sourceTabId: string }): Promise<void>;
  /** A double-click on a conversation's row (group, topic, person): it opens in a window of its own. */
  openChatInWindow?(chatId: string, fromWindowId?: string): void;
  /** A topic column in a pop-out opens inside its own window, preserving the main screen. */
  openChatWithinWindow?(windowId: string, chatId: string): void;
  windowChatId?(windowId: string): string | null;
  subscribeWindowContent?(windowId: string, listener: () => void): () => void;
  /**
   * The image viewer in a window of its own (screen-layout-actions openImageWindow): the same pop-out windows as a
   * conversation's. One for the app: open again = the same window, resized, raised.
   */
  openImageWindow?(spec: { title: string; bounds: { width: number; height: number; left?: number; top?: number }; onClosed: () => void }): Promise<{ win: Window; drawn: () => void; close: () => Promise<void> }>;
  /** Desktop group-name entry: preserve the group and let the session page own the single auxiliary pane. */
  openGroupChat?(sourceChatId: string, chatId: string): void;
  prepareGroupSession?(sourceChatId: string, target: { projectId: string; sessionId: string }): import('@renderer/features/chats/group-participant-requests').GroupParticipantRequest;
  /** #2548 取消固定到左侧栏 from a pinned agent's row in the one list: the session is this page's to write. */
  unpinFromSidebar?(sessionId: string): void;
  /** #2548 a pinned agent's row in the one list: open the group / project it lives in, the agent selected in its column. */
  openSidebarPin?(sessionId: string, homeChatId: string): void;
  /** 取消并排 from a row the shell draws: the block holding `key` (a blockKey, screen-layout `splitKeys`) leaves the split screen. */
  leaveSplit?(key: string): void;
}

/** 装到宿主文档的 window 上,让 gugu 那棵树读得到。幂等。打开对话那一下由入口接到这屏上(这里不认这屏)。 */
export function installSessionViewRequestBridge(target: Window, open: SessionViewRequestBridge): void {
  const bridge: SessionViewRequestBridge = { ...open };
  (target as unknown as Record<string, unknown>)[SESSION_VIEW_REQUEST_BRIDGE_KEY] = bridge;
}
