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
