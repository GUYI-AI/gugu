import type { RuntimeAuth } from '@gugu/core'
import { fetchThreadMessagesViaRest } from '@gugu/core/cloud/threadMessagesRest'
import { kickAgentInboxPull, type AgentInboxReaderDeps, type AgentInboxSource } from '@gugu/core/local/agent/agentInboxReader'
import { agentInboxDepsFromBridge, resolveGuguIds as resolveGuguIdsForInbox } from '@gugu/core/local/agent/deviceCommandRuntime'
import { createLogger } from '../lib/logger'
import { kickInboxWhenAuthed } from './agent-inbox-kick'
import type { SessionpageLocalDeliveryRouter } from './session-injection'

/** The part of a session-life pending row this reads: its inbox sources, each with the agent it was for. */
type SessionLifePendingRow = { readonly sources: readonly (AgentInboxSource & { readonly agentUserId: string })[] }

export function createSessionInboxHost({
  getAuth, loadEmdashBridge, getSessionpageLocalDelivery, createDeviceSessionpageBridge,
}: {
  getAuth: () => Promise<RuntimeAuth | null> | undefined
  loadEmdashBridge: () => Pick<typeof import('./emdash-main-bridge'), 'sessionBootTasks' | 'drainSessionMessageOutboxById'> | null
  getSessionpageLocalDelivery: () => Pick<SessionpageLocalDeliveryRouter, 'sessionLive'>
  createDeviceSessionpageBridge: () => Parameters<typeof agentInboxDepsFromBridge>[0]['runtimeBridge']
}) {
  // #7225 登录态丢失（含续期被拒）由 kickInboxWhenAuthed 记录，不拖住触发它的启动脚步。
  // 读者入口共用，每次拉取用当时的登录态。
  function kickInboxForAgent(agentUserId: string, trigger: string, bootTaskId = ''): void {
    void kickInboxWhenAuthed({
      agentUserId,
      trigger,
      onFailure: trigger === 'boot-scan' ? error => loadEmdashBridge()?.sessionBootTasks.record('inbox-wake', bootTaskId, error) : undefined,
      getAuth,
      log: createLogger('agent-inbox'),
      kick: (auth) => kickAgentInboxPull(agentUserId, inboxDepsFor(auth, trigger), trigger),
    })
  }

  /** The reader's deps for one signed-in account, assembled fresh each time (tokens rotate). */
  function inboxDepsFor({ accessToken, userId }: Pick<RuntimeAuth, 'accessToken' | 'userId'>, trigger: string) {
    return agentInboxDepsFromBridge({
      accessToken,
      ownerUserId: userId,
      env: process.env,
      runtimeBridge: createDeviceSessionpageBridge(),
      resolveGuguIds: resolveGuguIdsForInbox,
      fetchThreadMessages: (chatId, threadRootId) => fetchThreadMessagesViaRest(chatId, threadRootId, accessToken),
      overrides: {
        onBatch: ({ agentUserId, rows, units }) => {
          if (process.env.GUGU_SESSION_TEST_HOOKS === '1') {
            createLogger('agent-inbox').info({ agentUserId, rows, units, trigger }, 'injectBatch')
          }
        },
      },
    })
  }

  // Settle cloud rows via the reader, which marks accepted batches read and discloses failures.
  async function settleSessionLifeSources(rows: readonly SessionLifePendingRow[], settle: (agentUserId: string, sources: AgentInboxSource[], deps: AgentInboxReaderDeps) => Promise<void>): Promise<void> {
    if (!rows.some(row => row.sources.length)) return
    const auth = await getAuth()
    if (!auth?.accessToken) throw new Error('session-life: the inbox rows of a pending batch cannot be settled while signed out')
    const byAgent = new Map<string, AgentInboxSource[]>()
    for (const { agentUserId, ...source } of rows.flatMap(row => row.sources)) {
      const batch = byAgent.get(agentUserId)
      if (batch) batch.push(source)
      else byAgent.set(agentUserId, [source])
    }
    for (const [agentUserId, sources] of byAgent) await settle(agentUserId, sources, inboxDepsFor(auth, 'session-life'))
  }

  // #4896 Cloud inbox and local outbox both drain at readiness, even when readiness is overdue.
  // Local first prompts cannot wait for ACP start to return: the provider may wait for that prompt.
  function onSessionpageSessionLive(agentUserId: string, sessionId: string, trigger = 'session-live'): void {
    if (trigger === 'session-live') getSessionpageLocalDelivery().sessionLive(sessionId)
    kickInboxForAgent(agentUserId, trigger)
    void (async () => loadEmdashBridge()?.drainSessionMessageOutboxById(sessionId))().catch((error: unknown) => {
      // ❌ Log a failed queue operation. Losing the first turn can leave the session stuck starting.
      createLogger('sessionpage/deliver').error(
        { sessionId, agentUserId, trigger, err: error instanceof Error ? error.message : String(error) },
        '会话可用时排 outbox 失败:排队的首轮送不出去,这条会话会僵在启动态',
      )
    })
  }

  return { kickInboxForAgent, settleSessionLifeSources, onSessionpageSessionLive }
}
