import { expect, it } from 'vitest';
import type { ChatSummary } from '@/lib/chatSummariesBridge';
import { agentFamilies, type ChatAgentEntry } from '@renderer/features/sidebar/chat-agents';
import { groupAgentSessions } from '@renderer/features/sidebar/group-agent-rows';

const chats = new Map<string, ChatSummary>([
  ['group', { kind: 'group', name: 'Group', alias: 'My project' } as ChatSummary],
  ['topic', { kind: 'topic', sourceChatId: 'group' } as ChatSummary],
  ['dm', { kind: 'dm' } as ChatSummary],
  ['old', { kind: 'group', name: 'Archived' } as ChatSummary],
]);
const entry = (id: string, data: Partial<ChatAgentEntry> = {}): ChatAgentEntry =>
  ({ id, projectId: 'project', agentUserId: id, time: 1, bornInChatId: 'group', ...data });
const rows = (...entries: ChatAgentEntry[]) => groupAgentSessions(agentFamilies(entries), chats, new Set(['old']));

it('follows the topic to the group and the child to its parent, once per agent', () => {
  const result = rows(
    entry('first', { agentUserId: 'writer', bornInChatId: 'old' }),
    entry('latest', { agentUserId: 'writer', time: 5, bornInChatId: 'topic' }),
    entry('copy', { agentUserId: 'writer', parentSessionId: 'latest', time: 8 }),
    entry('child', { parentSessionId: 'latest', bornInChatId: null }),
  );
  expect(result.map(({ entry }) => entry.id)).toEqual(['latest', 'child']);
  expect(result.map(({ home }) => home.name)).toEqual(['My project', 'My project']);
});

it.each(['left', 'old', 'dm'])('prefers the latest valid group when a newer session was created in %s', bornInChatId => {
  const result = rows(
    entry('first', { agentUserId: 'writer' }),
    entry('kept', { agentUserId: 'writer', time: 3 }),
    entry('latest', { agentUserId: 'writer', time: 5, bornInChatId }),
  );
  expect(result.map(({ entry }) => entry.id)).toEqual(['kept']);
});

it('leaves out unbound, archived, departed, private and cyclic sessions', () => {
  expect(rows(
    entry('unbound', { agentUserId: undefined }),
    entry('archived', { bornInChatId: 'old' }),
    entry('gone', { bornInChatId: 'left' }),
    entry('private', { bornInChatId: 'dm' }),
    entry('a', { parentSessionId: 'b' }),
    entry('b', { parentSessionId: 'a' }),
  )).toEqual([]);
});
