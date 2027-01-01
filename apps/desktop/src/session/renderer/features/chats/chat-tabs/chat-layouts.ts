import type { ComputerPaneTab } from '@shared/events/appEvents';
import { UI_EVENTS } from '@/lib/uiEvents';
import { OpenSuperseded } from '@/lib/guguLinks';
import { action, reaction, runInAction } from 'mobx';
import type { MessageItem } from '@gugu/core/shared/types/chat';
import type { PreviewFile } from '@/components/chat/MessageFilePreview';
import type { AppOpenWithDetail } from '@shared/extensions/app-runtime-protocol';
import type { SessionClickPlace } from '@shared/extensions/host-actions';
import { displayNameOf, fileOpenersFor } from '@shared/extensions/file-openers';
import type { ExtensionManifest } from '@shared/extensions/manifest';
import { typedFileName } from '@shared/extensions/app-runtime-protocol';
import type { PaneLayoutStore } from '@renderer/features/tabs/pane-layout-store';
import { browserTabProvider } from '@renderer/features/browser/browser-tab-provider';
import { terminalTabProvider } from '@renderer/features/sessions/terminals/terminal-tab-provider';
import { tabFullscreen } from '@renderer/features/tabs/tab-fullscreen';
import type { TabOpenIntent } from '@shared/view-state';
import type { PaneStore } from '@renderer/features/tabs/pane-store';
import { createTabView } from '@renderer/features/tabs/tab-view-factory';
import { TabViewPersistor } from '@renderer/features/tabs/tab-view-persistor';
import { readChatSummary } from '@/lib/chatSummariesBridge';
import { groupParticipantPanes } from '../group-participant-panes';
import { returnToScreen } from '@renderer/app/screen-layout-actions';
import type { StagedAppTab } from '../../apps/app-agent-stage';
import { groupPageSlot, isWaitingItem, type PanelItem } from './chat-panel-item';
import { keepRestore } from './chat-tab-restores';
import {
  CHAT_INFO_TAB_KIND,
  CHAT_PANEL_TAB_KIND,
  CHAT_TAB_KIND,
  chatInfoTabProvider,
  chatPanelTabProvider,
  chatTabProvider,
  type ChatInfoState,
} from './chat-tab-providers';

/**
 * A chat's strip, on the same engine as a task's (spec session-page「并排」): the chat is its first tab, as a task's
 * conversation is; what opens beside it pairs with it, left or right, above or below; separated, either fills the block.
 */
const chatTabView = createTabView([chatTabProvider, chatPanelTabProvider, chatInfoTabProvider, browserTabProvider, terminalTabProvider] as const, {
  // Kept as a task's tabs are: the `tabs` of the chat's workspace node.
  makePersistor: (ctx) => new TabViewPersistor(['chats', ctx.place?.kind === 'chat' ? ctx.place.chatId : ctx.viewId]),
});

type ChatLayout = PaneLayoutStore<typeof chatTabView.registry>;

const layouts = new Map<string, ChatLayout>();

/**
 * The chat's strip, made the first time anything asks for it (a block draws it, the shell opens something in it) and
 * kept for the window, as before (摩擦单 F29) — and across restarts where the session page has its saved state.
 */
export function chatLayoutOf(chatId: string): ChatLayout {
  const existing = layouts.get(chatId);
  if (existing) return existing;
  const layout = chatTabView.createPaneLayoutStore({ viewId: `chat:${chatId}`, place: { kind: 'chat', chatId } }, {
    isPrimaryChatTab: (entry) => entry.kind === CHAT_TAB_KIND,
  });
  layouts.set(chatId, layout);
  runInAction(() => {
    // The saved strip is in the view state from the first frame, on every shell.
    layout.hydrate();
    if (!chatTabOf(layout)) layout.open(CHAT_TAB_KIND, { chatId }, { from: null, intent: 'newTab' });
    layout.setViewActive(true);
    layout.startPersistence();
  });
  // A page asked for (its tab) while the block has no room to draw it beside the chat: the participant
  // beside the group gives its width back. With room for all of them, nothing leaves.
  reaction(() => layout.focusedPane.resolvedActiveTabId, (tabId) => {
    const kind = tabId ? layout.focusedPane.entries.get(tabId)?.kind : undefined;
    if (!tabId || !kind || kind === CHAT_TAB_KIND || !layout.narrow) return;
    if (groupParticipantPanes.hide(chatId)) returnToScreen();
  });
  return layout;
}

/** The account's page went away: its strips stop saving and close their pages. The account's workspace has them for its return. */
export const forgetChatLayouts = action(function forgetChatLayouts(): void {
  for (const layout of layouts.values()) layout.dispose();
  layouts.clear();
  for (const ask of asks.values()) if ('itemId' in ask) ask.receipt?.reject(new OpenSuperseded());
  asks.clear();
  lastAsked.clear();
});

const paneOf = (layout: ChatLayout): PaneStore => layout.focusedPane;
export function chatTabOf(layout: ChatLayout): string | undefined {
  return layout.primaryChatTabId;
}

export interface ChatPanelTab {
  tabId: string;
  item: PanelItem;
  /** On screen (either half of a pair, or the whole block). */
  shown: boolean;
  /** The one holding focus. */
  focused: boolean;
  /** In a window of its own (its page there is its own, not the main window's layer). */
  inWindow: boolean;
}

/**
 * Every tab of the chat with the pane it is in: its strip's, in strip order, then each one in a window of its own.
 * `shown`: on screen — in front of its pane, and that pane drawn (too narrow for all of them, only the focused one is).
 */
function tabsOf(layout: ChatLayout) {
  return [...layout.groups, ...layout.windowPanes.values()].flatMap(({ pane, paneId }) => {
    const inWindow = layout.windowPanes.has(paneId);
    const visible = inWindow || layout.isPaneShown(paneId);
    return pane.resolvedTabs.map((tab) => ({ tab, pane, inWindow, shown: tab.isActive && visible }));
  });
}

/** The chat's panel tabs, in strip order (one in a window of its own is shown there, and listed last). */
export function panelTabsOf(chatId: string): ChatPanelTab[] {
  return tabsOf(chatLayoutOf(chatId))
    .filter(({ tab }) => tab.kind === CHAT_PANEL_TAB_KIND)
    .map(({ tab, pane, inWindow, shown }) => ({ tabId: tab.tabId, item: pane.entries.get(tab.tabId)!.state as PanelItem, shown, focused: tab.isFocused ?? tab.isActive, inWindow }));
}

/** Resolve a guest's host-stamped slot by exact identity among already-open contexts. */
export function chatPageOrigin(slot: string): { chatId: string; tabId: string; pane: PaneStore } | null {
  for (const [chatId, layout] of layouts) {
    for (const { tab, pane } of tabsOf(layout)) {
      if (tab.kind !== CHAT_PANEL_TAB_KIND) continue;
      // The desktop stamps the tab; the phone stamps its current history page (older frames stay mounted).
      if (groupPageSlot(chatId, tab.tabId) === slot || groupPageSlot(chatId, tab.tabId, pane.navigationOf(tab.tabId)?.index ?? 0) === slot) {
        return { chatId, tabId: tab.tabId, pane };
      }
    }
  }
  return null;
}

export const panelTabOf = (chatId: string, tabId: string): ChatPanelTab | null => panelTabsOf(chatId).find((tab) => tab.tabId === tabId) ?? null;

/** The chat's strip and where a tab of it is: its strip, or the window it is in. */
function paneHolding(layout: ChatLayout, tabId: string): PaneStore | null {
  return tabsOf(layout).find(({ tab }) => tab.tabId === tabId)?.pane ?? null;
}

/** The panel tab shown on screen that holds focus, else the first one shown; null: only the chat is up. */
export function shownPanelTab(chatId: string): ChatPanelTab | null {
  const shown = panelTabsOf(chatId).filter((tab) => tab.shown);
  return shown.find((tab) => tab.focused) ?? shown[0] ?? null;
}

/** Whether only the chat is on screen: nothing beside it. */
export function chatAlone(chatId: string): boolean {
  return !panelTabsOf(chatId).some((tab) => tab.shown);
}

/** Whether the chat's own tab is on screen (not behind another tab of its strip). */
export function chatTabShown(chatId: string): boolean {
  const layout = chatLayoutOf(chatId);
  const chatTab = chatTabOf(layout);
  return tabsOf(layout).some(({ tab, shown }) => tab.tabId === chatTab && shown);
}

/** The tab holding focus — on the phone and in a window without a strip, the one page shown. */
export function focusedChatTab(chatId: string): { tabId: string; kind: 'chat' | 'panel' | 'info' } | null {
  const pane = paneOf(chatLayoutOf(chatId));
  const tabId = pane.resolvedActiveTabId;
  const kind = tabId ? pane.entries.get(tabId)?.kind : undefined;
  if (!tabId || !kind) return null;
  return { tabId, kind: kind === CHAT_PANEL_TAB_KIND ? 'panel' : kind === CHAT_INFO_TAB_KIND ? 'info' : 'chat' };
}

/** The page's actual navigation host, also for phone frames and guest open requests. */
export function chatPaneOf(chatId: string, tabId: string): PaneStore | null {
  return paneHolding(chatLayoutOf(chatId), tabId);
}

export const openPanelItem = action(function openPanelItem(
  chatId: string,
  item: PanelItem,
  opts?: { from?: string; restore?: () => void; intent?: TabOpenIntent; wait?: string; viewState?: Record<string, unknown> },
): string | undefined {
  const layout = chatLayoutOf(chatId);
  if (opts?.restore) keepRestore(chatId, item, opts.restore);
  // A waiting page becomes what was asked, in place: the one this open put up (`wait`); else, for a waiting page asked
  // again, the chat's waiting page (the later ask takes it over); else the one waiting for this same file.
  const waiting = panelTabsOf(chatId).find((tab) => isWaitingItem(tab.item)
    && (opts?.wait ? tab.item.waitId === opts.wait : isWaitingItem(item) || tab.item.itemId === item.itemId));
  if (waiting) {
    replacePanelItem(chatId, waiting.tabId, item);
    return waiting.tabId;
  }
  // Its waiting page is behind or ahead in a tab's history: the person went back from it.
  if (opts?.wait && waitingTabOf(chatId, opts.wait)) throw new OpenSuperseded();
  return layout.open(CHAT_PANEL_TAB_KIND, item, { from: opts?.from ?? chatTabOf(layout) ?? null, intent: opts?.intent ?? 'navigate', ...(opts?.viewState ? { viewState: opts.viewState } : {}) });
});

/** The page on screen in a tab, taken over in place (an App installed for its file, a waiting page answered). */
export const replacePanelItem = action(function replacePanelItem(chatId: string, tabId: string, item: PanelItem): void {
  paneHolding(chatLayoutOf(chatId), tabId)?.replaceCurrentPage(tabId, item);
});

/** The tab whose history holds this waiting page. */
function waitingTabOf(chatId: string, waitId: string): string | undefined {
  return panelTabsOf(chatId).find((tab) => chatPaneOf(chatId, tab.tabId)?.navigationOf(tab.tabId)?.pages.some((page) => (page.state as PanelItem | undefined)?.waitId === waitId))?.tabId;
}

/** Leave a tab (its ×, the page's 「返回」, its App quit): to its 上一页 if open, else the engine's neighbour; the chat stays. */
export const closeChatTab = action(function closeChatTab(chatId: string, tabId: string): void {
  paneHolding(chatLayoutOf(chatId), tabId)?.requestCloseTab(tabId);
});

/** A tab clicked or asked for: it is the one shown (beside the chat when the two are a pair). */
export const showChatTab = action(function showChatTab(chatId: string, tabId: string): void {
  const layout = chatLayoutOf(chatId);
  paneHolding(layout, tabId)?.setActiveTab(tabId);
});

/** Show only the chat (its tab clicked from the shell: a message to reveal, the phone's way back). */
export const showChatOnly = action(function showChatOnly(chatId: string): void {
  const layout = chatLayoutOf(chatId);
  const chatTab = chatTabOf(layout);
  if (chatTab) showChatTab(chatId, chatTab);
});

/** A message jump makes its conversation visible without discarding the tool group. */
export const revealChatWorkspaceMessage = action(function revealChatWorkspaceMessage(chatId: string): void {
  const layout = layouts.get(chatId);
  if (layout?.chatWorkspaceMode === 'full') showChatOnly(chatId);
});

/** Fullscreen changes only visibility. It never dismantles the pair or its history. */
export const setPanelFull = action(function setPanelFull(chatId: string, tabId: string, full: boolean): void {
  const layout = chatLayoutOf(chatId);
  const pane = paneHolding(layout, tabId);
  if (!pane || panelFull(chatId, tabId) === full) return;
  if (layout.chatWorkspacePanes?.tools?.pane === pane) {
    if (layout.chatWorkspaceMode === 'hidden') return;
    if (full) pane.setActiveTab(tabId);
    layout.setChatToolLayout(full ? 'full' : 'split');
    return;
  }
  pane.setActiveTab(tabId);
  tabFullscreen.toggle(pane, tabId);
});

export function panelFull(chatId: string, tabId: string): boolean {
  const layout = chatLayoutOf(chatId);
  const pane = paneHolding(layout, tabId);
  if (pane && layout.chatWorkspacePanes?.tools?.pane === pane) {
    return layout.chatWorkspaceMode === 'full' && pane.resolvedActiveTabId === tabId;
  }
  return !!pane && tabFullscreen.isOn(pane, tabId);
}

/** The chat's info tab (members, announcement, settings), and whether it is on screen. */
export function infoTabOf(chatId: string): { tabId: string; info: ChatInfoState; shown: boolean } | null {
  const found = tabsOf(chatLayoutOf(chatId)).find(({ tab }) => tab.kind === CHAT_INFO_TAB_KIND);
  return found ? { tabId: found.tab.tabId, info: found.pane.entries.get(found.tab.tabId)!.state as ChatInfoState, shown: found.shown } : null;
}

/**
 * The chat's info beside it (its members' button, its tab's menu, a command): open already, it comes forward — at `page`
 * when one is asked for, else as it is.
 */
export const openInfoTab = action(function openInfoTab(chatId: string, page?: ChatInfoState['page']): void {
  const open = infoTabOf(chatId);
  const group = readChatSummary(chatId)?.kind === 'group';
  const layout = chatLayoutOf(chatId);
  const info = page || !open ? { group, page, at: Date.now() } : open.info;
  // One info tab: asked for another page, that tab goes there (its history keeps the one before).
  if (open && info !== open.info) paneHolding(layout, open.tabId)?.navigate(open.tabId, CHAT_INFO_TAB_KIND, info);
  layout.open(CHAT_INFO_TAB_KIND, info, { from: chatTabOf(layout) ?? null, intent: 'navigate' });
});

/** The info tab leaves the strip (its members' button pressed again). */
export const closeInfoTab = action(function closeInfoTab(chatId: string): void {
  const tab = infoTabOf(chatId);
  if (tab) paneHolding(chatLayoutOf(chatId), tab.tabId)?.closeTab(tab.tabId);
});

/** Collapse the tool pane with Details, keeping any other file or app tabs available. */
export const toggleRoomDetails = action(function toggleRoomDetails(chatId: string): void {
  const layout = chatLayoutOf(chatId);
  if (layout.chatWorkspaceMode !== 'hidden' && infoTabOf(chatId)?.shown) {
    closeInfoTab(chatId);
    layout.setChatToolLayout('hidden');
  } else {
    openInfoTab(chatId, 'main');
  }
});

/** Every group file open in a tab, in any chat: the folder's revisions read their names. */
export function openFileIds(): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const layout of layouts.values()) {
    for (const { pane, tab } of tabsOf(layout)) {
      const entry = pane.entries.get(tab.tabId);
      if (entry?.kind !== CHAT_PANEL_TAB_KIND) continue;
      const itemId = (entry.state as PanelItem).itemId;
      if (itemId) ids.add(itemId);
    }
  }
  return ids;
}

/** Fresh file metadata changes a tab's name, not its page, selection or place in the strip. */
export const updateFileNames = action(function updateFileNames(
  files: readonly { id: string; filename: string; content_type: string | null }[],
  installed: readonly ExtensionManifest[],
): void {
  const names = new Map(files.map((file) => [file.id, file]));
  // A topic and its source chat can both have the same shared-folder file open.
  for (const layout of layouts.values()) {
    for (const { pane, tab } of tabsOf(layout)) {
      const entry = pane.entries.get(tab.tabId);
      if (entry?.kind !== CHAT_PANEL_TAB_KIND) continue;
      const item = entry.state as PanelItem;
      const file = item.itemId ? names.get(item.itemId) : undefined;
      if (!file || item.fileName === file.filename) continue;
      const typedName = typedFileName({ name: file.filename, contentType: file.content_type });
      const claim = fileOpenersFor(typedName, installed, 'chat').find((candidate) => candidate.tabKind === item.kind);
      entry.state = { ...item, title: claim ? displayNameOf(file.filename, claim.suffix) : file.filename, fileName: file.filename, typedName };
    }
  }
});

/**
 * What a chat is asked to open — every way in, one channel: an App (`app`: its own page, or the file it names in the
 * chat, `chatFile`), or a file of the chat and the place a pill points at (`opener`: `files.openWith`, whose host
 * already said who opens it, or among which the person picks; `fromPage`: a page beside the chat asked).
 */
export type ChatFileOpenReceipt = { resolve(): void; reject(error: unknown): void };
export type ChatOpenAsk =
  | { app: string; tab?: string; from?: string }
  | { itemId: string; at?: Record<string, string>; opener: AppOpenWithDetail; message?: MessageItem; restore?: () => void; from?: string; receipt?: ChatFileOpenReceipt; asked?: SessionClickPlace }
  | MessageFileAsk
  | { waiting: FileWait & { waitId: string } };
/** A file as its message holds it, for the host's preview: one with no folder item (a whisper's), or whose opener could not be asked offline. */
type MessageFileAsk = { preview: PreviewFile; message?: MessageItem; asked?: SessionClickPlace };
type FileWait = { itemId: string; fileName?: string; message?: MessageItem; from?: string; intent?: TabOpenIntent };

const asks = new Map<string, ChatOpenAsk>();
/**
 * The order the person asked chats for things in (#7257), across every way in: it answers one question — while a link
 * waited on its host, did the person ask this chat for something else (`askedSince`)? Marked only where a person asks:
 * `askChat`, and a chat's opener opening a file directly (`openWith`, an App's list). Not a panel's own count: a chat's
 * opener mounting or going away is no ask, and its own pending results it orders itself (`useChatOpener`'s `asking`).
 */
let asksMade = 0;
const lastAsked = new Map<string, number>();
export const asksSoFar = (): number => asksMade;
export function noteAsk(chatId: string): number { lastAsked.set(chatId, ++asksMade); return asksMade; }
export const askedSince = (chatId: string, mark: number): boolean => (lastAsked.get(chatId) ?? 0) > mark;
/**
 * Something asked of a chat (a link, a card, an App, a page's `files.openWith`): the chat answers it when it is on
 * screen — what opens it is found by the shell (its Apps, its prompts), asked while the chat may not be drawn yet.
 */
export function askChat(chatId: string, what: ChatOpenAsk): void {
  const previous = asks.get(chatId);
  if (previous && 'itemId' in previous) previous.receipt?.reject(new OpenSuperseded());
  noteAsk(chatId);
  asks.set(chatId, what);
}
/** Links acknowledge the consumer's result, rather than merely putting an item in its mailbox. */
export function askChatFile(chatId: string, what: Omit<Extract<ChatOpenAsk, { itemId: string }>, 'receipt'>): Promise<void> {
  return new Promise((resolve, reject) => {
    askChat(chatId, { ...what, receipt: { resolve, reject } });
    window.dispatchEvent(new CustomEvent(UI_EVENTS.chatAsked, { detail: { chatId } }));
  });
}
/** The host's preview of a message's file, asked of the chat (`asked`: of the session page it was clicked on). */
export function askMessageFile(chatId: string, what: MessageFileAsk): void {
  askChat(chatId, what);
  window.dispatchEvent(new CustomEvent(UI_EVENTS.chatAsked, { detail: { chatId } }));
}
/** A file asked for before its host answered: its waiting page asked of the chat (`waitingItem`); the open's id returned. */
export function beginWait(chatId: string, file: FileWait): string {
  const waitId = crypto.randomUUID();
  askChat(chatId, { waiting: { ...file, waitId } });
  window.dispatchEvent(new CustomEvent(UI_EVENTS.chatAsked, { detail: { chatId } }));
  return waitId;
}

/** The open is over: its waiting page, if it did not become the file, goes (from the mailbox, or from its tab's history). */
export const endWait = action(function endWait(chatId: string, waitId: string): void {
  const pending = asks.get(chatId);
  if (pending && 'waiting' in pending && pending.waiting.waitId === waitId) asks.delete(chatId);
  const tabId = waitingTabOf(chatId, waitId);
  if (tabId && chatPaneOf(chatId, tabId)?.discardPage(tabId, (state) => (state as PanelItem | undefined)?.waitId === waitId) === 'alone') closeChatTab(chatId, tabId);
});

/** What was asked of this chat, once: taken by the chat that answers it. */
/** What a chat was asked, left in place: its openers decide whose it is before one takes it (`useChatOpener`). */
export function peekChatAsk(chatId: string | null | undefined): ChatOpenAsk | null {
  return chatId ? asks.get(chatId) ?? null : null;
}
/** A file asked on a session page (`SessionClickPlace`): only that page's host of the chat opens it. */
export function askedOnSessionPage(ask: ChatOpenAsk): SessionClickPlace | undefined {
  return 'asked' in ask ? ask.asked : undefined;
}
export function takeChatAsk(chatId: string | null | undefined): ChatOpenAsk | null {
  if (!chatId) return null;
  const what = asks.get(chatId) ?? null;
  asks.delete(chatId);
  return what;
}

/** Existing layouts only; browsing the internal directory never opens a conversation. */
export function computerChatTabs(chatIds: readonly string[]): (ComputerPaneTab & { pane: Pick<PaneStore, 'requestCloseTabs'>; app?: StagedAppTab })[] {
  return chatIds.flatMap(chatId => {
    const layout = layouts.get(chatId);
    if (!layout) return [];
    // A pane whose last tab closed still holds it while it moves off the screen.
    const leaving = layout.groups.find(({ paneId }) => paneId === layout.closingPaneId)?.pane;
    return tabsOf(layout).flatMap(({ tab, pane }): ReturnType<typeof computerChatTabs> => {
      const entry = pane.entries.get(tab.tabId);
      if (!entry || pane === leaving) return [];
      const base = { pane, scope: 'chat' as const, scopeId: chatId, tabId: tab.tabId };
      if (tab.kind === 'browser') {
        const state = entry.state as { browserId?: string; session?: { title?: string; currentUrl?: string } };
        return [{ ...base, kind: 'browser', title: state.session?.title || state.session?.currentUrl || 'Browser', browserId: state.browserId }];
      }
      if (tab.kind !== CHAT_PANEL_TAB_KIND) return [];
      const item = entry.state as PanelItem;
      const slot = groupPageSlot(chatId, tab.tabId);
      return [{ ...base, title: item.title || item.kind || '', kind: item.kind ? 'app' : 'file', slot, ...(item.kind ? { app: { tabKind: item.kind, slot, chatId, itemId: item.itemId } } : {}) }];
    });
  });
}
