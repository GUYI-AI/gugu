import { expect, it, vi } from 'vitest'
import type { SidebarGroupAgent } from '@/lib/sidebarChatsBridge'
import { groupAgentKey, projectGroupAgents } from '@/components/chat/chatList/groupAgentRows'

const agent = (id: string, group: string): SidebarGroupAgent => ({
  agentId: id, sessionId: 's-' + id, title: 'Writer', time: 1, lit: false, unread: id === 'b',
  home: { chatId: group, name: group }, open: vi.fn(),
})
const a = agent('a', 'project')
const b = agent('b', 'project')
const c = agent('c', 'lab')
const dm = { kind: 'dm', id: 'dm-a', peer_user_id: 'a' } as const

it('prefers a real DM and groups namesakes by creation, not by current memberships', () => {
  const rows = projectGroupAgents([a, b, c], [dm, { kind: 'group', id: 'lab', name: 'lab', peer_user_id: null }], 'project', ['groupAgent'], { project: ['a', 'b', 'c'], lab: ['a', 'b'] })
  expect([...rows.direct.keys()]).toEqual(['dm-a'])
  expect([...rows.sessions.keys()]).toEqual([groupAgentKey(b)])
  expect([...rows.selected.values()].map(row => [row.agentId, row.otherGroups])).toEqual([['a', ['lab']], ['b', ['lab']]])
  rows.sessions.get(groupAgentKey(b))?.open(true)
  expect(b.open).toHaveBeenCalledWith(true)
  expect(a.open).not.toHaveBeenCalled()
})

it('ignores dissolved groups and stale roster entries in the cross-group count', () => {
  const rooms = ['active', 'closed'].map(id => ({ kind: 'group' as const, id, name: id, peer_user_id: null }))
  const rows = projectGroupAgents([a], rooms, null, ['groupAgent'],
    { active: ['a'], closed: ['a'], absent: ['a'] }, new Set(['closed']))
  expect(rows.sessions.get(groupAgentKey(a))?.otherGroups).toEqual(['active'])
})

it('never brings back a hidden DM as either a conversation or a standalone session', () => {
  const rows = projectGroupAgents([a], [{ ...dm, hidden: true }], null, ['groupAgent'], {})
  expect(rows.selected.size).toBe(0)
})

it('intersects native unread with the agent filter and never invents a mention', () => {
  const rows = projectGroupAgents([b, c], [], null, ['groupAgent', 'unread'], {})
  expect([...rows.sessions.keys()]).toEqual([groupAgentKey(b)])
  expect(projectGroupAgents([b, c], [], null, ['groupAgent', 'mentions'], {}).sessions.size).toBe(0)
})
