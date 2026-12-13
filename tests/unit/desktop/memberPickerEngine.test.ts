import { expect, it } from 'vitest'
import type { AgentType } from '@gugu/core/shared/types/chat'
import { pickerModel } from '../../../apps/desktop/src/components/member-picker/memberPickerModel'
import { contactWithProfile } from '../../support/testHarness'

// @@@agent-engine — a picker search by engine matches presence's agent_type; before presence answers the agent has no
// engine to match (neutral), ❌ a default one.
const agent = contactWithProfile({ id: 'agent-1', type: 'agent', display_name: 'Helper', owner_user_id: 'me' })
const typeField = (agentTypeOf: (id: string) => AgentType | null) =>
  pickerModel({ contacts: [agent], currentUserId: 'me', devices: [], live: {}, recentChats: new Map(), now: 0 })
    .searchFields(agent, agentTypeOf).find(([key]) => key === 'type')?.[1]

it('no presence yet: the agent has no engine to search by', () => {
  expect(typeField(() => null)).toBeNull()
})

it('presence answered: the engine is its product name', () => {
  expect(typeField((id) => (id === 'agent-1' ? 'codex' : null))).toBe('Codex')
})
