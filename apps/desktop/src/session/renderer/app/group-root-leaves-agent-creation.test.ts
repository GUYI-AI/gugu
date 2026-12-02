// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readComposerVerb, setComposerVerb, takeComposerCarry } from '@/lib/composerVerbBridge';
import { composerDrafts } from '@renderer/features/sessions/composer-drafts';
import { sessionDispatchDraftKey } from '@renderer/features/sessions/composer-verb-tag';
import { navigateToGroupRoot, showGroupOnScreen } from './screen-layout-actions';
import { screenLayout } from './screen-layout';
import { returnToChatOnScreen } from '@renderer/features/chats/open-chat';
// Modules here read the store through app-state-ref, which app-state binds when it loads; this test loaded app-state
// only through remote-hosts-store, so load it here as before.
import '@renderer/lib/stores/app-state';

vi.mock('@/lib/replica', async (original) => ({ ...(await original<typeof import('@/lib/replica')>()), replicaAccount: () => ({ id: 'me', live: true }) }));

const creating = { name: 'Planning', joinable: true, inGroup: true };

describe('the group itself is its timeline', () => {
  afterEach(() => {
    setComposerVerb('g1', null);
    takeComposerCarry('g1');
    screenLayout.replaceWith(null);
  });

  it('going back to the group while creating an agent in it leaves the creation; typed words go back to the group composer', () => {
    showGroupOnScreen('g1');
    setComposerVerb('g1', 'task', '', creating);
    composerDrafts.set(sessionDispatchDraftKey('g1'), 'look at the failing test');
    // The group is already the screen: nothing in the layout changes, the timeline must still come back.
    navigateToGroupRoot('g1');
    expect(readComposerVerb('g1')).toBeNull();
    expect(composerDrafts.get(sessionDispatchDraftKey('g1'))).toBe('');
    expect(takeComposerCarry('g1')).toBe('look at the failing test');
  });

  it('showing the group for creation keeps the creation open', () => {
    setComposerVerb('g1', 'task', '', creating);
    showGroupOnScreen('g1');
    expect(readComposerVerb('g1')).toBe('task');
  });

  it("clicking the open group's own row again is the same way back: creation is left", () => {
    showGroupOnScreen('g1');
    setComposerVerb('g1', 'task', '', creating);
    returnToChatOnScreen('g1');
    expect(readComposerVerb('g1')).toBeNull();
  });
});
