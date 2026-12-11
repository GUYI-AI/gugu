// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { requestComposerEntryFocus } from '@/lib/composerEntryFocus';
import { screenLayout } from '@renderer/app/screen-layout';
import { openChatOnScreen } from './open-chat';
import '@renderer/lib/stores/app-state';

vi.mock('@/lib/composerEntryFocus', () => ({ requestComposerEntryFocus: vi.fn() }));

afterEach(() => screenLayout.replaceWith(null));

it('the keyboard goes to what the group reopens on: the agent left open in it, else its own timeline', () => {
  openChatOnScreen('g1', false);
  expect(requestComposerEntryFocus).toHaveBeenLastCalledWith('chat:g1');
  screenLayout.withinEntry(() => screenLayout.show({ kind: 'session', projectId: 'p1', sessionId: 's1' }));
  openChatOnScreen('g2', false);
  expect(requestComposerEntryFocus).toHaveBeenLastCalledWith('chat:g2');
  openChatOnScreen('g1', false);
  expect(screenLayout.focusedSession?.sessionId).toBe('s1');
  expect(requestComposerEntryFocus).toHaveBeenLastCalledWith('session:s1');
});
