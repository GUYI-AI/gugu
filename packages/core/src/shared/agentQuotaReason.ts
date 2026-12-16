/** Which limit refused the turn: a 5-hour window, a weekly or monthly one, Gugu credits, an unnamed quota, or a request throttle. */
type AgentQuotaReason = 'five-hour' | 'weekly' | 'monthly' | 'credits' | 'exhausted' | 'rate-limited'

/**
 * Why an agent reply failed, as the host records it on the failure row (see `shared/ui/systemNotice.ts`) and on what an App
 * records of it. Each one is also the key of its line under `agent.turnFailure` in the messaging i18n namespace.
 * notAdmitted = Gugu never handed the batch to the agent; undelivered = no running Gugu instance holds the agent;
 * appUnavailable = the App it came from cannot run where the agent lives;
 * outcomeUnknown = Gugu handed it over but cannot know whether the agent took it, and does not resend it.
 */
export const AGENT_FAILURE_REASONS = [
  'fiveHourQuota', 'weeklyQuota', 'monthlyQuota', 'creditsQuota', 'quota', 'rateLimited', 'modelUnavailable', 'authentication', 'network', 'timeout', 'generic', 'notAdmitted', 'undelivered', 'appUnavailable', 'outcomeUnknown', 'deliveryRejected',
] as const
export type AgentFailureReason = (typeof AGENT_FAILURE_REASONS)[number]

function agentModelUnavailable(raw: string | null | undefined): boolean {
  return /model access HTTP 503|model[^\n]*(?:service.unavailable|is not available|is at capacity|not found|does not exist)/i.test(raw ?? '')
}

/** Provider diagnostics are classified here; only an unclassified (`generic`) failure shows the raw error. */
export function agentQuotaReason(raw: string | null | undefined): AgentQuotaReason | null {
  const text = raw ?? ''
  // The Gugu gateway's refusals: the account's credits, not a provider window.
  if (/"code"\s*:\s*"credits_exhausted"|\bnot enough quota to pre-consume for this request\b|用户额度不足/i.test(text)) return 'credits'
  const creditAmounts = /积分\s+(-?\d+(?:\.\d+)?)\s+remaining,\s*积分\s+(\d+(?:\.\d+)?)\s+required\b/i.exec(text)
  if (creditAmounts && Number(creditAmounts[1]) < Number(creditAmounts[2])) return 'credits'
  if (/weekly.{0,30}(?:limit|quota)|(?:limit|quota).{0,30}weekly|周限|每周.{0,8}(?:额度|上限)/i.test(text)) return 'weekly'
  if (/monthly.{0,30}(?:limit|quota)|(?:limit|quota).{0,30}monthly|月限|每月.{0,8}(?:额度|上限)/i.test(text)) return 'monthly'
  // Claude Code reports subscription windows as HTTP 429 too. An allowed usage snapshot is not a refusal.
  const quotaWindow = /\brateLimitType"?\s*[:=]\s*"?(five_hour|seven_day(?:_[a-z_]+)?|overage)\b/i.exec(text)?.[1]?.toLowerCase()
  if (quotaWindow && !/\bstatus"?\s*[:=]\s*"?allowed(?:_warning)?\b/i.test(text)) {
    return quotaWindow.startsWith('seven_day') ? 'weekly' : quotaWindow === 'five_hour' ? 'five-hour' : 'exhausted'
  }
  if (/\b(?:hit|reached) your (?:5[- ]hour|session) limit\b/i.test(text)) return 'five-hour'
  if (/\b(?:hit|reached) your limit\s*[·•.:-]?\s*resets\b/i.test(text)) return 'exhausted'
  if (/\b(?:usage_limit_reached|quota_exhausted|quota_exceeded|insufficient_g1_credits_balance|exhausted your daily quota)\b/i.test(text)) return 'exhausted'
  // A per-minute or per-second quota is a request throttle, even when the API says "quota exceeded".
  if (/\bquota exceeded[^\n]*\bper[- ](?:second|minute)\b|"(?:quotaId|quota_limit)"\s*:\s*"[^"]*Per(?:Second|Minute)/i.test(text)) return 'rate-limited'
  if (/quota exceeded|insufficient_quota|insufficient credits|(?:hit|reached|exceeded).{0,30}usage limit|额度.{0,8}(?:不足|用完)|余额不足/i.test(text)) return 'exhausted'
  if (/rate[_ -]?limit|too many requests|\bHTTP[ :]+429\b|\b(?:status(?: code)?|code)"?[ :=]+"?429\b|^\s*429\s*$/i.test(text)) return 'rate-limited'
  return null
}

/** An explicit provider reset instant. Retry-After and unzoned wall-clock text are not account reset times. */
export function agentQuotaResetAt(reason: AgentFailureReason, raw: string): number | undefined {
  if (!agentFailureIsQuota(reason)) return undefined
  const value = /\b(?:resetsAt|resets_at|quotaResetTimeStamp)"?\s*[:=]\s*"?(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})|\d{13}|\d{10})(?=$|["\s,}])/i.exec(raw)?.[1]
  if (!value) return undefined
  const timestamp = /^\d+$/.test(value) ? Number(value) * (value.length === 10 ? 1000 : 1) : Date.parse(value)
  return Number.isFinite(timestamp) ? timestamp : undefined
}

const QUOTA_FAILURE = {
  'five-hour': 'fiveHourQuota', weekly: 'weeklyQuota', monthly: 'monthlyQuota', credits: 'creditsQuota', exhausted: 'quota', 'rate-limited': 'rateLimited',
} as const

/** The provider-side reason a raw error names; null when it names none. */
export function agentFailureReason(raw: string | null | undefined): AgentFailureReason | null {
  const quota = agentQuotaReason(raw)
  if (quota) return QUOTA_FAILURE[quota]
  if (agentModelUnavailable(raw)) return 'modelUnavailable'
  const text = raw ?? ''
  if (/\b(?:401|403)\b.*(?:unauthorized|forbidden)|(?:HTTP|status(?: code)?)[ :]+(?:401|403)|authentication[_ -]?error|invalid[_ -]?api[_ -]?key/i.test(text)) return 'authentication'
  if (/ETIMEDOUT|\btimeout\b|timed out/i.test(text)) return 'timeout'
  if (/ECONNRESET|EPIPE|ECONNREFUSED|ENETUNREACH|EHOSTUNREACH|fetch failed/i.test(text)) return 'network'
  return null
}

/** Another model would get past it: the failure offers 「换模型」. */
export function agentFailureNeedsModelChoice(reason: AgentFailureReason | null): boolean {
  return agentFailureIsQuota(reason) || reason === 'modelUnavailable'
}

/** A limit on the model account itself: another account on the machine the agent runs on gets past it. */
export function agentFailureIsAccountQuota(reason: AgentFailureReason | null): boolean {
  return agentFailureIsQuota(reason) && reason !== 'creditsQuota'
}

/** A limit on the model account (or the Gugu credits) refused the turn: it says which, and when it resets if known. */
export function agentFailureIsQuota(reason: AgentFailureReason | null): boolean {
  return reason === 'fiveHourQuota' || reason === 'weeklyQuota' || reason === 'monthlyQuota' || reason === 'creditsQuota' || reason === 'quota'
}
