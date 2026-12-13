// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { appState } from '@renderer/lib/stores/app-state';
import { auxWindows } from '@renderer/app/aux-windows';
import { screenLayout } from '@renderer/app/screen-layout';
import { publishChatSummaries } from '@/lib/chatSummariesBridge';
import { leaveSessionView } from './leave-session-view';

// jsdom has no CSS.escape (block lookups escape their ids).
globalThis.CSS ??= { escape: (value: string) => value } as typeof CSS;

const chat = (chatId: string) => ({ kind: 'chat' as const, chatId });
const session = (sessionId: string) => ({ kind: 'session' as const, projectId: 'p', sessionId });
const blocksOn = () => screenLayout.order.map((blockId) => screenLayout.blocks.get(blockId));
const reset = () => {
  for (const id of [...auxWindows.windows.keys()]) auxWindows.remove(id);
  screenLayout.replaceWith(null);
  screenLayout.previous = null;
};
const viewing = (sessionId: string) => appState.navigation.navigate('session', { projectId: 'p', sessionId });

describe('leaving an archived agent: where the person lands', () => {
  beforeEach(() => {
    reset();
    publishChatSummaries([{ id: 'group', kind: 'group', name: 'Group', first_unread: null, calls: 0 }]);
  });
  afterEach(() => { reset(); publishChatSummaries([]); });

  it('an agent opened in a group\'s screen: back to that group, not the new-agent page', () => {
    screenLayout.show(chat('group'));
    screenLayout.withinEntry(() => screenLayout.show(session('agent')));
    viewing('agent');
    leaveSessionView('agent');
    expect(blocksOn()).toEqual([chat('group')]);
    expect(screenLayout.currentEntry).toBe('chat:group');
    expect(appState.navigation.currentViewId).toBe('chat');
    expect(appState.navigation.viewParamsStore.chat).toEqual({ chatId: 'group' });
  });

  it('an agent on its own screen: no chat selected, not the new-agent page', () => {
    screenLayout.show(session('agent'));
    viewing('agent');
    leaveSessionView('agent');
    expect(blocksOn()).toEqual([]);
    expect(appState.navigation.currentViewId).toBe('screen');
    expect(appState.navigation.pageViewId).toBe('screen');
  });

  it('returns to creation when leaving a failed new agent', () => {
    screenLayout.show(session('agent'));
    viewing('agent');
    leaveSessionView('agent', 'new-session');
    expect(blocksOn()).toEqual([]);
    expect(appState.navigation.currentViewId).toBe('new-session');
  });

  it('a screen with other blocks: only its block goes and the screen stays', () => {
    screenLayout.show(session('other'));
    screenLayout.showBeside({ projectId: 'p', sessionId: 'agent' });
    viewing('agent');
    leaveSessionView('agent');
    expect(blocksOn()).toEqual([session('other')]);
    expect(appState.navigation.currentViewId).toBe('session');
    expect((appState.navigation.viewParamsStore.session as { sessionId?: string }).sessionId).toBe('other');
  });
});
