import { describe, expect, it, vi } from 'vitest'
import type { ContactUser } from '@gugu/core/shared/types/contacts'

// gugu-dev#2277: "is this my agent" / "is this someone else's agent" has one answer (lib/agents/ownedAgentConversation). The
// rule is stubbed to contradict owner_user_id: every caller below must follow the rule, not compare owner ids itself.
vi.mock('../../../apps/desktop/src/lib/agents/ownedAgentConversation', () => ({
  isOwnedAgent: (contact: { id?: string; type?: string } | null | undefined) => contact?.type === 'agent' && !!contact.id?.startsWith('ruled-mine'),
  isOthersAgent: (contact: { id?: string; type?: string } | null | undefined) => contact?.type === 'agent' && !!contact.id?.startsWith('ruled-theirs'),
}))

import { sendablePeople } from '../../../apps/desktop/src/components/chat/forwardMessageUtils'
import { sharedGroupAgentsOf } from '../../../apps/desktop/src/lib/groups/contactGroupChats'
import { partnerGroupAgents } from '../../../apps/desktop/src/mobile/partners/partnersModel'
import { requestStateForAgent } from '../../../apps/desktop/src/components/contacts/agentContactRequest'
import { groupRunningTokens } from '../../../apps/desktop/src/lib/agents/groupRunningTokenModels'

const ME = 'me'
// The data says the opposite of the stubbed rule: ruled-mine is owned by someone else, ruled-theirs by me.
const agent = (id: string, owner: string): ContactUser => ({ id, type: 'agent', display_name: id, owner_user_id: owner, agent_public: true }) as ContactUser
const ruledMine = agent('ruled-mine', 'someone-else')
const ruledTheirs = agent('ruled-theirs', ME)
const identity = (c: ContactUser) => ({ ...c, type: 'agent' as const, avatar: null, gugu_number: null, bio: null, agent_public: null, desired_status: null,
  device_id: null, category: null, is_official: null, local_path: null, created_at: null, updated_at: null, owner_user_id: c.owner_user_id ?? null })

describe('#2277 one rule answers whose agent it is', () => {
  it('forwarding offers the agents the rule calls mine', () => {
    const ids = sendablePeople([ruledMine, ruledTheirs], [], { ownerId: ME, query: '' }).map(c => c.id)
    expect(ids).toEqual(['ruled-mine'])
  })

  it('shared group agents are the ones the rule calls someone else\'s', () => {
    const groups = [{ member_user_ids: ['ruled-mine', 'ruled-theirs'] }] as never
    const ids = sharedGroupAgentsOf(groups, { 'ruled-mine': identity(ruledMine), 'ruled-theirs': identity(ruledTheirs) } as never, ME).map(c => c.id)
    expect(ids).toEqual(['ruled-theirs'])
  })

  it('partners list the agents the rule calls someone else\'s', () => {
    const ids = partnerGroupAgents([], [ruledMine, ruledTheirs], ME).map(c => c.id)
    expect(ids).toEqual(['ruled-theirs'])
  })

  it('a contact request is offered only for an agent the rule calls someone else\'s', () => {
    const state = (a: ContactUser) => requestStateForAgent({ agent: a, currentUserId: ME, commonGroup: null, sentRequestIds: new Set(), requestingAgentId: null })
    expect(state(ruledMine)).toBeNull()
    expect(state(ruledTheirs)).not.toBeNull()
  })

  it('the running bar marks the agents the rule calls mine', () => {
    const tokens = groupRunningTokens({
      agents: [{ id: 'ruled-mine' }, { id: 'ruled-theirs' }],
      statuses: { 'ruled-mine': 'working', 'ruled-theirs': 'working' },
      identities: { 'ruled-mine': identity(ruledMine), 'ruled-theirs': identity(ruledTheirs) },
      currentUserId: ME, recentActivity: {},
    })
    expect(Object.fromEntries(tokens.map(t => [t.id, t.mine]))).toEqual({ 'ruled-mine': true, 'ruled-theirs': false })
  })
})
