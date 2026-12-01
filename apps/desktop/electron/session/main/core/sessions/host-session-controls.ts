import type { AcpAnnounceSessionInput } from '@main/core/acp/controller'
import type { StageLedger } from '@main/lib/stage-ledger'

/** #4320 —— 唤醒超过它就把分段整份 warn 出来(沿用 #4181 报 still-running 的 30s 节拍)。 */
const SESSION_WAKE_BUDGET_MS = 30_000

export function createHostSessionControls({
  getSessions, getAcpRuntimeClient, peekAcpRuntimeClient, interruptTuiTurn, createStageLedger, sessionService, hydrateSession,
}: {
  getSessions: typeof import('./getSessions').getSessions
  getAcpRuntimeClient: typeof import('@main/core/acp/controller').getAcpRuntimeClient
  peekAcpRuntimeClient: typeof import('@main/core/acp/controller').peekAcpRuntimeClient
  interruptTuiTurn: typeof import('./interrupt-tui-turn').interruptTuiTurn
  createStageLedger: typeof import('@main/lib/stage-ledger').createStageLedger
  sessionService: Pick<typeof import('./session-service').sessionService, 'ensureSessionMounted'>
  hydrateSession: typeof import('./hydrateSession').hydrateSession
}) {
  /**
   * @@@4526B 取消这条会话当前在飞的回合。宿主 ACP 通道那一侧的取消口 —— 与 `injectEmdashPromptDetached`
   * 走同一个 runtime client,只是方向相反。owner 删除一个正忙的 agent 时由删除序调用:
   * ❌ 不有界等待它跑完(那条等待服务的是"会话还要继续存在"的释放,见 spec delivery-routing),
   * 失败照常抛 —— 没停下来却回报已删除,正是这条缺陷本身。
   */
  async function cancelEmdashTurn(sessionId: string): Promise<boolean> {
    const session = (await getSessions()).find((candidate) => candidate.id === sessionId)
    if (!session) return false
    if (session.runtime === 'acp') {
      const client = await getAcpRuntimeClient()
      const result = await client.cancelTurn({ sessionId })
      if (!result.success) {
        throw new Error(`session-page cancel turn failed for ${sessionId}: ${result.error.type}`)
      }
      return true
    }
    // 原生 TUI 腿:按这一家在 descriptor 里声明的中断键写进 pty。键位语义归 provider 声明,
    // `ptyController.interrupt` 只按拍子写字节 —— ❌ 它明确拒绝回落 Ctrl-C(对不少家那是退进程,
    // 「暂停」会变成「杀掉」)。没声明键位的家在这里 fail loud:停不下来就要说出来。
    // 写完键位由宿主自己把这一轮收成空闲(被打断不发 hook 的家,见 `interruptTuiTurn`)。
    return interruptTuiTurn(session)
  }

  /**
   * Reopen an existing conversation for a mapped local delivery debt, preserving its runtime.
   *
   * #4320 —— 这就是「唤醒」。发信方的 `tools/call` 目前一路 await 到这里(delivery-bridge 的 deliver →
   * ensureSessionForAgent → 这里 → ACP startSession → provider 进程冷启动),而这一整段过去零日志。
   * 分段账本让「唤醒慢在挂载工作区还是慢在起引擎」当场可读;超预算时一行 warn 带走完整分段,
   * 默认日志级别下也落盘。
   */
  async function ensureEmdashSession(sessionId: string): Promise<void> {
    const ledger = createStageLedger({
      scope: 'sessionpage/session-wake',
      what: 'session-page session wake',
      fields: { sessionId },
      budgetMs: SESSION_WAKE_BUDGET_MS,
    })
    try {
      await wakeEmdashSessionStages(sessionId, ledger)
    } catch (error) {
      // 失败也要留下分段:「唤醒挂在挂载工作区那一步」与「唤醒压根没开始」是两种不同的事故。
      ledger.settle({ outcome: 'failed' })
      throw error
    }
  }

  async function wakeEmdashSessionStages(sessionId: string, ledger: StageLedger): Promise<void> {
    const session = (await getSessions()).find((candidate) => candidate.id === sessionId)
    if (!session) throw new Error(`session ${sessionId} was not found`)
    ledger.mark('session-resolved')
    if (session.runtime !== 'acp') {
      if (session.providerSessionState === 'missing') {
        throw new Error(`session ${sessionId} provider session is missing; cannot resume`)
      }
      await sessionService.ensureSessionMounted(sessionId)
      ledger.mark('session-mounted')
      // Use the same resume operation as reopening this conversation in the UI. It preserves the
      // provider session and the supervisor prevents a second spawn if it is already starting/live.
      await hydrateSession(session.projectId, sessionId)
      const resumed = (await getSessions()).find((candidate) => candidate.id === sessionId)
      if (!resumed || resumed.providerSessionState === 'missing') {
        throw new Error(`session ${sessionId} could not resume its provider session`)
      }
      ledger.mark('tui-start-returned')
      ledger.settle({ outcome: 'reopened' })
      return
    }
    // ACP: session-life is the only starter — a delivery (enqueue) or the person's explicit start. A wake would be a
    // second start owner, so it is refused loudly.
    throw new Error(`ACP session ${sessionId} is started by session-life (deliver or start), not by a wake`)
  }

  /**
   * #6396 宿主告诉一条会话页会话一件事:聊天面板那侧转录里画一行 / agent 下一轮的开头(见 SessionManager.announce)。
   * ACP 运行时没起 ⇒ 这台机器上没有活的聊天面板会话,❌ 不为了一条通知把它叫起来,答 delivered:false。
   * 终端会话不在 ACP 运行时里,同样 delivered:false —— 那一侧没有宿主画得进去的转录。
   */
  async function announceEmdashSession(input: AcpAnnounceSessionInput): Promise<{ delivered: boolean }> {
    const client = await peekAcpRuntimeClient()
    if (!client) return { delivered: false }
    return client.announceSession(input)
  }

  return { cancelEmdashTurn, ensureEmdashSession, announceEmdashSession }
}
