// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { appState } from '@renderer/lib/stores/app-state';
import type { HistoryEntry } from '@renderer/lib/stores/navigation-history-store';
import { auxWindows } from './aux-windows';
import { openInWindow } from './screen-layout-actions';
import { screenLayout } from './screen-layout';

// jsdom has no CSS.escape (block lookups escape their ids).
globalThis.CSS ??= { escape: (value: string) => value } as typeof CSS;

const s = (sessionId: string) => ({ projectId: 'p', sessionId });
const sessionStep = (sessionId: string): HistoryEntry => ({ kind: 'view', viewId: 'session', params: s(sessionId) } as HistoryEntry);
const tabStep = (sessionId: string): HistoryEntry => ({ kind: 'tab', ...s(sessionId), tabId: 'details' });
const shownSession = () => (appState.navigation.viewParamsStore.session as { sessionId?: string } | undefined)?.sessionId;
const reset = () => {
  for (const id of [...auxWindows.windows.keys()]) auxWindows.remove(id);
  screenLayout.replaceWith(null);
  appState.history.entries.splice(0);
  appState.history.index = -1;
};

describe('单独成窗:主窗不留占位,回到之前看的(刘威、yangchichi 12-01)', () => {
  beforeEach(reset);
  afterEach(reset);

  it('它是屏上唯一一块:主窗退回它之前看的那一步,跳过还是它的那几步(它的页签)', () => {
    for (const step of [sessionStep('b'), sessionStep('a'), tabStep('a')]) appState.history.push(step);
    screenLayout.show(s('a'));
    openInWindow({ kind: 'session', ...s('a') });
    expect(auxWindows.windowOfSession('a')).toBeDefined();
    expect(appState.navigation.currentViewId).toBe('session');
    expect(shownSession()).toBe('b');
    expect(appState.history.index).toBe(0);
  });

  it('之前没有看过别的:回首页', () => {
    appState.history.push(sessionStep('a'));
    screenLayout.show(s('a'));
    openInWindow({ kind: 'session', ...s('a') });
    expect(appState.navigation.currentViewId).toBe('home');
  });

  it('屏上还有别的块:只收掉它那块,导航不退', () => {
    for (const step of [sessionStep('b'), sessionStep('a')]) appState.history.push(step);
    screenLayout.show(s('b'));
    screenLayout.showBeside(s('a'));
    openInWindow({ kind: 'session', ...s('a') });
    expect(screenLayout.sessions.map((entry) => entry.sessionId)).toEqual(['b']);
    expect(appState.history.index).toBe(1);
  });
});
