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
  /**
   * S2b 读者触发装配:四个触发(nudge 在 device runtime 里;这里接②回合结束/③唤醒完成/④开机扫)
   * 都收敛到同一个 core 读者入口。deps 每次现装(token 会轮换);没登录就不拉(loud debug,不静默)。
   */
  function kickInboxForAgent(agentUserId: string, trigger: string, bootTaskId = ''): void {
    // #7225 不等它的一脚:拿不到登录态(含续期被拒的 RuntimeAuthExpiredError)由 kickInboxWhenAuthed 记一行收掉。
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
  function inboxDepsFor(auth: { accessToken: string; userId: string }, trigger: string) {
    const accessToken = auth.accessToken
    return agentInboxDepsFromBridge({
      accessToken,
      ownerUserId: auth.userId,
      env: process.env,
      runtimeBridge: createDeviceSessionpageBridge(),
      resolveGuguIds: resolveGuguIdsForInbox,
      fetchThreadMessages: (chatId, threadRootId) => fetchThreadMessagesViaRest(chatId, threadRootId, accessToken),
      overrides: {
        onBatch: ({ agentUserId: batchAgentUserId, rows, units }) => {
          if (process.env.GUGU_SESSION_TEST_HOOKS === '1') {
            createLogger('agent-inbox').info({
              agentUserId: batchAgentUserId,
              rows,
              units,
              trigger,
            }, 'injectBatch')
          }
        },
      },
    })
  }

  /**
   * session-life's pending inbox batches settle their cloud rows here, through the reader's own settle and disclosure:
   * marked read once the agent accepted the batch, told in their chats once it could not be delivered.
   */
  async function settleSessionLifeSources(rows: readonly SessionLifePendingRow[], settle: (agentUserId: string, sources: AgentInboxSource[], deps: AgentInboxReaderDeps) => Promise<void>): Promise<void> {
    if (!rows.some(row => row.sources.length)) return
    const auth = await getAuth()
    if (!auth?.accessToken) throw new Error('session-life: the inbox rows of a pending batch cannot be settled while signed out')
    const byAgent = new Map<string, AgentInboxSource[]>()
    for (const { agentUserId, ...source } of rows.flatMap(row => row.sources)) byAgent.set(agentUserId, [...byAgent.get(agentUserId) ?? [], source])
    for (const [agentUserId, sources] of byAgent) await settle(agentUserId, sources, inboxDepsFor(auth, 'session-life'))
  }

  /**
   * spec delivery-routing「session-live 的产地」(#4896):一条会话转为**可投递就绪**时宿主只做这两件事 ——
   * 读者拉一次(云端账本)+ 排一次该会话的本机 outbox(本机账本)。两份账本、同一个就绪时刻;各腿在各自的
   * 就绪点调它(ACP:运行时启动成功;local-session:PTY 注册 live;claude:gugu MCP 送出 tools/list),身份就绪
   * (provisioned)时再调一次,❌ 各配一套。
   * 预算到点(claude overdue)也走这里:让在等的消息经同一条路响亮失败,而不是静默 queued。
   *
   * 为什么 outbox 也要在这里排:收件箱那一脚**够不到用户刚打的那句话**——本机投影只捞 `session-direct` 行,
   * 而新建任务的第一句是 `ordinary`,躺在这条会话的 outbox 里等一次 drain。以前那次 drain 排在 startSession
   * **之后**(session-orchestration),对 codex 就成了死锁 —— 它的 startSession 要等首轮投递到达才返回,
   * 而投递首轮的人排在它后面,双方互等,90s 超时(实测 outbox 里 `{kind:"ordinary",state:"pending"}` 一直没动)。
   * ❌ 不能用收件箱那一脚代替:两者取的不是同一批行。
   */
  function onSessionpageSessionLive(agentUserId: string, sessionId: string, trigger = 'session-live'): void {
    if (trigger === 'session-live') getSessionpageLocalDelivery().sessionLive(sessionId)
    kickInboxForAgent(agentUserId, trigger)
    void (async () => {
      const emdash = loadEmdashBridge()
      if (!emdash) return
      await emdash.drainSessionMessageOutboxById(sessionId)
    })().catch((error: unknown) => {
      // 排不动就是首轮送不出去 = 会话会僵在启动态。❌ 不静默吞。
      createLogger('sessionpage/deliver').error(
        { sessionId, agentUserId, trigger, err: error instanceof Error ? error.message : String(error) },
        '会话可用时排 outbox 失败:排队的首轮送不出去,这条会话会僵在启动态',
      )
    })
  }

  return { kickInboxForAgent, settleSessionLifeSources, onSessionpageSessionLive }
}
