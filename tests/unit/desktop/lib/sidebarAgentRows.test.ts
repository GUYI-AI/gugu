import { describe, expect, it } from 'vitest'
import { agentTaskHomes, withoutAgentDm, sidebarPinnedRows } from '@/lib/sidebarOneList'

const session = (conversationId: string, agentId: string, parentConversationId?: string) =>
  ({ conversationId, projectId: 'p', agent: { userId: agentId }, parentConversationId }) as never
const rows = (sessions: never[]) =>
  agentTaskHomes([{ deviceId: 'd', projects: [], sessions }], { firstRead: false, accountProject: () => false })

describe('agent rows', () => {
  it('places a fork under its listed parent or on its own row if the parent is missing', () => {
    const fork = session('fork', 'agent-f', 'parent')
    const parent = session('parent', 'agent-p')
    expect(rows([parent, fork]).onlyForks.has('agent-f')).toBe(true)
    expect(rows([fork]).withTopLevelSession.has('agent-f')).toBe(true)
  })

  it('uses the DM for a pin even when hidden, and the session row only when there is no DM', () => {
    const pins = [{ agentUserId: 'with-dm' }, { agentUserId: 'no-dm' }]
    const chats = [{ kind: 'dm' as const, peer_user_id: 'with-dm' }]
    expect(sidebarPinnedRows(chats, pins, null).map(({ pin }) => pin.agentUserId)).toEqual(['with-dm'])
    expect(withoutAgentDm(pins, chats.map(({ kind, peer_user_id }) => ({ kind, peerUserId: peer_user_id })))).toEqual([pins[1]])
    expect(sidebarPinnedRows(chats, pins, () => false)).toEqual([])
  })

  it('keeps a standalone task as its own row until its agent\'s DM reaches the chat list, never a frame without it', () => {
    const tasks = [{ sessionId: 'no-agent', agentUserId: null }, { sessionId: 'bound', agentUserId: 'new-agent' }]
    expect(withoutAgentDm(tasks, [])).toEqual(tasks)
    expect(withoutAgentDm(tasks, [{ kind: 'dm', peerUserId: 'new-agent' }])).toEqual([tasks[0]])
    expect(withoutAgentDm(tasks, [{ kind: 'group', peerUserId: null }])).toEqual(tasks)
  })
})
