import { autorun } from 'mobx';
import { expect, it } from 'vitest';
import { type HistoryEntry, NavigationHistoryStore } from './navigation-history-store';

it('starts fresh when removing a session empties the tab history', () => {
  const history = new NavigationHistoryStore();
  const tab = { kind: 'tab', projectId: 'p', sessionId: 'removed', tabId: 'chat' } as const;
  history.push(tab);
  history.prune((entry) => entry.kind === 'tab' && entry.sessionId === tab.sessionId);

  const first = { ...tab, sessionId: 'next' };
  history.push(first);
  expect(history.canGoBack).toBe(false);
  expect(history.canGoForward).toBe(false);
  const second = { ...first, tabId: 'file' };
  history.push(second);
  const visited: HistoryEntry[] = [];
  history.back((entry) => visited.push(entry));
  history.forward((entry) => visited.push(entry));
  expect(visited).toEqual([first, second]);
});

it('disables an observed Forward when only the next session goes away', () => {
  const history = new NavigationHistoryStore();
  const first = { kind: 'tab', projectId: 'p', sessionId: 'a', tabId: 'chat' } as const;
  history.push(first);
  history.push({ ...first, sessionId: 'b' });
  history.back(() => undefined);
  const states: boolean[] = [];
  const stop = autorun(() => { states.push(history.canGoForward); });
  try {
    history.prune((entry) => entry.kind === 'tab' && entry.sessionId === 'b');
    history.forward(() => { throw new Error('Unexpected forward navigation'); });
    expect(states).toEqual([true, false]);
    expect(history.index).toBe(0);
  } finally {
    stop();
  }
});

it('a visit to a session is one step: its first tab fills it in, a later tab is a step of its own', () => {
  const history = new NavigationHistoryStore();
  const visit = (sessionId: string) => history.push({ kind: 'tab', projectId: 'p', sessionId });
  visit('a');
  history.showSessionTab('p', 'a', 'chat', true);
  expect(history.entries).toEqual([{ kind: 'tab', projectId: 'p', sessionId: 'a', tabId: 'chat' }]);
  history.showSessionTab('p', 'a', 'file', true);
  visit('a');
  expect(history.entries.map((entry) => entry.kind === 'tab' && entry.tabId)).toEqual(['chat', 'file']);
  visit('b');
  visit('a');
  expect(history.entries.at(-1)).toEqual({ kind: 'tab', projectId: 'p', sessionId: 'a', tabId: 'file' });
});
