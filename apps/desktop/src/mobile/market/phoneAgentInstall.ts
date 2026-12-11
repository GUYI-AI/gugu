import { rendererLogger } from '@/lib/log'
import { messageForUser } from '@/lib/userFacingError'
import { SessionHostReplyLost } from '@/session/shared/lib/ipc/session-host-client'
import type { LibraryAgentsRpc } from '@renderer/features/library/library-host'
import type { MarketAgentInstallPlan } from '@renderer/features/apps/panel/market-agent-install-plan'
import { getAgentInstallErrorPresentation, getAgentUpdateErrorPresentation } from '@renderer/features/settings/agents-page/agent-install'
import { translateSessionMessage } from '@renderer/localization/locale-store'
import type { AgentInstallError, AgentUpdateError } from '@shared/core/agents/agent-payload'

const log = rendererLogger('phone-market/agent')
export class PhoneAgentInstallUnconfirmed extends Error {}

export async function runPhoneAgentInstall(
  agents: Pick<LibraryAgentsRpc, 'install' | 'update' | 'onInstallProgress'>,
  deviceId: string,
  agentId: string,
  plan: MarketAgentInstallPlan,
): Promise<boolean> {
  const started = performance.now()
  const context = { deviceId, agentId, operation: plan.kind, method: plan.method, registry: plan.registry ?? 'auto' }
  const operationLabel = `${agentId} ${plan.kind} on ${deviceId.slice(0, 8)}`
  let lastPhase: string | undefined
  log.info(context, `Agent operation started (${operationLabel})`)
  const stop = agents.onInstallProgress(progress => {
    if (progress.providerId !== agentId || progress.phase === lastPhase) return
    lastPhase = progress.phase
    log.info({ ...context, phase: lastPhase, elapsedMs: Math.round(performance.now() - started) }, `Agent operation progress (${operationLabel}, ${lastPhase})`)
  })
  try {
    const result = await agents[plan.kind](agentId, plan.method, plan.registry).catch((error: unknown) => {
      if (!(error instanceof SessionHostReplyLost)) throw error
      const detail = messageForUser(error)
      log.warn({ ...context, stage: 'transport', phase: lastPhase,
        elapsedMs: Math.round(performance.now() - started), error: detail,
      }, `Agent operation could not be confirmed (${operationLabel}, ${lastPhase ?? 'unknown phase'}) ${detail}`)
      throw new PhoneAgentInstallUnconfirmed('Computer did not confirm the installation', { cause: error })
    }) as { success: true } | { success: false; error: AgentInstallError | AgentUpdateError } | null
    if (result?.success === true) {
      log.info({ ...context, elapsedMs: Math.round(performance.now() - started) }, `Agent operation completed (${operationLabel})`)
      return true
    }
    if (result?.success !== false || !result.error) throw new Error(translateSessionMessage('apps.tileNeedsApp'))
    const { error } = result
    const options = { translate: translateSessionMessage }
    const presentation = plan.kind === 'update'
      ? getAgentUpdateErrorPresentation(error as AgentUpdateError, options)
      : getAgentInstallErrorPresentation(error as AgentInstallError, options)
    const hostStage = 'stage' in error ? error.stage : undefined
    const lastProgress = 'lastProgress' in error ? error.lastProgress : undefined
    const phase = lastProgress?.phase ?? lastPhase
    const detail = messageForUser(presentation.message)
    // Android's WebView logcat prints object arguments as [object Object].
    log.warn({ ...context, stage: 'host', type: error.type, phase: lastPhase,
      hostStage, lastProgress, elapsedMs: Math.round(performance.now() - started), error: detail, diagnostic: presentation.diagnostic,
    }, `Host did not complete agent operation (${operationLabel}, ${error.type}, ${phase ?? hostStage ?? 'unknown phase'}) ${detail}`)
    throw new Error(detail)
  } finally {
    try { stop() } catch (error) {
      log.warn(context, `Could not remove agent operation progress listener: ${messageForUser(error)}`)
    }
  }
}
