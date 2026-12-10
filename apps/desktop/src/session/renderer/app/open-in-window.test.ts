// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appState } from '@renderer/lib/stores/app-state';
import { auxWindows } from './aux-windows';
import { focusScreenBlock, openInWindow, placeOnScreen, resolveBlockDrop, returnToScreen, showBesideOnScreen, showInWindow, showOnScreen, windowClosed, windowFocused } from './screen-layout-actions';
import { screenLayout, windowableContent } from './screen-layout';
import { publishChatSummaries } from '@/lib/chatSummariesBridge';
import { openChatOnScreen } from '@renderer/features/chats/open-chat';

// jsdom has no CSS.escape (block lookups escape their ids).
globalThis.CSS ??= { escape: (value: string) => value } as typeof CSS;

const s = (sessionId: string) => ({ projectId: 'p', sessionId });
const windowed = (sessionId: string) => ({ kind: 'session' as const, ...s(sessionId) });
const sessionsOn = () => screenLayout.sessions.map((entry) => entry.sessionId);
const reset = () => {
  for (const id of [...auxWindows.windows.keys()]) auxWindows.remove(id);
  screenLayout.replaceWith(null);
  screenLayout.previous = null;
};

describe('单独成窗:主窗不留占位,摆回之前看的(刘威、yangchichi 12-01)', () => {
  beforeEach(reset);
  afterEach(reset);

  it('它是屏上唯一一块:主窗摆回这屏之前看的那一样,导航跟过去', () => {
    screenLayout.show(s('b'));
    screenLayout.show(s('a'));
    openInWindow(windowed('a'));
    expect(auxWindows.windowOfSession('a')).toBeDefined();
    expect(sessionsOn()).toEqual(['b']);
    expect(appState.navigation.currentViewId).toBe('session');
    expect((appState.navigation.viewParamsStore.session as { sessionId?: string }).sessionId).toBe('b');
  });

  it('之前没有看过别的:回首页,主窗不留一张空的会话页', () => {
    screenLayout.show(s('a'));
    appState.navigation.navigate('session', s('a'));
    openInWindow(windowed('a'));
    expect(sessionsOn()).toEqual([]);
    expect(appState.navigation.currentViewId).toBe('home');
  });

  it('之前看的那一样自己也开在窗里了:不摆它(一样东西只在一处),回首页', () => {
    screenLayout.show(s('b'));
    screenLayout.show(s('a'));
    openInWindow(windowed('b'));
    appState.navigation.navigate('session', s('a'));
    openInWindow(windowed('a'));
    expect(sessionsOn()).toEqual([]);
    expect(appState.navigation.currentViewId).toBe('home');
  });

  it('屏上还有别的块:只收掉它那块', () => {
    screenLayout.show(s('b'));
    screenLayout.showBeside(s('a'));
    openInWindow(windowed('a'));
    expect(sessionsOn()).toEqual(['b']);
  });

  it('keeps the app focused while navigation follows the most recent task on its screen', () => {
    screenLayout.show(s('task'));
    const sessionBlock = screenLayout.blockOfSession('task')!;
    screenLayout.placeAt({ kind: 'app', tabKind: 'fixture.files' }, sessionBlock, 'right');
    const appBlock = screenLayout.blockOfApp('fixture.files')!;
    screenLayout.focus(sessionBlock);
    appState.navigation.navigate('home');

    focusScreenBlock(appBlock);

    expect(screenLayout.focusedBlockId).toBe(appBlock);
    expect(appState.navigation.currentViewId).toBe('session');
    expect(appState.navigation.viewParamsStore.session).toMatchObject(s('task'));
  });

  it('returns to an app-only screen from outside the workspace', () => {
    screenLayout.show({ kind: 'app', tabKind: 'fixture.files' });
    appState.navigation.navigate('home');

    returnToScreen();

    expect(appState.navigation.currentViewId).toBe('screen');
    expect(screenLayout.focusedBlockId).toBe(screenLayout.blockOfApp('fixture.files'));
  });
});

const chat = (chatId: string) => ({ kind: 'chat' as const, chatId });
const blocksOn = () => screenLayout.order.map((blockId) => screenLayout.blocks.get(blockId));

describe('navigation from a standalone conversation list', () => {
  beforeEach(reset);
  afterEach(() => { reset(); vi.restoreAllMocks(); });

  it('changes only this window and retains the group entry beside topics and agents', () => {
    showOnScreen(chat('main'));
    const id = auxWindows.add(chat('group'));
    showInWindow(id, chat('topic'));
    expect(auxWindows.windows.get(id)).toMatchObject({ entry: chat('group'), content: chat('topic') });
    showInWindow(id, windowed('agent'));
    expect(auxWindows.windows.get(id)).toMatchObject({ entry: chat('group'), content: windowed('agent') });
    expect(blocksOn()).toEqual([chat('main')]);
    expect(screenLayout.currentEntry).toBe('chat:main');
    expect(appState.navigation.viewParamsStore.chat).toEqual({ chatId: 'main' });
  });

  it('raises an existing content window on every click without replacing either view', () => {
    showOnScreen(chat('main'));
    const source = auxWindows.add(chat('group'));
    const target = auxWindows.add(chat('topic'));
    const focus = vi.fn();
    auxWindows.setHandle(target, { focus } as unknown as Window);
    showInWindow(source, chat('topic'));
    showInWindow(source, chat('topic'));
    expect(focus).toHaveBeenCalledTimes(2);
    expect(auxWindows.windows.get(source)?.content).toEqual(chat('group'));
    expect(blocksOn()).toEqual([chat('main')]);
  });

  it('raises the main window when it already displays that content', () => {
    showOnScreen(chat('main'));
    const id = auxWindows.add(chat('group'));
    const focus = vi.spyOn(window, 'focus').mockImplementation(() => {});
    showInWindow(id, chat('main'));
    expect(focus).toHaveBeenCalledOnce();
    expect(auxWindows.windows.get(id)?.content).toEqual(chat('group'));
    expect(blocksOn()).toEqual([chat('main')]);
  });

  it('double-click detaches the topic after its first click, leaving the group column in the original window', () => {
    showOnScreen(chat('main'));
    const id = auxWindows.add(chat('group'));
    showInWindow(id, chat('topic'));
    openInWindow(chat('topic'), undefined, id);
    expect(auxWindows.windows.get(id)?.content).toEqual(chat('group'));
    expect(auxWindows.windowOf(chat('topic'))?.id).not.toBe(id);
    expect(auxWindows.windows.size).toBe(2);
    expect(blocksOn()).toEqual([chat('main')]);
  });

  it('does not reopen a window closed while a session was being prepared', () => {
    const id = auxWindows.add(chat('group'));
    auxWindows.remove(id);
    showInWindow(id, windowed('agent'));
    expect(auxWindows.windows.size).toBe(0);
  });
});

describe('一个对话单独成窗(群、话题、私聊;刘威、yangchichi 12-01)', () => {
  beforeEach(reset);
  afterEach(reset);

  it('popping out the current chat leaves the main screen empty even after child focus and close', () => {
    showOnScreen(windowed('previous-task'));
    showOnScreen(chat('previous-group'));
    showOnScreen(chat('work'));
    openInWindow(chat('work'));
    const id = auxWindows.windowOf(chat('work'))!.id;
    windowFocused(id);
    expect(blocksOn()).toEqual([]);
    expect(appState.navigation.currentViewId).toBe('screen');
    windowClosed(id);
    expect(blocksOn()).toEqual([]);
    expect(appState.navigation.currentViewId).toBe('screen');
    showOnScreen(chat('previous-group'));
    expect(blocksOn()).toEqual([chat('previous-group')]);
  });

  it('keeps other groups parked across restart when the last visible chat was detached', () => {
    screenLayout.show(s('a'));
    screenLayout.showBeside(s('b'));
    showOnScreen(chat('work'));
    openInWindow(chat('work'));
    const persisted = JSON.parse(JSON.stringify(screenLayout.snapshot));
    const navigation = appState.navigation;
    const savedRoute = JSON.parse(JSON.stringify(navigation.snapshot));
    reset(); // A new renderer has no live child windows.
    navigation.navigate('home');
    navigation.registerView('screen'); // The renderer registers this route before restoring navigation.
    navigation.restoreSnapshot(savedRoute);
    screenLayout.replaceWith(persisted);
    expect(blocksOn()).toEqual([]);
    expect(auxWindows.windows.size).toBe(0);
    expect(navigation.currentViewId).toBe('screen');
    screenLayout.show(s('b'));
    expect(sessionsOn()).toEqual(['a', 'b']);
  });

  it('并排着的一块:只收掉它那块,别的块不动', () => {
    screenLayout.show(s('b'));
    screenLayout.showBeside(chat('g'));
    openInWindow(chat('g'));
    expect(blocksOn()).toEqual([{ kind: 'session', ...s('b') }]);
  });

  it('它在窗里时再点它那一行:把那扇窗提到前面,主窗不画第二份', () => {
    screenLayout.show(s('b'));
    openInWindow(chat('g'));
    const window = auxWindows.windowOf(chat('g'))!;
    let raised = 0;
    auxWindows.setHandle(window.id, { focus: () => { raised += 1; }, closed: false } as unknown as Window);
    showOnScreen(chat('g'));
    showBesideOnScreen(chat('g'));
    expect(raised).toBe(2);
    expect(blocksOn()).toEqual([{ kind: 'session', ...s('b') }]);
    expect(auxWindows.windows.size).toBe(1);
  });

  it('opening a notification raises its existing child, or opens an unpopped chat on the main screen', () => {
    showOnScreen(chat('work'));
    openInWindow(chat('work'));
    const popped = auxWindows.windowOf(chat('work'))!;
    const focus = vi.fn();
    auxWindows.setHandle(popped.id, { focus, closed: false } as unknown as Window);
    openChatOnScreen('work', false);
    expect(focus).toHaveBeenCalledOnce();
    expect(blocksOn()).toEqual([]);
    expect(auxWindows.windows.size).toBe(1);
    openChatOnScreen('new-message', false);
    expect(blocksOn()).toEqual([chat('new-message')]);
    windowClosed(popped.id);
    expect(blocksOn()).toEqual([chat('new-message')]);
  });

  it('focusing a standalone chat does not change the main navigation or its row', () => {
    screenLayout.show(s('b'));
    openInWindow(chat('g'));
    const id = auxWindows.windowOf(chat('g'))!.id;
    appState.navigation.navigate('session', s('b'));
    windowFocused(id);
    expect(appState.navigation.currentViewId).toBe('session');
    expect(appState.navigation.viewParamsStore.session).toMatchObject(s('b'));
    expect(blocksOn()).toEqual([{ kind: 'session', ...s('b') }]);

    reset();
    appState.navigation.navigate('home');
    openInWindow(chat('h'));
    windowFocused(auxWindows.windowOf(chat('h'))!.id);
    expect(appState.navigation.currentViewId).toBe('home');
  });

  it('拖到窗口外松手的那份带着标题:成窗的只认它是哪一样', () => {
    expect(windowableContent({ ...chat('g'), title: 'G' } as never)).toEqual(chat('g'));
    expect(windowableContent({ kind: 'sample-project' })).toBeNull();
  });
});


describe('split messages stay inside their screen group', () => {
  beforeEach(() => {
    reset();
    publishChatSummaries([
      { id: 'group-a', kind: 'group', name: 'A', first_unread: null, calls: 0 },
      { id: 'group-b', kind: 'group', name: 'B', first_unread: null, calls: 0 },
      { id: 'topic-a', kind: 'topic', source_chat_id: 'group-a', name: 'Topic', first_unread: null, calls: 0 },
    ]);
  });
  afterEach(() => { reset(); publishChatSummaries([]); });
  it('Cmd-click splits a topic from this group, but opens a different group on its own screen', () => {
    showOnScreen(chat('group-a'));
    showBesideOnScreen(chat('topic-a'));
    expect(blocksOn()).toHaveLength(2);
    expect(screenLayout.entry).toBe('chat:group-a');
    showBesideOnScreen(chat('group-b'));
    expect(blocksOn()).toEqual([chat('group-b')]);
    expect(screenLayout.entry).toBe('chat:group-b');
  });
  it('a group App still belongs to that group when another group is Cmd-clicked', () => {
    screenLayout.show({ kind: 'chat-app', chatId: 'group-a', tabKind: 'fixture.file', title: 'File' });
    showBesideOnScreen(chat('group-b'));
    expect(blocksOn()).toEqual([chat('group-b')]);
  });
  it('an unread conversation opens normally until its group is known', () => {
    showOnScreen(chat('group-a'));
    showBesideOnScreen(chat('unread'));
    expect(blocksOn()).toEqual([chat('unread')]);
  });
  it('a different group has neither a drag preview nor a split mutation', () => {
    showOnScreen(chat('group-a'));
    const first = screenLayout.order[0];
    expect(resolveBlockDrop(0, 0, chat('group-b'))).toBeNull();
    expect(placeOnScreen(chat('group-b'), first, 'right')).toBe(false);
    expect(blocksOn()).toEqual([chat('group-a')]);
  });
});
