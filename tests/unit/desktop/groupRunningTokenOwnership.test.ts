import { expect, it, vi } from 'vitest'

// gugu-dev#2277: the running bar's "mine" is the one ownership rule (isOwnedAgent), not a copy of it. The rule is stubbed
// to contradict owner_user_id, so the bar must follow the rule, not compare owner ids itself.
vi.mock('../../../apps/desktop/src/lib/agents/ownedAgentConversation', () => ({
  isOwnedAgent: (contact: { id?: string; type?: string } | undefined) => contact?.type === 'agent' && contact.id === 'ruled-mine',
}))

import { groupRunningTokens } from '../../../apps/desktop/src/lib/agents/groupRunningTokenModels'

const identity = (id: string, owner: string) => ({ id, type: 'agent' as const, owner_user_id: owner, display_name: id, avatar: null })

it('the running bar marks as mine the agents the ownership rule calls mine', () => {
  const tokens = groupRunningTokens({
    agents: [{ id: 'ruled-mine' }, { id: 'ruled-theirs' }],
    statuses: { 'ruled-mine': 'working', 'ruled-theirs': 'working' },
    // The data says the opposite of the stubbed rule.
    identities: { 'ruled-mine': identity('ruled-mine', 'someone-else'), 'ruled-theirs': identity('ruled-theirs', 'me') },
    currentUserId: 'me', recentActivity: {},
  })
  expect(Object.fromEntries(tokens.map(t => [t.id, t.mine]))).toEqual({ 'ruled-mine': true, 'ruled-theirs': false })
})
