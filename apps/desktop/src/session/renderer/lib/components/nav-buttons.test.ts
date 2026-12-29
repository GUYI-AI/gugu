// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { screenLayout } from '@renderer/app/screen-layout';
import { setupNavigationGuards } from '@renderer/app/view-registry';
import { leaveSessionView } from '@renderer/features/sessions/leave-session-view';
import { appState } from '@renderer/lib/stores/app-state';
import { navigateBack, togglePage } from './nav-buttons';

// jsdom has no CSS.escape (block lookups escape their ids).
globalThis.CSS ??= { escape: (value: string) => value } as typeof CSS;

const { navigation, history } = appState;
const session = (sessionId: string) => ({ projectId: 'p', sessionId });
const view = () => navigation.currentViewId;

/** Opening a session; the first time, its view model then reports the tab it shows (workspace-view-model). */
function openSession(sessionId: string, first: boolean) {
  screenLayout.show({ kind: 'session', ...session(sessionId) });
  navigation.navigate('session', session(sessionId));
  if (first) history.showSessionTab('p', sessionId, 'chat', true);
}
const sessionAt = () => navigation.viewParamsStore.session?.sessionId;
const back = () => navigateBack(history.canGoBack);

describe('each visit to a session is a step of the back stack', () => {
  beforeEach(() => {
    setupNavigationGuards();
    screenLayout.replaceWith(null);
    navigation.forgetAccount();
    history.forgetAccount();
  });

  it('one session, another, the first again: Back goes to the second, then the first', () => {
    openSession('a', true);
    openSession('b', true);
    openSession('a', false);
    back();
    expect(sessionAt()).toBe('b');
    back();
    expect(sessionAt()).toBe('a');
    back();
    expect(view()).toBe('home');
  });

  it('a group, a session, another group: Back goes to the session, also on a second visit to it', () => {
    openSession('s', true);
    navigation.navigate('chat', { chatId: 'g' });
    openSession('s', false);
    navigation.navigate('chat', { chatId: 'h' });
    back();
    expect(view()).toBe('session');
  });

  it('the session you are on, opened again, is no other step', () => {
    openSession('a', true);
    openSession('b', true);
    openSession('b', false);
    back();
    expect(sessionAt()).toBe('a');
  });

  it('a tab changed in a session you are not looking at adds no step', () => {
    openSession('a', true);
    navigation.navigate('new-session');
    history.showSessionTab('p', 'a', 'file', false);
    back();
    expect(sessionAt()).toBe('a');
    back();
    expect(view()).toBe('home');
  });
});

describe('the page toggles at the foot of the sidebar (已安排, 会话历史)', () => {
  beforeEach(() => {
    setupNavigationGuards();
    screenLayout.replaceWith(null);
    navigation.forgetAccount();
    history.forgetAccount();
  });

  it.each(['automations', 'session-history'] as const)('%s: opens, and pressed again returns to the page before it', (page) => {
    navigation.navigate('new-session');
    togglePage(page);
    expect(view()).toBe(page);
    togglePage(page);
    expect(view()).toBe('new-session');
  });

  it('from one to the other and out: either button returns to the page before both, however often they were pressed', () => {
    navigation.navigate('new-session');
    for (let i = 0; i < 3; i += 1) {
      togglePage('automations');
      togglePage('session-history');
    }
    togglePage('session-history');
    expect(view()).toBe('new-session');
    togglePage('session-history');
    togglePage('automations');
    togglePage('automations');
    expect(view()).toBe('new-session');
  });

  it('returns to the session that was shown last, also on a second visit to it', () => {
    openSession('a', true);
    openSession('b', true);
    openSession('a', false);
    togglePage('automations');
    togglePage('automations');
    expect(view()).toBe('session');
    expect(navigation.viewParamsStore.session).toEqual(session('a'));
  });

  it('the session it was opened from archived meanwhile: the empty screen, or what else the screen shows', () => {
    openSession('a', true);
    togglePage('automations');
    leaveSessionView('a');
    expect(view()).toBe('automations');
    togglePage('automations');
    expect(view()).toBe('screen');

    openSession('b', true);
    screenLayout.showBeside(session('c'));
    togglePage('session-history');
    leaveSessionView('b');
    togglePage('session-history');
    expect(view()).toBe('session');
    expect(navigation.viewParamsStore.session).toEqual(session('c'));
  });

  it('returns to the group it was opened from', () => {
    screenLayout.show({ kind: 'chat', chatId: 'group' });
    navigation.navigate('chat', { chatId: 'group' });
    togglePage('session-history');
    togglePage('session-history');
    expect(view()).toBe('chat');
    expect(navigation.viewParamsStore.chat).toEqual({ chatId: 'group' });
  });

  it('launched onto one, with no step to go back to: its button still leaves it', () => {
    navigation.restoreSnapshot({ currentViewId: 'session-history', viewParams: {} });
    togglePage('session-history');
    expect(view()).toBe('home');
  });

  it('a market opened over the page is not what its button returns to', () => {
    navigation.navigate('new-session');
    togglePage('automations');
    navigation.navigate('apps');
    navigation.navigate('automations');
    togglePage('automations');
    expect(view()).toBe('new-session');
  });

  it('leaving is a step back: Back goes to the page before the one returned to, Forward has the page again', () => {
    navigation.navigate('new-session');
    togglePage('automations');
    togglePage('automations');
    expect(history.canGoForward).toBe(true);
    navigateBack(history.canGoBack);
    expect(view()).toBe('home');
  });
});
