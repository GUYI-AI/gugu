import { listAgents, type RuntimeAuth } from '@gugu/core'
import type { GuguIdentity } from '@gugu/core/local/agent/deliveryEnvelope'
import { resolveGuguIds as resolveGuguIdsForInbox } from '@gugu/core/local/agent/deviceCommandRuntime'
import { createLogger } from '../lib/logger'
import type { LocalSessionPeer } from './emdash-agent-registry'
import { resolveSessionpageSessionPeers } from './session-addressing'
import { loadSessionpageCanonicalAgentIdentities } from './sessionpage-agent-identity'

export async function localSessionPeers(
  emdash: Pick<typeof import('./emdash-main-bridge'), 'emdashSessionpageSessionFacts'>,
  auth: RuntimeAuth,
  sessionId?: string,
): Promise<LocalSessionPeer[]> {
  return resolveSessionpageSessionPeers({
    listRoster: () => listAgents(process.env, { includeGuests: true }),
    ownerUserId: auth.userId,
    sessionId,
    lookupIdentities: (agentUserIds) => loadSessionpageCanonicalAgentIdentities(auth, agentUserIds, Boolean(sessionId)),
    listSessionFacts: () => emdash.emdashSessionpageSessionFacts(),
  })
}
// #5048 信封应带发信人昵称和咕咕号；解析失败时仍投递 from_id。
export function envelopeSenderIdentities(senderUserId: string, accessToken: string | undefined): Promise<Map<string, GuguIdentity>> {
  return resolveGuguIdsForInbox([senderUserId], accessToken).catch((error: unknown) => {
    createLogger('sessionpage/envelope').warn(
      { senderUserId, err: error instanceof Error ? error.message : String(error) },
      'envelope sender identity lookup failed; delivering with from_id only',
    )
    return new Map<string, GuguIdentity>()
  })
}
