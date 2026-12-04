import { afterEach, describe, expect, it } from 'vitest'
import type { SessionpageSessionSummary } from '@gugu/session-core/session-record/contract'
import { agentFolderChat } from '../../../../apps/desktop/src/lib/sessionConversation'
import { retainDeviceSessions, updateDeviceSessions } from '../../../../apps/desktop/src/session/renderer/lib/remote-sessions/session-directory'

const row = (conversationId: string, facts: Partial<SessionpageSessionSummary>): SessionpageSessionSummary =>
  ({ conversationId, supported: true, runtime: 'acp', ...facts }) as SessionpageSessionSummary
const listed = (deviceId: string, sessions: SessionpageSessionSummary[]) =>
  updateDeviceSessions(deviceId, { cached: false, loading: false, error: null, sessions })

afterEach(() => retainDeviceSessions([]))

describe('agentFolderChat: an agent has one folder', () => {
  it('is the group an agent was born in, never its private chat', () => {
    listed('desktop', [row('born', { bornInChatId: 'group-1', chatId: 'dm-born' })])
    expect(agentFolderChat('born')).toBe('group-1')
  })

  it('is its private chat for an agent born in no chat', () => {
    listed('desktop', [row('standalone', { bornInChatId: null, chatId: 'dm-standalone' })])
    expect(agentFolderChat('standalone')).toBe('dm-standalone')
  })

  it('is the birth group of the nearest parent for a side session born in none', () => {
    listed('desktop', [
      row('root', { bornInChatId: 'group-1', chatId: 'dm-root' }),
      row('child', { parentConversationId: 'root', chatId: 'dm-child' }),
      row('grandchild', { parentConversationId: 'child', bornInChatId: null, chatId: 'dm-grandchild' }),
    ])
    expect(agentFolderChat('child')).toBe('group-1')
    expect(agentFolderChat('grandchild')).toBe('group-1')
  })

  it('is the side session\'s own private chat when no session up its line was born in a chat', () => {
    listed('desktop', [
      row('root', { chatId: 'dm-root' }),
      row('child', { parentConversationId: 'root', chatId: 'dm-child' }),
    ])
    expect(agentFolderChat('child')).toBe('dm-child')
  })

  it('stops at a parent line that loops', () => {
    listed('desktop', [
      row('a', { parentConversationId: 'b', chatId: 'dm-a' }),
      row('b', { parentConversationId: 'a', chatId: 'dm-b' }),
    ])
    expect(agentFolderChat('a')).toBe('dm-a')
  })

  it('reads the session on the machine named, and nothing for a session no list has', () => {
    listed('desktop', [row('task', { bornInChatId: 'group-1' })])
    expect(agentFolderChat('task', 'laptop')).toBeNull()
    expect(agentFolderChat('missing')).toBeNull()
    expect(agentFolderChat(null)).toBeNull()
  })
})
