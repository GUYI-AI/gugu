// @vitest-environment jsdom
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearChatRemovalFacts, publishChatRemovalFacts } from '@/lib/chatRemovalBridge';
import { navigateBack } from '@renderer/lib/components/nav-buttons';
import { appState } from '@renderer/lib/stores/app-state';
import { screenLayout } from './screen-layout';
import { ensureScreenLayoutSync, showOnScreen } from './screen-layout-actions';
import { setupNavigationGuards } from './view-registry';

vi.mock('@/lib/replica', async (original) => ({ ...(await original<object>()), replicaAccount: () => ({ id: 'me', live: true }) }));
// jsdom has no CSS.escape (block lookups escape their ids).
globalThis.CSS ??= { escape: (value: string) => value } as typeof CSS;

const { navigation, history } = appState;
const open = (chatId: string) => showOnScreen({ kind: 'chat', chatId });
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
