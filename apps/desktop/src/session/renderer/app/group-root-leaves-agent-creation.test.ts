// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readComposerVerb, setComposerVerb, takeComposerCarry } from '@/lib/composerVerbBridge';
import { composerDrafts } from '@renderer/features/sessions/composer-drafts';
import { sessionDispatchDraftKey } from '@renderer/features/sessions/composer-verb-tag';
import { leaveCreationWithGroup, navigateToGroupRoot, showGroupOnScreen, showInWindow } from './screen-layout-actions';
import { auxWindows } from './aux-windows';
import { accountProjectsStore } from '@renderer/features/projects/stores/account-projects-store';
import { projectDraftKey } from '@renderer/features/sessions/composer-drafts';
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

describe('leaving the group ends the creation started in it', () => {
  afterEach(() => {
    for (const id of [...auxWindows.windows.keys()]) auxWindows.remove(id);
    for (const id of ['g1', 'g2']) setComposerVerb(id, null);
    composerDrafts.discard(sessionDispatchDraftKey('g1'));
    composerDrafts.discard(projectDraftKey('p1'));
    screenLayout.replaceWith(null);
    vi.restoreAllMocks();
  });

  it('creates inside the standalone group, keeps the main view, and leaves creation when that window switches to a topic', () => {
    showGroupOnScreen('g2');
    const id = auxWindows.add({ kind: 'chat', chatId: 'g1' });
    const stop = leaveCreationWithGroup();
    try {
      setComposerVerb('g1', 'task', '', creating);
      showGroupOnScreen('g1', false, id);
      expect(readComposerVerb('g1')).toBe('task');
      expect(screenLayout.blockOf({ kind: 'chat', chatId: 'g2' })).not.toBeNull();
      composerDrafts.set(sessionDispatchDraftKey('g1'), 'draft from the pop-out');
      showInWindow(id, { kind: 'chat', chatId: 'topic' });
      expect(readComposerVerb('g1')).toBeNull();
      expect(composerDrafts.get(sessionDispatchDraftKey('g1'))).toBe('draft from the pop-out');
    } finally { stop(); }
  });

  it('switching to another conversation and back shows the chat; the words wait in the draft for the next 「创建 Agent」', () => {
    const stop = leaveCreationWithGroup();
    showGroupOnScreen('g1');
    setComposerVerb('g1', 'task', '', creating);
    composerDrafts.set(sessionDispatchDraftKey('g1'), 'look at the failing test');
    showGroupOnScreen('g2');
    showGroupOnScreen('g1');
    expect(readComposerVerb('g1')).toBeNull();
    expect(composerDrafts.get(sessionDispatchDraftKey('g1'))).toBe('look at the failing test');
    // 「创建 Agent」 again: the creation is back, with the words.
    setComposerVerb('g1', 'task', '', creating);
    expect(readComposerVerb('g1')).toBe('task');
    expect(composerDrafts.get(sessionDispatchDraftKey('g1'))).toBe('look at the failing test');
    stop();
  });

  it("a project's group: leaving its block ends the new task (no floating folder card on return); the group's own block is not leaving", () => {
    vi.spyOn(accountProjectsStore, 'projectOfLocal').mockImplementation((id: string) => (id === 'p1' ? { chatId: 'g1' } : undefined) as ReturnType<typeof accountProjectsStore.projectOfLocal>);
    const stop = leaveCreationWithGroup();
    screenLayout.show({ kind: 'project', projectId: 'p1' });
    setComposerVerb('g1', 'task');
    composerDrafts.set(projectDraftKey('p1'), 'half a task');
    // The group's 「创建 Agent」 shows the same group as a conversation block: still on screen, the creation stays.
    showGroupOnScreen('g1');
    expect(readComposerVerb('g1')).toBe('task');
    screenLayout.show({ kind: 'project', projectId: 'p1' });
    showGroupOnScreen('g2');
    expect(readComposerVerb('g1')).toBeNull();
    expect(composerDrafts.get(projectDraftKey('p1'))).toBe('half a task');
    stop();
  });

  it('keeps creation in the visible split pane and ends it only for the group whose pane closes', () => {
    const stop = leaveCreationWithGroup();
    try {
      showGroupOnScreen('g1');
      setComposerVerb('g1', 'task', '', creating);
      expect(screenLayout.showBeside({ kind: 'chat', chatId: 'g2' })).toBe(true);
      setComposerVerb('g2', 'task', '', creating);
      expect(readComposerVerb('g1')).toBe('task');

      const first = screenLayout.blockOf({ kind: 'chat', chatId: 'g1' })!;
      expect(screenLayout.close(first)).toBe(true);
      expect(readComposerVerb('g1')).toBeNull();
      expect(readComposerVerb('g2')).toBe('task');
    } finally { stop(); }
  });

  it('keeps creation until the last visible block for the same project group closes', () => {
    vi.spyOn(accountProjectsStore, 'projectOfLocal').mockImplementation((id: string) => (id === 'p1' ? { chatId: 'g1' } : undefined) as ReturnType<typeof accountProjectsStore.projectOfLocal>);
    const stop = leaveCreationWithGroup();
    try {
      screenLayout.show({ kind: 'project', projectId: 'p1' });
      setComposerVerb('g1', 'task');
      expect(screenLayout.showBeside({ kind: 'chat', chatId: 'g1' })).toBe(true);
      const project = screenLayout.blockOf({ kind: 'project', projectId: 'p1' })!;
      expect(screenLayout.close(project)).toBe(true);
      expect(readComposerVerb('g1')).toBe('task');

      screenLayout.replaceWith(null);
      expect(readComposerVerb('g1')).toBeNull();
    } finally { stop(); }
  });
});
