import { listAgents } from '@gugu/core'
import type { AgentRosterRemovalReason } from '@gugu/core/local/agent/deviceCommandRuntime'
import type { RemovedSessionIdentity } from '@gugu/core/shared/sessionArchival'
import type { createLogger } from '../lib/logger'
import { releaseAgentLocalFootprint } from './agent-local-footprint'
import { cacheString, PARKED_SESSION_CACHE_KEY, PROJECT_CACHE_KEY, SESSION_CACHE_KEY } from './emdash-agent-provisioning'
import { readSessionpageOpenTarget } from './sessionpage-agent-mapping'
import { unregisterSessionpageDeliveryOwners } from './sessionpage-delivery-owner-registry'

type RosterBridge = Pick<typeof import('./emdash-main-bridge'),
  'disposeSessionpageAgentSession' | 'emdashSessionpageSessionFacts' | 'archiveSession' | 'removeSessionSchedules' | 'emdashStopSession'>

export function createSessionAgentRosterHost({
  loadEmdashBridge, mcpHosts, assistantRetireLogger,
}: {
  loadEmdashBridge: () => RosterBridge | null
  mcpHosts: () => ReadonlyArray<{ revokeSubject: (subjectId: string) => Promise<void> } | null>
  assistantRetireLogger: Pick<ReturnType<typeof createLogger>, 'info'>
}) {
  type RosterAgent = { gugu_user_id: string | null; cache?: Record<string, unknown> | null }
  async function disposeSessionpageAgentFromRoster(agent: RosterAgent): Promise<void> {
    if (!agent.gugu_user_id) return
    const projectId = cacheString(agent.cache, PROJECT_CACHE_KEY)
    const sessionId = cacheString(agent.cache, SESSION_CACHE_KEY)
    if (projectId && sessionId) await loadEmdashBridge()?.disposeSessionpageAgentSession({ projectId, sessionId })
  }

  // #6938 身份移除后撤回三个 host 的卡，免得下一次铸身份被旧 subject 拒绝。
  async function revokeAgentCards(agentUserId: string): Promise<void> {
    await Promise.all(mcpHosts().map((host) => host?.revokeSubject(agentUserId)))
  }

  // 换账号时拆除归属未知的会话。云端确认删除时以收据归档并保留历史；失去访问时仅撤投递和卡。
  async function onLocalAgentRosterRemoved(
    agent: RosterAgent,
    reason: AgentRosterRemovalReason,
    receipt?: RemovedSessionIdentity,
  ): Promise<void> {
    const agentUserId = agent.gugu_user_id
    if (!agentUserId) return
    if (reason === 'cloud-gone' || reason === 'cloud-removed') {
      const sessionId = cacheString(agent.cache, SESSION_CACHE_KEY) || cacheString(agent.cache, PARKED_SESSION_CACHE_KEY)
      if (reason === 'cloud-removed' && receipt?.userId !== agentUserId) throw new Error('Confirmed removal receipt does not match the Agent')
      await unregisterSessionpageDeliveryOwners(agentUserId)
      await revokeAgentCards(agentUserId)
      if (reason === 'cloud-removed' && sessionId) {
        const emdash = loadEmdashBridge()
        if (!emdash) throw new Error('Task runtime is unavailable for confirmed identity removal')
        const session = (await emdash.emdashSessionpageSessionFacts()).find(row => row.sessionId === sessionId)
        if (session) await emdash.archiveSession(session.projectId, sessionId, { removeSocialIdentity: true }, receipt)
      }
      return
    }
    unregisterSessionpageDeliveryOwners(agentUserId)
    await disposeSessionpageAgentFromRoster(agent)
  }

  // #7199 先撤已安排再退役旧设备上的助理，保留工作目录、记忆及恢复时需要的历史和绑定。
  async function retireSessionpageAgent(agentUserId: string): Promise<{ found: boolean; schedulesRemoved: number }> {
    const roster = await listAgents(process.env, { includeGuests: true })
    const agent = roster.find((entry) => entry.gugu_user_id === agentUserId)
    if (!agent) return { found: false, schedulesRemoved: 0 }
    const emdash = loadEmdashBridge()
    const sessionId = cacheString(agent.cache, SESSION_CACHE_KEY)
    // Without the roster's session/project binding, retire only the roster entry; its session and schedules stay.
    // Keep the preceding async retirement awaited. Otherwise routing could deliver to the agent while its session is being torn down.
    const schedulesRemoved = emdash && sessionId ? await emdash.removeSessionSchedules(sessionId) : 0
    assistantRetireLogger.info(
      { agentUserId, hasEmdash: !!emdash, sessionId, projectId: cacheString(agent.cache, PROJECT_CACHE_KEY), schedulesRemoved },
      'agent.retire: tearing down the assistant on this machine'
    )
    // 先撤投递，再停会话。
    await unregisterSessionpageDeliveryOwners(agentUserId)
    // 停任务前归档本机名录，避免旧设备的离线状态覆盖新设备的 presence；保留云端身份。
    await releaseAgentLocalFootprint({ agentUserId, identityRemoved: false, env: process.env })
    await disposeSessionpageAgentFromRoster(agent)
    await revokeAgentCards(agentUserId)
    return { found: true, schedulesRemoved }
  }

  async function stopSessionpageAgent(agentUserId: string): Promise<void> {
    const target = await readSessionpageOpenTarget(agentUserId)
    if (!target) throw new Error(`Agent ${agentUserId} has no session-page session mapping`)
    const emdash = loadEmdashBridge()
    if (!emdash) throw new Error('任务页运行时不可用')
    await emdash.emdashStopSession(target)
  }

  return { revokeAgentCards, onLocalAgentRosterRemoved, retireSessionpageAgent, stopSessionpageAgent }
}
