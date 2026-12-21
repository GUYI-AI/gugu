import { agentFailureIsQuota, type AgentFailureReason } from './agentQuotaReason'
import { isPendingDelivery, turnFailureReason } from './ui/systemNotice'
import { sliceWholeCharacters } from './unicodeSlice'

/** A failure row is the Agent's own message in the chat; a row still waiting for delivery is not drawn there. */
export function replyFailureReason(message: Parameters<typeof turnFailureReason>[0] & { retracted_at?: string | null }) {
  return message.retracted_at || isPendingDelivery(message) ? null : turnFailureReason(message)
}

/** Fixed on the agent's own side (its model, account or sign-in): its owner's way on is its session. */
export function agentFailureNeedsSession(reason: AgentFailureReason | null): boolean {
  return agentFailureIsQuota(reason) || reason === 'modelUnavailable' || reason === 'authentication'
}

const ERROR_MAX = 2000

/**
 * @@@turn-failure-error-gate - every agent error that goes into a chat passes here, on every host. It says the error as
 * written (owner 12-17: the error is what it is); only its length is bounded. Redaction, when it comes, goes here.
 */
export function turnFailureError(raw: string | undefined): string | undefined {
  const error = raw?.trim()
  if (!error) return undefined
  return error.length > ERROR_MAX ? `${sliceWholeCharacters(error, 0, ERROR_MAX)}…` : error
}
