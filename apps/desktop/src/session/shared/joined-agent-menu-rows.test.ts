import { describe, expect, it } from 'vitest';
import { sessionMenu, type SessionMenuAction } from '@renderer/lib/session-menu';
import { homeGroupOf } from '@renderer/features/sidebar/inner-sidebar-scope';
import type { ChatSummary } from '@/lib/chatSummariesBridge';
import { removeOwnAgentPrompt } from '@/lib/confirmDanger';

const handled = new Set<SessionMenuAction>(['pin', 'sidebar-pin', 'rename', 'archive', 'go-to-group', 'remove-from-group', 'fork', 'copy-id', 'leave-split', 'open-window']);

describe('the row of my agent from another group (「其他群加入」, owner 12-06)', () => {
  it('offers going to its group and taking it out of this one, not archive', () => {
    const items = sessionMenu('sidebar-row', { pinned: false, sidebarPin: null, joined: { homeName: 'Planning' } }, handled);
    expect(items.some((item) => item.id === 'archive')).toBe(false);
    expect(items.find((item) => item.id === 'go-to-group')).toMatchObject({ label: { ns: 'session', key: 'sidebar.goToGroup', params: { name: 'Planning' } }, icon: 'go' });
    expect(items.find((item) => item.id === 'remove-from-group')).toMatchObject({ label: { ns: 'session', key: 'sidebar.removeFromThisGroup' }, fold: true, danger: true });
  });

  it('has no way to its group when I am no longer in it; every other row still archives', () => {
    const away = sessionMenu('sidebar-row', { pinned: false, sidebarPin: null, joined: { homeName: null } }, handled);
    expect(away.map((item) => item.id)).not.toContain('go-to-group');
    expect(away.map((item) => item.id)).toContain('remove-from-group');
    const own = sessionMenu('sidebar-row', { pinned: false, sidebarPin: null }, handled).map((item) => item.id);
    expect(own).toContain('archive');
    expect(own).not.toContain('remove-from-group');
  });

  it('its group: the group it was created in, a topic\'s group for a topic, none outside my groups', () => {
    const summary = (over: Partial<ChatSummary>) => ({ name: null, kind: 'group', sourceChatId: null, ...over }) as ChatSummary;
    const summaries = new Map<string, ChatSummary>([
      ['g', summary({ name: 'Planning' })],
      ['aliased', summary({ name: 'Raw', alias: 'Mine' })],
      ['t', summary({ kind: 'topic', name: 'A topic', sourceChatId: 'g' })],
      ['dm', summary({ kind: 'dm' })],
    ]);
    expect(homeGroupOf('g', summaries)).toEqual({ chatId: 'g', name: 'Planning' });
    expect(homeGroupOf('aliased', summaries)).toEqual({ chatId: 'aliased', name: 'Mine' });
    expect(homeGroupOf('t', summaries)).toEqual({ chatId: 'g', name: 'Planning' });
    expect(homeGroupOf('dm', summaries)).toBeNull();
    expect(homeGroupOf('left-it', summaries)).toBeNull();
    expect(homeGroupOf(null, summaries)).toBeNull();
  });

  it('asks before taking it out: it stays in its own group, said only when that is another group I am in', () => {
    // The test catalog answers with keys: the prompt is read by which texts it carries.
    expect(removeOwnAgentPrompt('Scout', 'Planning')).toEqual({ title: 'group.memberList.removeOwnAgentTitle', description: 'group.memberList.removeOwnAgentStays', confirmLabel: 'group.memberList.removeOwnAgentConfirm' });
    expect(removeOwnAgentPrompt('Scout', null)).toEqual({ title: 'group.memberList.removeOwnAgentTitle', confirmLabel: 'group.memberList.removeOwnAgentConfirm' });
  });
});
