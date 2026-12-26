import { expect, it } from 'vitest'
import { buildAgentIdentityBlock } from '@gugu/core/local/agent/deviceCommandRuntime'

it('the identity block is made from the id alone', () => {
  expect(buildAgentIdentityBlock('7b1c2f0e-0000-4000-8000-000000000001')).toBe(`<agent_identity reason="new_acp_session">
participant_id: user:7b1c2f0e-0000-4000-8000-000000000001
You are this Gugu participant. Your display name can change while this session runs, so it is not written here: when a message @-mentions you, its message_context marks that mention as you by id; when you need your current name, call profile_whoami.
Messages whose from_id (sender_user_id in message_history) is your participant_id are your own.
Stay in this identity and scope for every reply in this session.
</agent_identity>

`)
})
