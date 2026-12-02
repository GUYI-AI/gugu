import type { AgentFailureReason } from './agentQuotaReason'
import { turnFailureReason } from './ui/systemNotice'

/** The six approved model-service failures, rendered as the Agent's own reply. */
export const REPLY_FAILURE_REASONS = ['weeklyQuota', 'monthlyQuota', 'quota', 'rateLimited', 'modelUnavailable', 'authentication', 'network', 'timeout'] as const

export function isReplyFailure(reason: AgentFailureReason | null): boolean {
  return REPLY_FAILURE_REASONS.some(candidate => candidate === reason)
}

export function replyFailureReason(message: Parameters<typeof turnFailureReason>[0] & { retracted_at?: string | null }) {
  const reason = message.retracted_at ? null : turnFailureReason(message)
  return isReplyFailure(reason) ? reason : null
}

export function replyFailureCopy(reason: AgentFailureReason) {
  const cause = reason === 'weeklyQuota' || reason === 'monthlyQuota' ? 'quota' : reason
  const session = cause === 'quota' || cause === 'modelUnavailable' || cause === 'authentication'
  return { cause, session }
}
