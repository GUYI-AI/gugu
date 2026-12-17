import { agentFailureIsQuota, type AgentFailureReason } from './agentQuotaReason'
import { isPendingDelivery, turnFailureReason } from './ui/systemNotice'
import { sliceWholeCharacters } from './unicodeSlice'

/** The model-service failures the Agent says in its approved words; any other failure row says what is stored in it. */
export const REPLY_FAILURE_REASONS = ['fiveHourQuota', 'weeklyQuota', 'monthlyQuota', 'creditsQuota', 'quota', 'rateLimited', 'modelUnavailable', 'authentication', 'network', 'timeout'] as const

export function isReplyFailure(reason: AgentFailureReason | null): boolean {
  return REPLY_FAILURE_REASONS.some(candidate => candidate === reason)
}

/** A failure row is the Agent's own message in the chat; a row still waiting for delivery is not drawn there. */
export function replyFailureReason(message: Parameters<typeof turnFailureReason>[0] & { retracted_at?: string | null }) {
  return message.retracted_at || isPendingDelivery(message) ? null : turnFailureReason(message)
}

/** `cause` keys the reply's sentence; `quota` = it names a limit (and its reset time, when the provider gave one). */
export function replyFailureCopy(reason: AgentFailureReason) {
  const quota = agentFailureIsQuota(reason)
  const session = quota || reason === 'modelUnavailable' || reason === 'authentication'
  return { cause: reason, quota, session }
}

// Keep the existing notice marker and its database matching intact. The readable body carries only the UTC instant.
const RESET_LINE = '\nQuota resets at '

export function replyFailureResetLine(at: number): string {
  return RESET_LINE + new Date(at).toISOString()
}

export function replyFailureResetAt(content: string | null): number | undefined {
  const value = content?.split(RESET_LINE)[1]
  if (!value || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return undefined
  const at = Date.parse(value)
  return Number.isFinite(at) ? at : undefined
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
