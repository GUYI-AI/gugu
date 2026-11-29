import { describe, expect, it } from 'vitest'
import { agentTaskHomes, pinsWithoutChat, sidebarPinnedRows } from '@/lib/sidebarOneList'

const session = (conversationId: string, agentId: string, parentConversationId?: string) =>
  ({ conversationId, projectId: 'p', agent: { userId: agentId }, ...(parentConversationId ? { parentConversationId } : {}) }) as never

describe('where a fork stands in the one list', () => {
  it('under its listed parent; on a row of its own while no machine lists the parent (archived, or not answered yet)', () => {
    const listedParent = agentTaskHomes([{ sessions: [session('parent', 'agent-p'), session('fork', 'agent-f', 'parent')] }])
    expect(listedParent.onlyForks.has('agent-f')).toBe(true)
    expect(listedParent.withTopLevelTask.has('agent-f')).toBe(false)
    const archivedParent = agentTaskHomes([{ sessions: [session('fork', 'agent-f', 'parent')] }])
    expect(archivedParent.onlyForks.has('agent-f')).toBe(false)
    expect(archivedParent.withTopLevelTask.has('agent-f')).toBe(true)
  })
})

describe('a pinned agent has exactly one row', () => {
  it('its DM, hidden or not; the pinned session only when it has no DM; a search narrows the DM rows', () => {
    const pins = [{ agentUserId: 'with-dm' }, { agentUserId: 'no-dm' }]
    const chats = [{ id: 'hidden-dm', kind: 'dm' as const, peer_user_id: 'with-dm' }, { id: 'g', kind: 'group' as const, peer_user_id: null }]
    expect(sidebarPinnedRows(chats, pins, null).map(({ pin }) => pin.agentUserId)).toEqual(['with-dm'])
    expect(pinsWithoutChat(pins, chats.map((chat) => ({ kind: chat.kind, peerUserId: chat.peer_user_id }))).map((pin) => pin.agentUserId)).toEqual(['no-dm'])
    expect(sidebarPinnedRows(chats, pins, () => false)).toEqual([])
  })
})
