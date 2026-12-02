import { listAgents, type RuntimeAuth } from '@gugu/core'
import type { GuguIdentity } from '@gugu/core/local/agent/deliveryEnvelope'
import { resolveGuguIds as resolveGuguIdsForInbox } from '@gugu/core/local/agent/deviceCommandRuntime'
import { createLogger } from '../lib/logger'
import type { LocalSessionPeer } from './emdash-agent-registry'
import { resolveSessionpageSessionPeers } from './session-addressing'
import { loadSessionpageCanonicalAgentIdentities } from './sessionpage-agent-identity'

type EmdashBridgeModule = typeof import('./emdash-main-bridge')

export async function localSessionPeers(
  emdash: Pick<EmdashBridgeModule, 'emdashSessionpageSessionFacts'>,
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
// #5048 信封的 `from` 一格是 producer 的义务(spec delivery-envelope):拿得到 owner token 就解析发信人的
// 昵称/咕咕号再拼壳。这里曾有三处传空 map(聊天页首轮、roster 直投、agent.create 首句),owner 自己的
// 第一条消息在会话页就显示成 `user:<uuid>`。解析失败只降级为「省略 from + warn」,❌ 阻塞投递。
export async function envelopeSenderIdentities(
  senderUserId: string,
  accessToken: string | undefined,
): Promise<Map<string, GuguIdentity>> {
  try {
    return await resolveGuguIdsForInbox([senderUserId], accessToken)
  } catch (error) {
    createLogger('sessionpage/envelope').warn(
      { senderUserId, err: error instanceof Error ? error.message : String(error) },
      'envelope sender identity lookup failed; delivering with from_id only',
    )
    return new Map<string, GuguIdentity>()
  }
}
