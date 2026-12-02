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
  async function disposeSessionpageAgentFromRoster(agent: {
    gugu_user_id: string | null
    cache?: Record<string, unknown> | null
  }): Promise<void> {
    if (!agent.gugu_user_id) return
    const projectId = cacheString(agent.cache, PROJECT_CACHE_KEY)
    const sessionId = cacheString(agent.cache, SESSION_CACHE_KEY)
    if (!projectId || !sessionId) return
    const emdash = loadEmdashBridge()
    if (!emdash) return
    await emdash.disposeSessionpageAgentSession({ projectId, sessionId })
  }

  /**
   * 收回发给这个 agent 身份的每一张 gugu MCP 卡(三个 host)。身份没了,卡就跟着作废:不撤的话,这条会话下次以新身份
   * 要卡时,撞上 grant 里「同主人改 subject」的检查,点几次重试都一样。两处用它:#6938 云端已经没有这个 agent;
   * 第 19 条开户失败撤掉的身份,在那条会话下一次铸身份时(emdash-agent-provisioning)。
   */
  async function revokeAgentCards(agentUserId: string): Promise<void> {
    await Promise.all(mcpHosts().map((host) => host?.revokeSubject(agentUserId)))
  }

  /**
   * 设备 runtime 删掉了名册上的一行(主账号与附加账号的宿主同用这一个)。
   * `owner-change`:换账号时归属未知的老行,连会话一起拆(原样)。
   * `cloud-gone`:不可写只撤投递和卡;`cloud-removed`:先用云收据归档同一任务,保留历史。
   */
  async function onLocalAgentRosterRemoved(
    agent: { gugu_user_id: string | null; cache?: Record<string, unknown> | null },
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
      if (reason === 'cloud-removed') {
        if (sessionId) {
          const emdash = loadEmdashBridge()
          if (!emdash) throw new Error('Task runtime is unavailable for confirmed identity removal')
          const session = (await emdash.emdashSessionpageSessionFacts()).find(row => row.sessionId === sessionId)
          if (session) await emdash.archiveSession(session.projectId, sessionId, { removeSocialIdentity: true }, receipt)
        }
      }
      return
    }
    unregisterSessionpageDeliveryOwners(agentUserId)
    await disposeSessionpageAgentFromRoster(agent)
  }

  /**
   * #7199 个人助理搬去了别的设备(agent.retire):这台归档它的任务和名册、停运行时、撤它排的已安排、
   * 作废发给它的卡。❌ 删文件(工作目录、记忆都留着:搬坏了还有退路)。幂等:这台上本来就没有它 = `found:false`。
   * 顺序:先撤已安排(会话还在,才查得到它们挂在哪条会话上),再归档名册与任务,保留绑定和历史以便恢复。
   */
  async function retireSessionpageAgent(agentUserId: string): Promise<{ found: boolean; schedulesRemoved: number }> {
    const roster = await listAgents(process.env, { includeGuests: true })
    const agent = roster.find((entry) => entry.gugu_user_id === agentUserId)
    if (!agent) return { found: false, schedulesRemoved: 0 }
    const emdash = loadEmdashBridge()
    const sessionId = cacheString(agent.cache, SESSION_CACHE_KEY)
    const schedulesRemoved = emdash && sessionId ? await emdash.removeSessionSchedules(sessionId) : 0
    // 拆之前记一笔:花名册里它有没有会话 / 项目的记载,决定下面能不能真的拆掉会话与已安排(没有 = 只摘名册,会话与已安排留在原处)。
    assistantRetireLogger.info(
      { agentUserId, hasEmdash: !!emdash, sessionId: sessionId ?? null, projectId: cacheString(agent.cache, PROJECT_CACHE_KEY) ?? null, schedulesRemoved },
      'agent.retire: tearing down the assistant on this machine'
    )
    // 等它写完(它是 async):不等的话下面拆会话时登记表里这个 agent 还在,投递可能又落到刚要停的会话上。
    await unregisterSessionpageDeliveryOwners(agentUserId)
    // 先归档名册(云端 presence 的周期写只遍历活动视图),再停任务:停会话时冒出来的状态变化不会再被写成云端的「离线」。
    // 身份已经属于新家 —— 旧家 ❌ 报 offline、❌ 删云端身份(运行态按时间单调,后写的赢,旧家后写的 offline 会盖掉新家的 online)。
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
