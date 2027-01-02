// @vitest-environment jsdom
import { autorun } from 'mobx';
import { UI_EVENTS } from '@/lib/uiEvents';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearChatRemovalFacts, publishChatRemovalFacts } from '@/lib/chatRemovalBridge';
import { navigateBack, navigateForward } from '@renderer/lib/components/nav-buttons';
import { openChatOnScreen } from '@renderer/features/chats/open-chat';
import { appState } from '@renderer/lib/stores/app-state';
import { auxWindows } from './aux-windows';
import { screenLayout } from './screen-layout';
import {
  closeScreenBlock, ensureScreenLayoutSync, focusScreenBlock, openInWindow, showOnScreen, showSessionBeside, stayInEntry, windowFocused,
} from './screen-layout-actions';
import { setupNavigationGuards } from './view-registry';

vi.mock('@/lib/replica', async (original) => ({ ...(await original<object>()), replicaAccount: () => ({ id: 'me', live: true }) }));
// jsdom has no CSS.escape (block lookups escape their ids).
globalThis.CSS ??= { escape: (value: string) => value } as typeof CSS;

const { navigation, history } = appState;
const open = (chatId: string) => openChatOnScreen(chatId, false);
const back = () => navigateBack(history.canGoBack);
const at = () => (navigation.currentViewId === 'chat' ? navigation.viewParamsStore.chat?.chatId : navigation.currentViewId);
const onScreen = () => [...screenLayout.blocks.values()].flatMap((block) => (block.kind === 'chat' ? [block.chatId] : []));

describe('each chat is a step of the back stack', () => {
  beforeEach(() => {
    setupNavigationGuards();
    navigation.forgetAccount();
    history.forgetAccount();
    screenLayout.replaceWith(null);
    clearChatRemovalFacts();
    ensureScreenLayoutSync();
  });
  afterAll(clearChatRemovalFacts);

  it('reveals each committed page and the same conversation on re-entry', () => {
    const reveal = vi.fn();
    window.addEventListener(UI_EVENTS.revealWorkspace, reveal);
    try {
      open('group');
      open('topic');
      open('topic');
      expect(reveal).toHaveBeenCalledTimes(3);
      navigation.updateViewParams('chat', { chatId: 'topic' });
      expect(reveal).toHaveBeenCalledTimes(3);
      navigation.navigate('new-session');
      navigation.navigate('automations');
      back();
      expect(reveal).toHaveBeenCalledTimes(6);
    } finally {
      window.removeEventListener(UI_EVENTS.revealWorkspace, reveal);
    }
  });

  it('one group, another, the new-agent page: Back goes to the second, then the first', () => {
    open('a');
    open('b');
    navigation.navigate('new-session');
    back();
    expect(at()).toBe('b');
    expect(onScreen()).toEqual(['b']);
    back();
    expect(at()).toBe('a');
    expect(onScreen()).toEqual(['a']);
  });

  it('the same group opened again is no other step', () => {
    open('a');
    open('b');
    open('b');
    back();
    expect(at()).toBe('a');
  });

  it.each(['elsewhere', 'in it'])('a group gone for good while the person is %s: Back passes it by', (where) => {
    open('a');
    open('gone');
    if (where === 'elsewhere') open('b');
    publishChatRemovalFacts('me', (chatId) => chatId === 'gone');
    navigation.navigate('new-session');
    const seen: unknown[] = [];
    while (history.canGoBack) {
      back();
      seen.push(at());
    }
    expect(seen).not.toContain('gone');
    expect(seen).toContain('a');
    expect(onScreen()).not.toContain('gone');
  });

  it('a group gone between two visits to another: Back and Forward go on from where the person is', () => {
    open('first');
    open('a');
    open('gone');
    open('a');
    open('c');
    back();
    publishChatRemovalFacts('me', (chatId) => chatId === 'gone');
    expect(at()).toBe('a');
    expect(history.canGoForward).toBe(true);
    back();
    expect(at()).toBe('first');
  });

  it('a group only missing from a list that has not loaded keeps its step', () => {
    open('a');
    navigation.navigate('new-session');
    publishChatRemovalFacts('me', () => false);
    back();
    expect(at()).toBe('a');
  });
});

describe('the window following what is on screen is no step', () => {
  const session = (sessionId: string) => ({ projectId: 'p', sessionId });
  const visit = (sessionId: string) => {
    screenLayout.show({ kind: 'session', ...session(sessionId) });
    navigation.navigate('session', session(sessionId));
  };
  const sessionAt = () => navigation.viewParamsStore.session?.sessionId;

  beforeEach(() => {
    setupNavigationGuards();
    navigation.forgetAccount();
    history.forgetAccount();
    screenLayout.replaceWith(null);
    for (const id of [...auxWindows.windows.keys()]) auxWindows.remove(id);
    ensureScreenLayoutSync();
  });

  it('focus moving between the blocks of a split, and closing one, add no step', () => {
    open('a');
    visit('s');
    showSessionBeside(session('t'));
    const [first, second] = screenLayout.order;
    for (const block of [first!, second!, first!]) focusScreenBlock(block);
    closeScreenBlock(first!);
    expect(sessionAt()).toBe('t');
    back();
    expect(sessionAt()).toBe('s');
    back();
    expect(at()).toBe('a');
  });

  it('a split pane closed, leaving the window at the step before the cursor: the first Back already moves', () => {
    visit('a');
    visit('b');
    visit('a');
    showSessionBeside(session('b'));
    closeScreenBlock(screenLayout.blockOfSession('b')!);
    expect(sessionAt()).toBe('a');
    back();
    expect(sessionAt()).toBe('b');
  });

  it('focus moved back to the first pane: Back passes that pane by, and Forward does the same on the way up', () => {
    visit('a');
    visit('b');
    visit('a');
    showSessionBeside(session('b'));
    focusScreenBlock(screenLayout.blockOfSession('a')!);
    back();
    expect(sessionAt()).toBe('b');
    expect(history.canGoForward).toBe(true);
    navigateForward(history.canGoForward);
    expect(sessionAt()).toBe('a');
  });

  it('nothing but the place you are on behind the cursor: Back is off', () => {
    navigation.restoreSnapshot({ currentViewId: 'session', viewParams: { session: session('a') } });
    visit('b');
    expect(history.canGoBack).toBe(true);
    navigation.navigateTransient('session', session('a'));
    expect(history.canGoBack).toBe(false);
  });

  it('a step is where the person ends up, however many moves it takes', () => {
    visit('a');
    history.step(() => {
      showOnScreen({ kind: 'chat', chatId: 'g' });
      navigation.navigate('session', session('b'));
    });
    back();
    expect(sessionAt()).toBe('a');
  });

  it('the window following to a new place moves the step it is on there, not a step of its own', () => {
    visit('a');
    visit('b');
    navigation.navigateTransient('session', session('c'));
    back();
    expect(sessionAt()).toBe('a');
    navigateForward(history.canGoForward);
    expect(sessionAt()).toBe('c');
  });

  it('a Back button watching since before the first step turns on with it', () => {
    const seen: boolean[] = [];
    const stop = autorun(() => seen.push(history.canGoBack));
    visit('a');
    visit('b');
    stop();
    expect(seen.at(-1)).toBe(true);
  });

  // A row brings back what was last opened inside it; the step recorded for the row's own page is that page.
  it.each([
    ['a group', { kind: 'chat', chatId: 'g' } as const],
    ['an agent', { kind: 'session', ...session('g') } as const],
  ])('Back onto %s shows it, not what was last opened inside it', (_what, row) => {
    const inside = { kind: 'session', ...session('inside') } as const;
    const shown = () => [...screenLayout.blocks.values()];
    history.step(() => showOnScreen(row));
    history.step(() => stayInEntry(() => showOnScreen(inside)));
    open('elsewhere');
    back();
    expect(shown()).toEqual([inside]);
    back();
    expect(shown()).toEqual([row]);
    navigateForward(history.canGoForward);
    expect(shown()).toEqual([inside]);
    navigateForward(history.canGoForward);
    expect(shown()).toEqual([{ kind: 'chat', chatId: 'elsewhere' }]);
  });

  it('keeps the main panel when a native task window gains and loses focus, until an explicit visit', () => {
    open('main');
    openInWindow({ kind: 'session', ...session('child') });
    const id = auxWindows.windowOfSession('child')!.id;
    const reveal = vi.fn();
    window.addEventListener(UI_EVENTS.revealWorkspace, reveal);
    try {
      windowFocused(id);
      expect(sessionAt()).toBe('child');
      window.dispatchEvent(new Event('focus'));
      expect(at()).toBe('main');
      expect(reveal).not.toHaveBeenCalled();
      open('main');
      expect(reveal).toHaveBeenCalledOnce();
    } finally {
      window.removeEventListener(UI_EVENTS.revealWorkspace, reveal);
      auxWindows.remove(id);
    }
  });

  it('a session in a window of its own: going to it and back any number of times adds no step', () => {
    open('a');
    visit('s');
    openInWindow({ kind: 'session', ...session('t') });
    const id = auxWindows.windowOfSession('t')!.id;
    for (let i = 0; i < 3; i += 1) {
      windowFocused(id);
      expect(sessionAt()).toBe('t');
      window.dispatchEvent(new Event('focus'));
      expect(sessionAt()).toBe('s');
    }
    back();
    expect(at()).toBe('a');
  });
});
