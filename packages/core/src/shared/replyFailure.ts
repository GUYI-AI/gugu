import { agentFailureIsQuota, type AgentFailureReason } from './agentQuotaReason'
import { turnFailureReason } from './ui/systemNotice'
import { sliceWholeCharacters } from './unicodeSlice'

/** The approved model-service failures, rendered as the Agent's own reply. */
export const REPLY_FAILURE_REASONS = ['fiveHourQuota', 'weeklyQuota', 'monthlyQuota', 'creditsQuota', 'quota', 'rateLimited', 'modelUnavailable', 'authentication', 'network', 'timeout'] as const

export function isReplyFailure(reason: AgentFailureReason | null): boolean {
  return REPLY_FAILURE_REASONS.some(candidate => candidate === reason)
}

export function replyFailureReason(message: Parameters<typeof turnFailureReason>[0] & { retracted_at?: string | null }) {
  const reason = message.retracted_at ? null : turnFailureReason(message)
  return isReplyFailure(reason) ? reason : null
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

// An unclassified failure carries the agent's own error after its fixed sentence, as written (only its length is bounded).
const DETAIL_LINE = '\nError: '
const DETAIL_MAX = 2000

export function turnFailureDetailLine(raw: string | undefined): string {
  const detail = raw?.trim()
  if (!detail) return ''
  return DETAIL_LINE + (detail.length > DETAIL_MAX ? `${sliceWholeCharacters(detail, 0, DETAIL_MAX)}…` : detail)
}

export function turnFailureDetail(content: string | null | undefined): string | null {
  const at = content?.indexOf(DETAIL_LINE) ?? -1
  return at < 0 ? null : content!.slice(at + DETAIL_LINE.length) || null
}

/** The card's one line for an agent's own error: a leading JSON object's `error.message` (or `message`), else the first line. */
export function turnFailureSummary(detail: string): string {
  const text = detail.trim()
  if (text.startsWith('{')) {
    for (let end = text.indexOf('}'); end >= 0; end = text.indexOf('}', end + 1)) {
      let value: unknown
      try { value = JSON.parse(text.slice(0, end + 1)) } catch { continue }
      const body = value as { error?: { message?: unknown }, message?: unknown }
      const message = body.error?.message ?? body.message
      if (typeof message === 'string' && message.trim()) return message.trim()
      break
    }
  }
  return text.split('\n', 1)[0]!
}
