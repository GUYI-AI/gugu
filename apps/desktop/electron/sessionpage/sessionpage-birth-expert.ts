// An agent created carrying an expert (the new-agent page's expert picker) has it put on right after its identity is
// minted (`identity.use_expert`, as its owner), inside the cloud work its first session waits for — so the session's
// first context (`sessionContextOf`) already names the expert.
//
// A failure is logged loudly and the agent runs without the expert: the identity itself landed, and an expert can be
// put on later (the agent's own expert_use, or the owner asking it).
import type { BirthExpert } from '../../src/session/shared/core/sessions/create-session'
import { makeIdentityClient } from '../supabase'
import type { createLogger } from '../lib/logger'

export async function putOnBirthExpert(input: {
  accessToken: string
  agentUserId: string
  expert: BirthExpert | null | undefined
  log: ReturnType<typeof createLogger>
}): Promise<void> {
  const { expert } = input
  if (!expert) return
  const { error } = await makeIdentityClient(input.accessToken).rpc('use_expert', {
    p_agent_user_id: input.agentUserId, p_expert_id: expert.expertId, p_team_id: expert.teamId ?? null,
  })
  if (error) {
    input.log.error({ agentUserId: input.agentUserId, expertId: expert.expertId, teamId: expert.teamId ?? null, error: error.message },
      'agent born carrying an expert: use_expert failed — the agent runs without it')
  }
}
