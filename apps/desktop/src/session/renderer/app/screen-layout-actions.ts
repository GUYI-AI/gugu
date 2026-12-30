import { comparer, observable, reaction, runInAction, when } from 'mobx';
import { onViewStateAccount, takeLegacyLocalStorageForAccount } from '@/lib/viewStateTable';
import { readWorkspace, writeWorkspace } from '@/lib/workspace/workspace';
import { appPlacementStore } from '@renderer/features/apps/app-placement-store';
import type { PaneEdge } from '@renderer/features/tabs/pane-layout-tree';
import { toast } from '@renderer/lib/hooks/use-toast';
import { appState, sidebarStore } from '@renderer/lib/stores/app-state-ref';
import type { HistoryEntry } from '@renderer/lib/stores/navigation-history-store';
import { translateSessionMessage } from '@renderer/localization/locale-store';
import { peekInstalledAppsTracked } from '@renderer/features/apps/installed-apps';
import { getSessionPageStore } from '@renderer/features/sessions/stores/session-selectors';
import { openSessionInSessionWhenReady } from '@renderer/features/sessions/open-session-in-session';
import { cancelComposerVerb, sessionDispatchDraftKey } from '@renderer/features/sessions/composer-verb-tag';
import { MIN_PANE_HEIGHT_PX, MIN_PANE_WIDTH_PX, type PaneLayoutStore } from '@renderer/features/tabs/pane-layout-store';
import { minExtent, paneExtent, removePane } from '@renderer/features/tabs/pane-layout-tree';
import { isBlockWindow, auxWindows, type AuxImageContent, type AuxWindowContent, type AuxWindowBounds, type TabWindowHome } from './aux-windows';
import { readChatSummaries } from '@/lib/chatSummariesBridge';
import { revealWorkspace } from '@/lib/uiEvents';
import { readComposerVerb, setComposerVerb } from '@/lib/composerVerbBridge';
import { subscribeChatRemovals } from '@/lib/chatRemovalBridge';
import { isScreenView } from './screen-views';
import { contentKey, MAX_SCREEN_BLOCKS, screenLayout, type ScreenBlockContent, type ScreenLayoutSnapshot, type ScreenSession, type WindowableContent } from './screen-layout';
import { groupParticipantPanes } from '@renderer/features/chats/group-participant-panes';
import { chatViewOf, homeRoomOfContent, roomListsSession, roomOfEntry } from '@renderer/features/sidebar/inner-sidebar-scope';
import { tabFullscreen } from '@renderer/features/tabs/tab-fullscreen';
import { dropShapeOf, hideDropHighlight, showDropHighlight, type DropShape } from '@renderer/lib/drop-highlight';
import { raiseWindow } from './raise-aux-window';
import { requestDocument } from './aux-layers';

export { isScreenView };

/**
 * 这一屏(screen-layout)和导航之间的那两根线(spec session-page「一屏几块」):
 * 看哪条会话 → 这屏怎么摆;点一块 / 关一块 / 挪一块 → 导航跟到那时正看着的会话。
 * 导航始终指着正看着的会话块,所以命令、快捷键、侧栏高亮照旧只认「当前会话」。
 */

let syncing = false;

/**
 * 这屏怎么摆在这个账号的工作区里(lib/workspace 的 `shell.screen`,画出账号之前就读好了):重启之后几块并排照旧。以前存在 localStorage
 * 里、不分账号,搬一次进这时的账号(上次登录的那个)。
 */
const LEGACY_KEY = 'gugu.screen-layout.v1';
takeLegacyLocalStorageForAccount((key) => key === LEGACY_KEY, (_, raw, account) =>
  writeWorkspace('shell', 'screen', JSON.parse(raw) as ScreenLayoutSnapshot, account));

/** The saved screen of the account (the session page restores it; the host's location repair rewrites its references). */
export function readSavedScreen(): ScreenLayoutSnapshot | null {
  return readWorkspace<ScreenLayoutSnapshot>('shell', 'screen') ?? null;
}

export function writeSavedScreen(snapshot: ScreenLayoutSnapshot | null): void {
  writeWorkspace('shell', 'screen', snapshot ?? undefined);
}

/** The account's saved screen as it is drawn now. */
function savedScreenToDraw(): ScreenLayoutSnapshot | null {
  const snapshot = readSavedScreen();
  if (!snapshot) return null;
  // 一个 App 只有一份:读回来时它已经摆在某条会话里(最后那一下没来得及存这屏),那块不要。收起来的组同理。
  const withoutPlacedApps = <T extends { blocks: ScreenLayoutSnapshot['blocks'] }>(group: T): T => ({
    ...group,
    blocks: Object.fromEntries(
      Object.entries(group.blocks ?? {}).filter(([, block]) => block?.kind !== 'app' || !appPlacementStore.of(block.tabKind))
    ),
  });
  return {
    ...withoutPlacedApps(snapshot),
    parked: Array.isArray(snapshot.parked) ? snapshot.parked.map(withoutPlacedApps) : undefined,
  };
}

function loadScreenLayout(): void {
  const snapshot = savedScreenToDraw();
  if (snapshot) screenLayout.restore(snapshot);
}

/**
 * The blocks standing in their own window (a session, an App, a chat) are in the workspace too (`shell.windows`): after a
 * restart those windows open again. A window that goes is written a moment later, so the quit — which closes every window, the
 * main one last or not — never writes the list empty: the write is still waiting when the page goes.
 * Another account signing in swaps them like the screen: the last account's windows close unwritten and the new account's open.
 */
const blockWindows = (): WindowableContent[] => [...auxWindows.windows.values()].flatMap(({ content }) => (isBlockWindow(content) ? [content] : []));
function keepBlockWindows(): void {
  const open = () => {
    for (const content of readWorkspace<WindowableContent[]>('shell', 'windows') ?? []) {
      if (!auxWindows.windowOf(content) && !blockOf(content)) auxWindows.add(content);
    }
  };
  open();
  let shrink: ReturnType<typeof setTimeout> | null = null;
  let swapping = false;
  const write = (windows: WindowableContent[]) => writeWorkspace('shell', 'windows', windows.length ? windows : undefined);
  reaction(blockWindows, (windows, before) => {
    if (swapping) return;
    if (shrink) clearTimeout(shrink);
    shrink = null;
    if (windows.length >= before.length) write(windows);
    else shrink = setTimeout(() => { shrink = null; write(blockWindows()); }, 1000);
  }, { equals: comparer.structural });
  onViewStateAccount(() => {
    if (shrink) clearTimeout(shrink);
    shrink = null;
    swapping = true;
    try {
      runInAction(() => {
        for (const window of [...auxWindows.windows.values()]) if (isBlockWindow(window.content)) auxWindows.remove(window.id);
        open();
      });
    } finally {
      swapping = false;
    }
  });
}

/**
 * 一个项目的任务列表载完了(冷启动挂载那一刻,和导航补跑校验同一处):这屏上属于它的会话块核一次,
 * 会话已经没了(删了、归档了)那块收掉 —— 读回来的摆法里可能有。`exists` 由调用方按那份列表判。
 */
export function revalidateScreenSessions(projectId: string, exists: (sessionId: string) => boolean): void {
  for (const block of screenLayout.sessions) {
    if (block.projectId === projectId && !exists(block.sessionId)) forgetSessionOnScreen(block.sessionId);
  }
  // 收起来的组里也核一次:那组少了它,不到两块就散了。
  for (const block of screenLayout.parkedContents) {
    if (block.kind === 'session' && block.projectId === projectId && !exists(block.sessionId)) screenLayout.forgetSession(block.sessionId);
  }
}

/** 占着一块(这屏上,或收起来的组里)/ 一扇窗的 App(页签类型)。 */
export function appsOnScreen(): string[] {
  const kinds: string[] = [];
  for (const blockId of screenLayout.order) {
    const block = screenLayout.blocks.get(blockId);
    if (block?.kind === 'app') kinds.push(block.tabKind);
  }
  for (const block of screenLayout.parkedContents) if (block.kind === 'app') kinds.push(block.tabKind);
  for (const window of auxWindows.windows.values()) if (window.content.kind === 'app') kinds.push(window.content.tabKind);
  return kinds;
}

/** 占着一块的 App 停用了、卸载了(或读回来时已经不在了):那块收掉,❌ 留一块空着的。 */
function pruneGoneApps(): void {
  reaction(
    () => {
      const installed = peekInstalledAppsTracked();
      if (!installed) return '';
      const enabled = new Set<string>(installed.residentTabContributions.map((entry) => entry.kind));
      return appsOnScreen()
        .filter((kind) => !enabled.has(kind))
        .join('\n');
    },
    // 收的那一下会动导航、动这屏:放在只读的那半之外,❌ 让它反过来追踪导航。
    (gone) => {
      if (gone) for (const kind of gone.split('\n')) takeAppOffScreen(kind);
    },
    { fireImmediately: true }
  );
}

// A detached file may be the last visible part of a chat after leaving its topic.
function owningChat(content: ScreenBlockContent | AuxWindowContent): string | undefined {
  return content.kind === 'chat' || content.kind === 'chat-tab' ? content.chatId : undefined;
}

function chatsInLayout(): string[] {
  const windowed = [...auxWindows.windows.values()].map((window) => window.content);
  const contents = [...screenLayout.blocks.values(), ...screenLayout.parkedContents, ...windowed];
  return [...new Set(contents.flatMap(content => owningChat(content) ?? []))];
}

/**
 * 只按权威的删除/退出事实收块。首帧、刷新和卸载都可能发布不完整摘要,缺席不改用户保存的摆法。
 */
function pruneGoneChats(): void {
  let restored = chatsInLayout();
  onViewStateAccount(() => { restored = chatsInLayout(); });
  // Its steps of the back stack go too: Back would land on a chat nothing draws.
  const stepAt = (entry: HistoryEntry) => (entry.kind === 'view' && entry.viewId === 'chat' ? (entry.params as { chatId?: string }).chatId : undefined);
  subscribeChatRemovals(() => [...chatsInLayout(), ...appState.history.entries.flatMap((entry) => stepAt(entry) ?? [])], (chatId) => {
    forgetChatOnScreen(chatId);
    appState.history.prune((entry) => stepAt(entry) === chatId);
  }, () => restored);
}

/**
 * 这条对话没了:它那块收掉;它在这屏上、屏空了就摆回最近看过的会话。人正看着别的视图(资源库、设置……)时 ❌ 把人拽回这屏。
 * 导航还指着它、屏上又没有别的可跟:回首页(同解散的项目),❌ 停在一块不会再画出来的空白上 —— 导航没变,它回到群里时也不会再摆出来。
 */
function forgetChatOnScreen(chatId: string): void {
  const chat = { kind: 'chat', chatId } as const;
  const onScreen = screenLayout.blockOf(chat) !== undefined;
  // Return detached tabs through normal window closure without remounting them in a departing chat.
  runInAction(() => {
    screenLayout.forgetContent(chat);
    for (const { id, content } of [...auxWindows.windows.values()]) {
      if (owningChat(content) === chatId) windowClosed(id);
    }
  });
  if (!onScreen) return;
  refillScreen();
  const navigation = appState.navigation;
  if (isScreenView(navigation.currentViewId)) followFocus();
  const asked = navigation.viewParamsStore.chat as { chatId?: string } | undefined;
  if (navigation.currentViewId === 'chat' && asked?.chatId === chatId) navigation.navigateTransient('home');
}

/** The groups drawn in the main screen or a standalone window. */
function groupsOnScreen(): string[] {
  return [...screenLayout.blocks.values(), ...[...auxWindows.windows.values()].map(({ content }) => content)].flatMap((block) => (block.kind === 'chat' ? [block.chatId] : []));
}

/**
 * A group leaving the screen ends the 「新任务」 / 「创建 Agent」 started in it: its box goes back to sending messages, so
 * coming back shows the group's chat (no creation page, no floating folder card) until the word is chosen again. The
 * words written stay in that box's draft for the next time.
 */
export function leaveCreationWithGroup(): () => void {
  return reaction(groupsOnScreen, (shown, before) => {
    const still = new Set(shown);
    for (const chatId of before) if (!still.has(chatId) && readComposerVerb(chatId) === 'task') setComposerVerb(chatId, null);
  }, { equals: comparer.structural });
}

/** 导航到一条会话(点左边一行、通知、新建完落地、后退)= 这屏把它摆出来。幂等;要赶在会话页第一次渲染之前装上。 */
export function ensureScreenLayoutSync(): void {
  if (syncing) return;
  syncing = true;
  loadScreenLayout();
  // Another account signed in (or the first one of a start that knew none): its own screen, or an empty one.
  onViewStateAccount(() => screenLayout.replaceWith(savedScreenToDraw()));
  // After the screen: a window whose block the new screen already shows is not opened again.
  keepBlockWindows();
  // Each change is written at once: main holds it and writes the disk behind, so a quit right after keeps it.
  reaction(() => screenLayout.snapshot, writeSavedScreen, { equals: comparer.structural });
  pruneGoneApps();
  pruneGoneChats();
  leaveCreationWithGroup();
  // 左边列表把拼成一组的几行并在一处(spec session-page「拼在一屏的几块是一组」):列表自己不认这屏,由这里喂。
  reaction(
    () => groupParticipantPanes.joinedGroups(screenLayout.joinedGroups),
    (groups) => sidebarStore.setJoinedGroups(groups),
    { fireImmediately: true }
  );
  // 导航是进入某块的意图;启动时先由整屏快照决定摆法和焦点,不能把旧视图参数再当一次点击。
  if (screenLayout.layout) {
    if (isScreenView(appState.navigation.currentViewId)) returnToScreen();
  } else {
    showNavigationBlock(navigationBlock());
  }
  reaction(navigationBlock, showNavigationBlock, { equals: comparer.structural });
  // 回到主窗:导航跟回这屏正看着的那块(焦点在子窗时,导航指着窗里那条会话)。
  window.addEventListener('focus', () => {
    const from = auxWindows.focusedWindowId;
    if (from === null) return;
    auxWindows.setFocused(null);
    // A conversation child never moved the main navigation, so there is nothing to restore.
    if (auxWindows.windows.get(from)?.content.kind !== 'chat') followFocus();
  });
}

/** 导航当前明确指向的块。 */
function navigationBlock(): ScreenBlockContent | undefined {
  const { currentViewId, viewParamsStore: params } = appState.navigation;
  switch (currentViewId) {
    case 'session':
      return params.session?.projectId && params.session.sessionId ? { kind: 'session', projectId: params.session.projectId, sessionId: params.session.sessionId } : undefined;
    case 'chat':
      return params.chat?.chatId ? { kind: 'chat', chatId: params.chat.chatId } : undefined;
  }
}

function showNavigationBlock(content: ScreenBlockContent | undefined): void {
  if (!content || raiseWindowOf(content)) return;
  showUnderEntry(content);
}

/**
 * 后退 / 前进回到一步 = 摆出记下的那一处本身。点它那一行会带回它名下记着的那一屏(群里点开的智能体),
 * 那一屏里没有它 = 单独摆它(同手机会话页 showChatOnPhone)。
 */
export function showRecordedPlace(content: ScreenBlockContent): void {
  if (raiseWindowOf(content)) return;
  showUnderEntry(content);
  if (!screenLayout.blockOf(content)) screenLayout.showRoot(content);
}

/**
 * 它开在单独的窗里(会话、App、对话):把那扇窗提到前面,返回 true。一样东西只在一处 —— 点它那一行、⌘ 点、导航、
 * 从群里点开它,都去那扇窗,❌ 在主窗再画一份。
 */
export function raiseWindowOf(content: ScreenBlockContent): boolean {
  const windowed = auxWindows.windowOf(content);
  if (!windowed) return false;
  if (windowed.handle) raiseWindow(windowed.handle);
  return true;
}

/**
 * The conversation the person is in: asked from a pop-out (aux-layers `requestDocument`), that window's; else the one
 * focused on the main screen. Null when that is no conversation (a session, an App).
 */
export function focusedChat(): string | null {
  const asked = requestDocument();
  const windowed = asked === document ? undefined : [...auxWindows.windows.values()].find((window) => window.handle?.document === asked);
  const content = windowed ? windowed.content : screenLayout.focusedBlockId ? screenLayout.blocks.get(screenLayout.focusedBlockId) : undefined;
  return content?.kind === 'chat' ? content.chatId : null;
}

/** A click inside a pop-out changes that window; content already drawn elsewhere is raised there. */
export function showInWindow(windowId: string, content: Extract<WindowableContent, { kind: 'chat' | 'session' }>): void {
  const target = auxWindows.windows.get(windowId);
  if (!target) return; // The originating window may have closed while a session was being prepared.
  const existing = auxWindows.windowOf(content);
  if (existing) {
    if (existing.handle) raiseWindow(existing.handle);
    return;
  }
  const onMain = blockOf(content);
  if (onMain) {
    focusScreenBlock(onMain);
    raiseWindow(window);
    return;
  }
  screenLayout.release(content);
  auxWindows.update(windowId, content);
}

let stayingEntry: string | null = null;

/**
 * 这一下打开的会话停在这屏的入口下,不管它住在哪个群(群侧栏「其他群加入」那一行,owner 12-05):切走再点回这个群回到它,
 * 侧栏仍是这个群。不带它打开 = entryFor 照旧,会话回到建它的那个群。
 */
export function stayInEntry(open: () => void): void {
  const outer = stayingEntry;
  stayingEntry = screenLayout.currentEntry;
  try {
    open();
  } finally {
    stayingEntry = outer;
  }
}

/** 摆出一样东西,算在它该在的那一行入口下(entryFor):切走时这一屏记在那行名下,再点那行回到这里。 */
function showUnderEntry(content: ScreenBlockContent): void {
  screenLayout.openUnder(entryFor(content), () => screenLayout.show(content));
}

/**
 * 它算在哪一行入口下:住在这屏群里的智能体 = 这屏的入口;话题 = 它的群,不管从群里、通知还是链接打开。
 * 别的 = null(它自己就是入口)。
 */
function entryFor(content: ScreenBlockContent): string | null {
  if (content.kind === 'session') return stayingEntry ?? (livesInEntryRoom(content.sessionId) ? screenLayout.currentEntry : null);
  if (content.kind !== 'chat') return null;
  const room = topicRoomOf(content.chatId);
  if (!room) return null;
  return contentKey({ kind: 'chat', chatId: room });
}

/** 话题开在哪个群(它的来源线);不是话题 = null。 */
function topicRoomOf(chatId: string): string | null {
  return chatViewOf(chatId, readChatSummaries() ?? new Map()).roomChatId ?? null;
}

/**
 * 手机的会话页 = 只摆一块的这一屏:同一个 screenLayout、同一条入口规则(话题算在它的群下),❌ 另记一份「群 → 上次话题」。
 * 群那一行就是它自己。返回会话页该画的那条对话。
 * · `fromRow`:从列表点的一行。列表盖着会话页,点的正是这屏的入口 = 回到这屏(它名下的话题),
 *   ❌ 当成桌面上「在屏里再点一次那一行 = 回群本身」;别的入口照桌面摆出来(群名下记着话题 = 回到话题)。
 * · 不是 `fromRow`:会话页已经在画 `chatId`(选了话题条的「群聊」、链接、通知、返回栈):这屏跟着它;
 *   摆出来的不是它(群名下记着别的话题)= 回到这一行本身,同桌面的群标题(showRoot)。
 */
export function showChatOnPhone(chatId: string, fromRow = false): string {
  const content = { kind: 'chat', chatId } as const;
  const key = contentKey(content);
  if (!fromRow || screenLayout.currentEntry !== key) {
    const entry = phoneEntryOf(chatId);
    screenLayout.openUnder(entry === key ? null : entry, () => screenLayout.show(content));
  }
  const focused = screenLayout.focusedBlockId ? screenLayout.blocks.get(screenLayout.focusedBlockId) : undefined;
  const shown = focused?.kind === 'chat' ? focused.chatId : null;
  if (fromRow) return shown ?? chatId;
  if (shown !== chatId) screenLayout.showRoot(content);
  return chatId;
}

/** 手机上一条对话算在哪一行入口下:话题 = 它的群,别的 = 它自己。这屏(showChatOnPhone)和返回栈(phoneChatUnder)都按它判同一个入口。 */
export function phoneEntryOf(chatId: string): string {
  return contentKey({ kind: 'chat', chatId: topicRoomOf(chatId) ?? chatId });
}

/**
 * 手机会话页上画着 `onPage` 时进 `chatId`,返回要先回到谁(lib/shellTab.ts @@@phone-chat-trail):
 * 同一个入口下(群和它的话题之间,话题条)= 换掉这一屏,❌ 压返回栈,同桌面 show 的 `under === entry`(owner 11-25 选 B);
 * 别处(资料卡、群卡片、通知)跳进来的 = 压在下面,返回先回到它。
 */
export function phoneChatUnder(onPage: string | null, chatId: string): string | null {
  if (!onPage || onPage === chatId) return null;
  return phoneEntryOf(onPage) === phoneEntryOf(chatId) ? null : onPage;
}

/**
 * 手机上这屏的收尾,同桌面那份事实:对话没了(删、退、归档)那块收掉;换了账号从空屏开始。手机这屏不落盘
 * (窄窗口的网页也有会话页时,换账号由 ensureScreenLayoutSync 读回那个账号存的屏)。
 */
export function installPhoneScreen(): () => void {
  const offAccount = onViewStateAccount(() => { if (!syncing) screenLayout.replaceWith(null); });
  const offRemovals = subscribeChatRemovals(chatsInLayout, (chatId) => screenLayout.forgetContent({ kind: 'chat', chatId }));
  return () => { offAccount(); offRemovals(); };
}

/**
 * 正看着一个群的屏,打开住在它里面的一个智能体(它那一列里点的、群里的 Agent 卡、刚在群里建的):仍是这个群的屏(screen-layout `entry`),
 * 切走再点回这个群就回到它,内层侧栏照旧挂着这个群。
 */
function livesInEntryRoom(sessionId: string): boolean {
  const summaries = readChatSummaries() ?? new Map();
  const room = roomOfEntry(screenLayout.currentEntry, summaries);
  return !!room && roomListsSession(room, sessionId, summaries);
}

function followFocusedLocation(navigation: typeof appState.navigation, focusedBlock: ScreenBlockContent | undefined): boolean {
  // 正看着对话块:导航到那条对话(左边那一行高亮)。
  if (focusedBlock?.kind === 'chat') {
    const current = navigation.viewParamsStore.chat as { chatId?: string } | undefined;
    if (navigation.currentViewId !== 'chat' || current?.chatId !== focusedBlock.chatId) navigation.navigateTransient('chat', { chatId: focusedBlock.chatId });
    else revealWorkspace(); // Re-entering the focused conversation bypasses the navigation store.
    return true;
  }
  return false;
}

function restoreBlockFocus(focusedId: string | null): void {
  if (focusedId && screenLayout.focusedBlockId !== focusedId && screenLayout.blocks.has(focusedId)) screenLayout.focus(focusedId);
}

/**
 * 导航跟到正看着的那块(会话块)。正看着 App 那块时导航指着最近看过的会话:它还在这屏上就不动;
 * 不在了(开在窗里、窗刚关掉)就跟到这屏上最近看过的那块会话 —— 导航那一下会把会话块当成正看着的,还给 App。
 */
function followFocus(): void {
  const navigation = appState.navigation;
  const focusedBlock = screenLayout.focusedBlockId ? screenLayout.blocks.get(screenLayout.focusedBlockId) : undefined;
  if (followFocusedLocation(navigation, focusedBlock)) return;
  const current = navigation.viewParamsStore.session as Partial<ScreenSession> | undefined;
  const onScreen = navigation.currentViewId === 'session' && !!current?.sessionId && !!screenLayout.blockOfSession(current.sessionId);
  const focusedId = screenLayout.focusedBlockId;
  const session = screenLayout.focusedSession ?? (onScreen ? undefined : screenLayout.recentSession);
  if (!session) {
    if ((focusedBlock?.kind === 'app' || focusedBlock?.kind === 'chat-app') && !onScreen && navigation.currentViewId !== 'screen') navigation.navigateTransient('screen');
    return;
  }
  if (navigation.currentViewId === 'session' && current?.sessionId === session.sessionId) return revealWorkspace();
  navigation.navigateTransient('session', session);
  restoreBlockFocus(focusedId);
}

/** 回到消息工作区:导航跟回这屏的焦点,不从某一类视图的旧参数重开另一屏。空工作区才去首页。 */
export function returnToScreen(): void {
  followFocus();
  // 只剩 App 块、或 App 正有焦点而没有会话块:也还是这屏,无需重开一个旧任务来承载它。
  if (!isScreenView(appState.navigation.currentViewId)) appState.navigation.navigateTransient(screenLayout.layout ? 'screen' : 'home');
}

/** 在一块里按下 = 看这一块。 */
export function focusScreenBlock(blockId: string): void {
  if (screenLayout.focusedBlockId === blockId) return;
  screenLayout.focus(blockId);
  followFocus();
}

/** 从这屏拿走一块(⋮⋮ 拖回内层侧栏或松在不收的地方、侧栏一行右键「取消并排」、一块最后一格关掉)。 */
export function closeScreenBlock(blockId: string): void {
  const participantOf = groupParticipantPanes.ownerOf(blockId);
  if (participantOf) {
    groupParticipantPanes.hide(participantOf);
    followFocus();
    return;
  }
  if (screenLayout.close(blockId)) followFocus();
}

/** 取消并排(侧栏一行右键):`key` 那样东西(contentKey)是并排着的一块,就把那块从这屏拿走。 */
export function leaveSplit(key: string): void {
  if (!screenLayout.splitKeys.includes(key)) return;
  const blockId = screenLayout.order.find((id) => contentKey(screenLayout.blocks.get(id)!) === key);
  if (blockId) closeScreenBlock(blockId);
}

function fullToast(): void {
  toast({ title: translateSessionMessage('screen.full', { count: MAX_SCREEN_BLOCKS }) });
}

/** 对半分下去,新的一块和旁边那块各剩这么宽 / 高都不到 → 这一排一起均分。 */
const MIN_HALF_WIDTH_PX = 300;
const MIN_HALF_HEIGHT_PX = 220;

function halfWontFit(blockId: string | null, edge: PaneEdge): boolean {
  const rect = blockId ? screenBlockElement(blockId)?.getBoundingClientRect() : undefined;
  if (!rect) return false;
  return edge === 'left' || edge === 'right' ? rect.width / 2 < MIN_HALF_WIDTH_PX : rect.height / 2 < MIN_HALF_HEIGHT_PX;
}

/** Different groups have different screens; only their message area can be split. */
function sharesScreenRoom(content: ScreenBlockContent): boolean {
  if (blockOf(content)) return true;
  const summaries = readChatSummaries() ?? new Map();
  const homeOf = (block: ScreenBlockContent | undefined) => homeRoomOfContent(block, summaries);
  const entry = screenLayout.currentEntry;
  const entryBlock = [...screenLayout.blocks.values()].find((block) => contentKey(block) === entry)
    ?? (entry === null ? screenLayout.blocks.get(screenLayout.order[0]) : undefined);
  const room = entryBlock ? homeOf(entryBlock) : roomOfEntry(entry, summaries);
  const arriving = homeOf(content);
  // An unread conversation has not established that it belongs to this group: open it normally to learn its home.
  if (room && content.kind === 'chat' && !arriving && !summaries.has(content.chatId)) return false;
  return !room || !arriving || room.chatId === arriving.chatId;
}

/** ⌘ 点左边一行 = 并排放在正看着那块右边。它开在单独的窗里:把那扇窗提到前面(一个会话只在一处)。 */
export function showSessionBeside(target: ScreenSession): void {
  appState.history.step(() => {
    if (raiseWindowOf({ kind: 'session', ...target })) return;
    if (!sharesScreenRoom({ kind: 'session', ...target })) return showOnScreen({ kind: 'session', ...target });
    if (!screenLayout.showBeside(target, { even: halfWontFit(screenLayout.focusedBlockId, 'right') })) {
      fullToast();
      return;
    }
    followFocus();
  });
}

/** 把一样东西摆到这屏上(项目、对话;会话走导航):它在哪组就整组回来,否则单独一屏。 */
export function showOnScreen(content: ScreenBlockContent): void {
  if (raiseWindowOf(content)) return;
  tabFullscreen.exit();
  showUnderEntry(content);
  followFocus();
}

/**
 * 回到群本身(群标题、已经在这个群的屏里再点它那一行):这个群名下记着的那一屏(从群里点开的私聊、智能体)不要了,
 * 群单独一屏;正在群里建的智能体也退出来,回到群聊。
 */
export function navigateToGroupRoot(chatId: string, beside = false, windowId?: string): void {
  appState.history.step(() => {
    // The group itself is its timeline: an agent being created there (drawn in the timeline's place) is left the way its
    // composer tag's × leaves it, typed words handed back to the group composer.
    cancelComposerVerb(chatId, sessionDispatchDraftKey(chatId));
    showGroupOnScreen(chatId, beside, windowId);
  });
}

/** The group alone on the screen, whatever its block shows now (creating an agent in it lands here and stays creating). */
export function showGroupOnScreen(chatId: string, beside = false, windowId?: string): void {
  const root: ScreenBlockContent = { kind: 'chat', chatId };
  if (windowId) return showInWindow(windowId, root);
  if (raiseWindowOf(root)) return;
  if (beside) return showBesideOnScreen(root);
  tabFullscreen.exit();
  screenLayout.showRoot(root);
  followFocus();
}

/** ⌘ 点左边一行(项目、对话、会话都一样):并排放在正看着那块右边;满了提示。 */
export function showBesideOnScreen(content: ScreenBlockContent): void {
  appState.history.step(() => {
    if (raiseWindowOf(content)) return;
    if (!sharesScreenRoom(content)) return showOnScreen(content);
    tabFullscreen.exit();
    if (content.kind === 'session') {
      showSessionBeside(content);
      return;
    }
    if (!screenLayout.showBeside(content, { even: halfWontFit(screenLayout.focusedBlockId, 'right') })) {
      fullToast();
      return;
    }
    followFocus();
  });
}

/** 贴着 `targetId` 那块的一条边分出一块放它(内层侧栏的一行、一块的 ⋮⋮ 拖到边上松手)。 */
export function placeOnScreen(content: ScreenBlockContent, targetId: string, edge: PaneEdge): boolean {
  if (!sharesScreenRoom(content)) return false;
  if (!screenLayout.canPlaceAt(content, targetId)) {
    if (screenLayout.isFull && !blockOf(content)) fullToast();
    return false;
  }
  appState.history.step(() => {
    // 它在单独的窗里(从窗里拖回来):那扇窗收掉,回到这屏。
    const windowed = auxWindows.windowOf(content);
    if (windowed) auxWindows.remove(windowed.id);
    // 从左边拖来一条不在屏上的会话 = 和点那一行一样:它的对话页签要打开(它的页签之前全关掉过,❌ 拖过来是一块空面板,
    // owner 10-10 实测)。已经在屏上、只是挪位置的不动它的页签。
    const arriving = content.kind === 'session' && !windowed && !blockOf(content) ? content : null;
    screenLayout.placeAt(content, targetId, edge, { even: halfWontFit(targetId, edge) });
    if (arriving) openSessionInSessionWhenReady({ projectId: arriving.projectId, sessionId: arriving.sessionId });
    // 一个 App 只有一份:进了一块,原来摆着它的那条会话自己就不留了(app-placement-sync)。
    if (content.kind === 'app') appPlacementStore.take(content.tabKind);
    followFocus();
  });
  return true;
}

/** 屏上一块都不剩了(最后那块是 App、它被收走;装着它的窗关了):摆回最近看过的那条会话(它不在窗里的话)。 */
function refillScreen(): void {
  if (screenLayout.layout) return;
  const last = appState.navigation.viewParamsStore.session as Partial<ScreenSession> | undefined;
  if (!last?.projectId || !last.sessionId || auxWindows.windowOfSession(last.sessionId)) return;
  screenLayout.show({ projectId: last.projectId, sessionId: last.sessionId });
}

/** 这个 App 不在一块里、也不在单独的窗里了:× 收起、退出、停用、被放进某条会话或新建任务页的面板。 */
export function takeAppOffScreen(tabKind: string): void {
  const windowed = auxWindows.windowOfApp(tabKind);
  if (windowed) auxWindows.remove(windowed.id);
  if (!screenLayout.blockOfApp(tabKind)) return;
  screenLayout.forgetApp(tabKind);
  refillScreen();
  followFocus();
}

// ── 单独成窗(spec session-page「一屏几块」:一整块、一个 App 都能单独成窗;窗口怎么叠交给系统) ──

/**
 * 在新窗口打开(⋮⋮ 右键、App 页签右键、左栏 App 右键、左栏一行右键、详情那一格、拖到窗口外):从这屏拿走 —— 那块收掉;
 * 最后一块对话移走后主窗留在未选对话的消息区；独立任务仍回到前一屏。
 * 已经在窗里 = 把那扇窗提到前面。
 * `at`:拖到窗口外松手的那一点(屏幕坐标),新窗开在那里。
 */
export function openInWindow(content: WindowableContent, at?: { screenX: number; screenY: number }, fromWindowId?: string): void {
  const existing = auxWindows.windowOf(content);
  // The two clicks have already opened this row inside its originating window. Detach it from there,
  // leaving that window at its entry when the entry is not already drawn elsewhere.
  if (existing && existing.id === fromWindowId && isBlockWindow(existing.entry) && contentKey(existing.entry) !== contentKey(content)) {
    const entry = existing.entry;
    if (!auxWindows.windowOf(entry) && !blockOf(entry)) auxWindows.update(existing.id, entry);
    else auxWindows.remove(existing.id);
    auxWindows.add(content, at);
    return;
  }
  if (raiseWindowOf(content)) return;
  const blockId = blockOf(content);
  // 它在收起来的组里(左边那行右键「在新窗口打开」):从那组拿出来 —— 一条会话只在一处。
  if (!blockId) screenLayout.release(content);
  if (content.kind === 'app') {
    appPlacementStore.take(content.tabKind);
    if (blockId) takeAppOffScreen(content.tabKind);
  } else if (blockId) {
    if (screenLayout.order.length > 1) closeScreenBlock(blockId);
    else if (content.kind === 'chat') {
      screenLayout.forgetContent(content);
      appState.navigation.navigateTransient('screen');
    } else {
      screenLayout.forgetContent(content);
      const previous = screenLayout.previous;
      if (previous && contentKey(previous) !== contentKey(content) && !auxWindows.windowOf(previous)) {
        showUnderEntry(previous);
        followFocus();
      } else appState.navigation.navigateTransient('home');
    }
  }
  auxWindows.add(content, at);
}

/** Close the child, leaving the conversation in the list. Only task/App windows restore an empty task workspace. */
export function windowClosed(windowId: string): void {
  const window = auxWindows.remove(windowId);
  if (!window) return;
  // 一枚页签的窗关了:页签回到它原来那一格(❌ 连同终端进程一起没了);要关掉它,点它自己的 ×。
  if (window.content.kind === 'tab' || window.content.kind === 'chat-tab') {
    window.content.home.returnFromWindow(window.content.paneId);
    return;
  }
  // 看图的窗关了:查看器跟着收(它不在屏上,屏不动)。
  if (window.content.kind === 'image') {
    window.content.onClosed();
    return;
  }
  if (window.content.kind === 'chat') return; // Closing a separate conversation does not navigate the main window.
  refillScreen();
  // 导航刚才指着窗里那条会话:跟回这屏(❌ 左边高亮、「当前会话」的命令对着一条哪儿都不在的会话)。
  followFocus();
}

/** 壳那边的看图查看器要的那扇窗(桥 openImageWindow):它画进 `win`,画好了报 `drawn`,自己收了就 `close`。 */
export type ImageWindowHandle = { win: Window; drawn: () => void; close: () => Promise<void> };

/**
 * 看图单独成窗(owner 12-02:像微信那样点开图片就是一扇小窗):和会话、对话同一套窗 —— 藏着建、画好了才露出来,
 * 先用预热好的那扇(aux-window-pool)。全 app 只一扇:已经开着就在那扇里换(换大小、换标题、提到前面),不另开。
 * `onClosed`:人关了这扇窗(红灯、关闭钮)时调,查看器据此收掉。
 */
export function openImageWindow(spec: { title: string; bounds: AuxWindowBounds; onClosed: () => void }): Promise<ImageWindowHandle> {
  const content: AuxImageContent = { kind: 'image', title: spec.title, onClosed: spec.onClosed };
  const existing = auxWindows.imageWindow();
  const id = existing ? existing.id : auxWindows.add(content, undefined, spec.bounds);
  if (existing) {
    auxWindows.update(id, content, spec.bounds);
    if (existing.handle) raiseWindow(existing.handle);
  }
  return when(() => !auxWindows.windows.has(id) || auxWindows.windows.get(id)?.handle != null).then(() => {
    const handle = auxWindows.windows.get(id)?.handle;
    if (!handle) throw new Error('the image window could not be opened');
    return {
      win: handle,
      drawn: () => auxWindows.markDrawn(id),
      // Only the content still in it may close it (a newer picture reuses the same window). Settles once the window is off
      // the screen (@@@aux-window-closing): the viewer is taken down after that, never in front of the person.
      close: () => {
        if (auxWindows.windows.get(id)?.content === content) windowClosedByContent(id);
        return when(() => !auxWindows.closing.has(id));
      },
    };
  });
}

/** 窗里的东西自己收了(查看器关了):这扇窗关掉;❌ 再回头通知它自己(onClosed 是给人关窗那一下的)。 */
function windowClosedByContent(windowId: string): void {
  auxWindows.remove(windowId);
}

/** System focus is per window. Native task windows still publish their active task to navigation. */
export function windowFocused(windowId: string): void {
  if (auxWindows.focusedWindowId === windowId) return;
  auxWindows.setFocused(windowId);
  // 装一枚页签的窗拿到焦点:导航不动(❌ 为它把那条会话摆上这屏)。主窗这屏空着也不动。独立聊天只更新子窗焦点，不改主窗的会话位置。
  const content = auxWindows.windows.get(windowId)?.content;
  if (!screenLayout.layout) return;
  if (content?.kind === 'session') appState.navigation.navigateTransient('session', { projectId: content.projectId, sessionId: content.sessionId });
  // Chat commands resolve their originating document via focusedChat(); a child is not the main sidebar selection.
}

/**
 * 这条会话没了(归档、删除):它那块收掉,导航跟到还在屏上的那块。返回它是不是屏上唯一一块(那时由调用方带人离开)。
 * 收起来的组里有它(它不在这屏上,或同时在这屏和某个组里):从那些组拿出来 —— ❌ 留着,切回那组时它那块又摆出来,是一块空白。
 */
export function forgetSessionOnScreen(sessionId: string): boolean {
  const windowed = auxWindows.windowOfSession(sessionId);
  if (windowed) auxWindows.remove(windowed.id);
  for (const window of auxWindows.tabWindowsOfSession(sessionId)) {
    auxWindows.remove(window.id);
    if (window.content.kind === 'tab') window.content.home.returnFromWindow(window.content.paneId);
  }
  const blockId = screenLayout.blockOfSession(sessionId);
  if (!blockId) {
    screenLayout.forgetSession(sessionId);
    return false;
  }
  if (screenLayout.order.length > 1) {
    const wasFocused = screenLayout.focusedBlockId === blockId;
    screenLayout.close(blockId);
    // 屏上这块收了,收起来的组里也可能还有它(从别的群加进来的):那里也放掉。
    screenLayout.forgetSession(sessionId);
    if (wasFocused) followFocus();
    return false;
  }
  screenLayout.forgetSession(sessionId);
  return true;
}

/** 点左栏一个 App 的图标,它正占着一块:去会话页、看那一块。 */
export function revealAppBlock(tabKind: string): boolean {
  if (raiseWindowOf({ kind: 'app', tabKind })) return true;
  // 它在收起来的那组里:整组摆回来,正看着它那块(点组里任一样都一样)。
  if (screenLayout.parkedContents.some((block) => block.kind === 'app' && block.tabKind === tabKind)) screenLayout.show({ kind: 'app', tabKind });
  const blockId = screenLayout.blockOfApp(tabKind);
  if (!blockId) return false;
  appState.history.step(() => {
    screenLayout.focus(blockId);
    returnToScreen();
  });
  return true;
}

/**
 * 一枚页签单独成窗(页签右键「在新窗口打开」、拖到窗口外松手):从它那一格拿出来,开一扇窗只装它。
 * 会话自己那枚、App 那枚不走这里 —— 它们是一整块(openInWindow)。
 */
export function openTabInWindow(
  session: ScreenSession,
  home: TabWindowHome & { detachToWindow(tabId: string): string | null },
  tabId: string,
  at?: { screenX: number; screenY: number }
): void {
  const paneId = home.detachToWindow(tabId);
  if (!paneId) return;
  auxWindows.add({ kind: 'tab', projectId: session.projectId, sessionId: session.sessionId, paneId, home }, at);
}

/** 一个对话的一枚页签单独成窗(页签右键「在新窗口打开」、拖到窗口外松手):同上,装它的是那个对话的页签存储。 */
export function openChatTabInWindow(
  chatId: string,
  home: PaneLayoutStore,
  tabId: string,
  at?: { screenX: number; screenY: number }
): void {
  const paneId = home.detachToWindow(tabId);
  if (!paneId) return;
  auxWindows.add({ kind: 'chat-tab', chatId, paneId, home }, at);
}

/** 要打开的那枚在某扇窗里:把那扇窗提到前面。 */
export function revealTabWindow(paneId: string): void {
  const handle = auxWindows.windowOfTabPane(paneId)?.handle;
  if (handle) raiseWindow(handle);
}

const blockOf = (content: ScreenBlockContent) => screenLayout.blockOf(content);

// ── 拖到一块的边上,或(App)拖进一格 ──

/**
 * 拖的时候画出来的落点:哪一块的哪一边(那一半)= 在那边分出一块;
 * 或 —— 只给 App 的页签 —— 一条会话里的哪一格 = 放进那一格(spec tab-extensions「放在哪就在哪」,原型「它的页签能拖进任意页签条、任意格子」)。
 * 落在那一格的页签条上还要排到哪:`before` = 插在这一枚前面,null = 排最后(同一条会话里拖页签的规矩:
 * 指着哪枚就插它前面,指着页签右边的空处就排最后)。
 */
export type BlockDrop =
  | { blockId: string; edge: PaneEdge }
  | { blockId: string; paneId: string; strip?: { before: string | null } };

/**
 * 会话落在另一条会话的正中或它的输入框上 = 在那里插一枚 @(spec session-page「把会话拖成 @」)。这里只为把落点画出来:
 * 插进去的是落点自己的原生 drop(聊天区 / 输入框 / 终端),`sessionId` 是那块输入面绑着的会话。
 */
export type MentionDrop = { blockId: string; mention: { sessionId: string } };

export const blockDropPreview = observable.box<BlockDrop | MentionDrop | null>(null, { deep: false });

const dropKey = (drop: BlockDrop | MentionDrop | null): string =>
  drop
    ? `${drop.blockId}|${'mention' in drop ? `mention:${drop.mention.sessionId}` : 'edge' in drop ? drop.edge : `pane:${drop.paneId}:${drop.strip ? (drop.strip.before ?? 'end') : ''}`}`
    : '';

export function setBlockDropPreview(drop: BlockDrop | MentionDrop | null): void {
  if (dropKey(blockDropPreview.get()) === dropKey(drop)) return;
  runInAction(() => blockDropPreview.set(drop));
  const shape = drop && blockDropShape(drop);
  if (shape) showDropHighlight(shape);
  else hideDropHighlight();
}

/**
 * Where a drop on the screen lands, as the shared drop highlight draws it (@@@drop-highlight): the half of the block an edge
 * splits off; a pane, or on its tab strip a 2px line where the tab goes in (the line within a session, draggable-tab.tsx's
 * DropIndicator); a session's composer (or its terminal) that gets the @ — the pointer over its messages shows the composer
 * too: what a drop gives is what is drawn.
 */
function blockDropShape(drop: BlockDrop | MentionDrop): DropShape | null {
  const page = `[data-screen-page="${CSS.escape(drop.blockId)}"]`;
  if ('mention' in drop) return mentionDropShape(page, drop.mention.sessionId);
  if ('paneId' in drop) return paneDropShape(page, drop);
  return edgeDropShape(drop);
}

function mentionDropShape(page: string, sessionId: string): DropShape | null {
  const surface = document.querySelector<HTMLElement>(`${page} [data-session-chat-surface][data-session-chat-session-id="${CSS.escape(sessionId)}"]`);
  const target = surface?.querySelector<HTMLElement>('[data-slot="composer-bar"]') ?? surface;
  return target ? dropShapeOf(target) : null;
}

function paneDropShape(page: string, drop: Extract<BlockDrop, { paneId: string }>): DropShape | null {
  const cell = document.querySelector<HTMLElement>(`${page} [data-pane-cell="${CSS.escape(drop.paneId)}"]`);
  if (!cell || !drop.strip) return cell ? dropShapeOf(cell, '8px') : null;
  const before = drop.strip.before ? cell.querySelector<HTMLElement>(`[data-tabid="${CSS.escape(drop.strip.before)}"]`)?.closest<HTMLElement>('.session-tab-slot') : null;
  const box = (before ?? [...cell.querySelectorAll<HTMLElement>('.session-tab-bar .session-tab-slot')].at(-1))?.getBoundingClientRect();
  return box ? { left: (before ? box.left : box.right) - 1, top: box.top + 4, width: 2, height: box.height - 8, radius: '1px' } : null;
}

function edgeDropShape(drop: Extract<BlockDrop, { edge: PaneEdge }>): DropShape | null {
  const block = screenBlockElement(drop.blockId)?.getBoundingClientRect();
  if (!block) return null;
  const { left, top, width, height } = block;
  const across = drop.edge === 'left' || drop.edge === 'right';
  return {
    left: drop.edge === 'right' ? left + width / 2 : left,
    top: drop.edge === 'bottom' ? top + height / 2 : top,
    width: across ? width / 2 : width,
    height: across ? height : height / 2,
    radius: '8px',
  };
}

/**
 * 离边多近算「边上」:那一向的两成以内(照 dockview 的 `DEFAULT_ACTIVATION_SIZE` 20%);再往里是正中 ——
 * 会话落在正中 = 插 @,App 落在正中 = 进那一格。原来是三成(照原型),正中只剩四成见方,
 * owner 2026-10-15「拖拽一个 session 进来总是分屏」。
 */
const EDGE_SHARE = 0.2;

/**
 * 一块最少要多宽 / 多高:App 那块就是一格(MIN_PANE_WIDTH_PX × MIN_PANE_HEIGHT_PX);会话那块按它里面分好的格子算
 * (左右几格加起来,上下取最大)。分块时两半都要放得下,❌ 把会话里的格子挤到比一格还窄。
 */
export function contentMinExtent(content: ScreenBlockContent, axis: 'width' | 'height'): number {
  const unit = axis === 'width' ? MIN_PANE_WIDTH_PX : MIN_PANE_HEIGHT_PX;
  if (content.kind !== 'session') return unit;
  const paneLayout = getSessionPageStore(content.projectId, content.sessionId)?.viewModel?.paneLayout;
  return paneLayout ? minExtent(paneLayout.layout, axis, unit) : unit;
}

export function blockMinExtent(blockId: string, axis: 'width' | 'height'): number {
  const block = screenLayout.blocks.get(blockId);
  if (!block) return axis === 'width' ? MIN_PANE_WIDTH_PX : MIN_PANE_HEIGHT_PX;
  return contentMinExtent(block, axis);
}

export const screenBlockElement = (blockId: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(`[data-screen-block="${CSS.escape(blockId)}"]`);

/**
 * 指针在 (x, y) 时把 `content` 放下去会落在哪:一块的四条边(离哪条边近就是哪边)= 分出一块;
 * 一条会话那块的页签条或中间 —— 只有 App 能落 —— = 指针下那一格。它自己那块、满了又不能进格、太窄分不开、
 * 会话落在别的会话中间 —— 都是 null,这里不画落点(会话落在中间是插 @:那由指针下的输入面判,见 screenDropHandlers)。
 * 会话落在聊天块的中间仍按最近边分块;输入框由 screenDropHandlers 排除,留给它自己的提及或邀请。
 */
export function resolveBlockDrop(x: number, y: number, content: ScreenBlockContent): BlockDrop | null {
  if (!sharesScreenRoom(content)) return null;
  const from = blockOf(content);
  for (const blockId of screenLayout.order) {
    const element = screenBlockElement(blockId);
    if (!element) continue;
    const rect = element.getBoundingClientRect();
    if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) continue;
    if (from === blockId) return null;
    // 页签条压在上边沿里面:指着页签条 = 进那一条(排到哪),❌ 当成往上分一块。
    if (content.kind === 'app' && document.elementsFromPoint(x, y).some((el) => el.closest('[data-screen-page] .session-tab-bar'))) {
      return paneDropAt(x, y, blockId, content.tabKind);
    }
    const split = splitBlockDrop(x, y, content, from, blockId, element, rect);
    if (split) return split;
    return content.kind === 'app' ? paneDropAt(x, y, blockId, content.tabKind) : null;
  }
  return null;
}

function splitBlockDrop(
  x: number, y: number, content: ScreenBlockContent, from: string | undefined,
  blockId: string, element: HTMLElement, rect: DOMRect,
): BlockDrop | null {
  if (!screenLayout.canPlaceAt(content, blockId)) return null;
  const distance: Record<PaneEdge, number> = {
    left: (x - rect.left) / rect.width,
    right: (rect.right - x) / rect.width,
    top: (y - rect.top) / rect.height,
    bottom: (rect.bottom - y) / rect.height,
  };
  const edge = (Object.keys(distance) as PaneEdge[]).reduce((a, b) => (distance[a] <= distance[b] ? a : b));
  const axis = edge === 'left' || edge === 'right' ? 'width' : 'height';
  // placeAt removes the old block first. Test the target's resulting extent, not its smaller pre-move box.
  const frame = element.closest('[data-screen-frame]')?.getBoundingClientRect();
  const available = from && screenLayout.layout
    ? (frame ? paneExtent(removePane(screenLayout.layout, from), blockId, axis, frame[axis]) ?? 0 : 0)
    : rect[axis];
  const splittable = available >= blockMinExtent(blockId, axis) + contentMinExtent(content, axis) + 1;
  const sessionInChat = content.kind === 'session' && screenLayout.blocks.get(blockId)?.kind === 'chat';
  return (distance[edge] <= EDGE_SHARE || sessionInChat) && splittable ? { blockId, edge } : null;
}

/** 指针下是会话那块的哪一格(App 往里放);它已经在那一格里 = null。 */
function paneDropAt(x: number, y: number, blockId: string, tabKind: string): BlockDrop | null {
  const paneLayout = paneLayoutOfBlock(blockId);
  if (!paneLayout) return null;
  for (const element of document.elementsFromPoint(x, y)) {
    const cell = element.closest<HTMLElement>('[data-pane-cell]');
    if (!cell || cell.closest('[data-screen-page]')?.getAttribute('data-screen-page') !== blockId) continue;
    const paneId = cell.dataset.paneCell;
    const pane = paneLayout.groups.find((group) => group.paneId === paneId)?.pane;
    if (!paneId || !pane) return null;
    for (const entry of pane.entries.values()) {
      if (entry.kind === tabKind && !isFileTab(entry.state)) return null;
    }
    if (!element.closest('.session-tab-bar')) return { blockId, paneId };
    const before = element.closest<HTMLElement>('[data-tabid]')?.dataset.tabid ?? null;
    return { blockId, paneId, strip: { before } };
  }
  return null;
}

/** App 打开某个文件的那种页签(一个文件一枚)不是「这个 App」本身。 */
const isFileTab = (state: unknown): boolean => !!(state as { filePath?: string } | undefined)?.filePath;

function paneLayoutOfBlock(blockId: string) {
  const block = screenLayout.blocks.get(blockId);
  return block?.kind === 'session' ? getSessionPageStore(block.projectId, block.sessionId)?.viewModel?.paneLayout : undefined;
}

/** 落下:分出那一块(或挪过去);App 落进一格 = 放到那一格(从原处拿过来,和「+」里点它同一条路)。 */
export function dropOnScreen(drop: BlockDrop, content: ScreenBlockContent): boolean | void {
  setBlockDropPreview(null);
  if ('edge' in drop) return placeOnScreen(content, drop.blockId, drop.edge);
  const paneLayout = paneLayoutOfBlock(drop.blockId);
  if (content.kind !== 'app' || !paneLayout) return;
  paneLayout.open(content.tabKind, {}, { from: null, intent: 'newTab' });
  paneLayout.setActiveGroup(drop.paneId);
  const pane = paneLayout.groups.find((group) => group.paneId === drop.paneId)?.pane;
  if (drop.strip && pane) {
    // 下标按 tabOrder 算(reorderTabs 动的就是它);resolvedTabs 会跳过没加载出来的那几枚,拿它算会错一格。
    const order = pane.tabOrder;
    const from = order.findIndex((id) => {
      const entry = pane.entries.get(id);
      return entry?.kind === content.tabKind && !isFileTab(entry.state);
    });
    const target = drop.strip.before ? order.indexOf(drop.strip.before) : order.length;
    if (from >= 0 && target >= 0) pane.reorderTabs(from, from < target ? target - 1 : target);
  }
  if (screenLayout.blocks.has(drop.blockId)) focusScreenBlock(drop.blockId);
}
