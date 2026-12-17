import type { SessionpageSessionCancelResult } from '@gugu/session-core/session-record/contract'
import type { AcpAnnounceSessionInput } from '@main/core/acp/controller'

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
  // @@@4526B 删除忙碌的 agent 时直接取消当前回合。取消失败须报给删除方。
  // ❌ Do not wait for normal release: that flow assumes the session survives. Reporting deletion after a failed cancel leaves a live orphan.
  async function cancelEmdashTurn(sessionId: string): Promise<boolean> {
    return (await cancelSessionTurn(sessionId)).cancelled
  }

  async function cancelSessionTurn(sessionId: string, personStop?: true, turnId?: string): Promise<SessionpageSessionCancelResult> {
    const session = (await getSessions()).find((candidate) => candidate.id === sessionId)
    if (!session) return { cancelled: false }
    if (session.runtime === 'acp') {
      const client = await getAcpRuntimeClient()
      const result = await client.cancelTurn({ sessionId, ...(personStop && { personStop }), ...(turnId !== undefined && { turnId }) })
      if (!result.success) throw new Error(`session-page cancel turn failed for ${sessionId}: ${result.error.type}`)
      return result.data?.alreadyEnded ? { cancelled: false, alreadyEnded: true } : { cancelled: true }
    }
    if (turnId !== undefined) return { cancelled: false }
    // TUI uses the provider's interrupt key; a provider without one fails loudly.
    // ❌ Do not fall back to Ctrl-C: providers can interpret it as process exit, turning pause into termination.
    return { cancelled: await interruptTuiTurn(session) }
  }

  // #4320 分段记录投递唤醒，超预算或失败时仍保留分段。
  // #4320 The sender waits across workspace preparation and cold engine boot. Record both so a slow wake is attributable.
  async function ensureEmdashSession(sessionId: string): Promise<void> {
    const ledger = createStageLedger({
      scope: 'sessionpage/session-wake',
      what: 'session-page session wake',
      fields: { sessionId },
      budgetMs: SESSION_WAKE_BUDGET_MS,
    })
    try {
      const session = (await getSessions()).find(candidate => candidate.id === sessionId)
      if (!session) throw new Error(`session ${sessionId} was not found`)
      ledger.mark('session-resolved')
      // ACP starts on delivery or explicit start through session-life; wake only reopens TUI.
      if (session.runtime === 'acp') {
        throw new Error(`ACP session ${sessionId} is started by session-life (deliver or start), not by a wake`)
      }
      if (session.providerSessionState === 'missing') {
        throw new Error(`session ${sessionId} provider session is missing; cannot resume`)
      }
      await sessionService.ensureSessionMounted(sessionId)
      ledger.mark('session-mounted')
      // Reuse the UI resume path, which keeps provider state and prevents a concurrent start.
      await hydrateSession(session.projectId, sessionId)
      const resumed = (await getSessions()).find(candidate => candidate.id === sessionId)
      if (!resumed || resumed.providerSessionState === 'missing') {
        throw new Error(`session ${sessionId} could not resume its provider session`)
      }
      ledger.mark('tui-start-returned')
      ledger.settle({ outcome: 'reopened' })
    } catch (error) {
      ledger.settle({ outcome: 'failed' })
      throw error
    }
  }

  // 只通知已经启动的 ACP 运行时。
  async function announceEmdashSession(input: AcpAnnounceSessionInput): Promise<{ delivered: boolean }> {
    const client = await peekAcpRuntimeClient()
    return client ? client.announceSession(input) : { delivered: false }
  }

  return { cancelSessionTurn, cancelEmdashTurn, ensureEmdashSession, announceEmdashSession }
}
