import { agentFailureNeedsModelChoice, type AgentFailureReason } from './agentQuotaReason'

/** Cards, previews and notifications all say a failure from the reason the host recorded, in the same localized words. */
export function turnFailurePresentation(reason: AgentFailureReason) {
  const modelChoice = agentFailureNeedsModelChoice(reason)
  const title = modelChoice || reason === 'notAdmitted' || reason === 'undelivered' ? null : reason
  return {
    tone: reason === 'authentication' || modelChoice ? 'danger' as const : 'warn' as const,
    // undelivered is titled in the words its bubble already uses: one fact, one phrase.
    titleKey: reason === 'undelivered' ? 'message.sendStatus.undelivered' as const
      : title ? `agent.turnFailure.card.${title}` as const : `agent.turnFailure.${reason}` as const,
    // generic has no sentence of its own: its line is the agent's error, else only the title says it.
    bodyKey: reason === 'generic' ? null : `agent.turnFailure.${reason}` as const,
    recoveredKey: 'agent.turnFailure.card.recovered' as const,
    // undelivered: no running instance holds the agent, so resending lands on the same nobody; only opening it helps.
    actions: modelChoice ? ['model', 'retry'] as const : reason === 'authentication' ? ['settings', 'retry'] as const
      : reason === 'undelivered' ? [] as const : ['retry'] as const,
  }
}
