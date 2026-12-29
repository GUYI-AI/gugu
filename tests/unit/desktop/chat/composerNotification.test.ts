import { describe, expect, it } from 'vitest'
import { composerNotification } from '../../../../apps/desktop/src/components/chat/composerNotificationModel'
import type { GroupAgentItem } from '@gugu/core/shared/types/chat'

const agents: GroupAgentItem[] = ['active', 'passive', 'removed'].map((id, i) => ({ id, type: 'agent', role: 'member',
  account_status: i === 2 ? 'removed' : 'active', listen_mode: i === 1 ? 'passive' : 'active', }))
const members = [...agents.map(agent => ({ id: agent.id, name: agent.id, type: 'agent' as const })),
  { id: 'human', name: 'Human', type: 'human' as const }, { id: 'self', name: 'Self', type: 'human' as const }]
const audience = {
  directed: false, everyone: false, everyoneAccepted: false, recipientIds: ['active'], activeIds: ['active'],
  agentIds: ['active', 'passive'], blockedCount: 0, rawActiveCount: 1,
}
describe('notification audience from delivery', () => {
  it('renders returned names and roles without choosing the recipients again', () => {
    expect(composerNotification(audience, members, agents, [])?.kind).toBe('listening')
    const directed = { ...audience, directed: true, recipientIds: ['passive', 'human'] }
    const result = composerNotification(directed, members, agents, ['human'])
    expect(result?.kind).toBe('directed')
    expect(result?.recipients.map(member => member.id)).toEqual(['passive', 'human'])
    expect(composerNotification(directed, members, agents, directed.recipientIds)?.kind).toBe('mentions')
  })
  it('preserves a real empty audience and hides an incomplete name lookup', () => {
    expect(composerNotification({ ...audience, recipientIds: [] }, members, agents, [])?.kind).toBe('passive')
    expect(composerNotification({ ...audience, recipientIds: ['missing'] }, members, agents, [])).toBeNull()
  })
  it('a draft that can name an agent gets a line where none has joined, offering those; blocked ones are not offered', () => {
    const none = { ...audience, recipientIds: [], activeIds: [], agentIds: [], rawActiveCount: 0 }
    expect(composerNotification(none, members, [], [])).toBeNull()
    expect(composerNotification(none, members, [], [], true)).toMatchObject({ kind: 'passive', agents: agents.map(({ id }) => ({ id })) })
    expect(composerNotification({ ...none, blockedCount: 1 }, members, [], [], true)?.agents).toEqual([])
  })
  it('uses the returned everyone and filtering flags', () => {
    expect(composerNotification({ ...audience, everyone: true }, members, agents, [])).toMatchObject({
      kind: 'everyone', everyoneAccepted: false,
    })
  })
})
