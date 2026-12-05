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

// An unclassified failure carries the agent's own error after its fixed sentence, as written (only its length is bounded).
const DETAIL_LINE = '\nError: '
const DETAIL_MAX = 2000

export function turnFailureDetailLine(raw: string | undefined): string {
  const detail = raw?.trim()
  if (!detail) return ''
  return DETAIL_LINE + (detail.length > DETAIL_MAX ? `${detail.slice(0, DETAIL_MAX)}…` : detail)
}

export function turnFailureDetail(content: string | null | undefined): string | null {
  const at = content?.indexOf(DETAIL_LINE) ?? -1
  return at < 0 ? null : content!.slice(at + DETAIL_LINE.length) || null
}
