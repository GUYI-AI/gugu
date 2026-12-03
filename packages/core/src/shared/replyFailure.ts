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
