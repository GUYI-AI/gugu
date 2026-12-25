/**
 * 「帮助改进咕咕」:错误摘要默认发送,人可以随时关(owner 11-09:首登第一页「继续」下面一行勾选 + 设置 → 通用)。
 * 按安装 × 账号记。没记过的账号:海外版开着,只记「关了」;国内版关着(`optIn`),自己开过的另记一份。
 * 读不出记录时不当成开着:那份记录里可能正好有人关过,这一轮不发,直到人自己再选一次。
 */
export type ErrorSummaryDecision = 'unknown' | 'allowed' | 'denied'
export interface ErrorSummaryConsentSnapshot {
  eligible: boolean
  context: string | null
  decision: ErrorSummaryDecision
}

export const ERROR_SUMMARY_CONSENT_CHANNELS = {
  read: 'error-summary:consent-read',
  write: 'error-summary:consent-write',
  changed: 'error-summary:consent-changed',
} as const

/** This file is a local installation contract, never an outgoing event. */
interface ErrorSummaryConsentRecord {
  version: 1
  denied: Record<string, true>
  /** Written only where nothing is sent until someone turns it on. */
  allowed?: Record<string, true>
}

const SCOPE = /^(?:anonymous|[a-f0-9]{64})$/

function decodeErrorSummaryConsent(value: unknown): ErrorSummaryConsentRecord | null {
  if (value === null) return { version: 1, denied: {} }
  if (!value || typeof value !== 'object') return null
  const record = value as Partial<ErrorSummaryConsentRecord>
  if (record.version !== 1 || !record.denied || typeof record.denied !== 'object') return null
  const scopes = (map: object): Record<string, true> => {
    const kept: Record<string, true> = {}
    for (const [scope, flag] of Object.entries(map)) {
      if (SCOPE.test(scope) && flag === true) kept[scope] = true
    }
    return kept
  }
  const allowed = record.allowed && typeof record.allowed === 'object' ? scopes(record.allowed) : undefined
  return { version: 1, denied: scopes(record.denied), ...(allowed ? { allowed } : {}) }
}

/** The record with `scope` choosing `decision`; `allowed` is kept only for an opt-in build. */
function chosen(record: ErrorSummaryConsentRecord | null, scope: string, decision: 'allowed' | 'denied', optIn: boolean): ErrorSummaryConsentRecord {
  const denied = { ...record?.denied }, allowed = { ...record?.allowed }
  if (decision === 'denied') { denied[scope] = true; delete allowed[scope] }
  else { delete denied[scope]; if (optIn) allowed[scope] = true }
  return { version: 1, denied, ...(optIn ? { allowed } : {}) }
}

export function createErrorSummaryConsentStore(deps: {
  eligible: boolean
  /** Off until the person turns it on (the mainland China edition). */
  optIn?: boolean
  /** null = nothing saved yet; throws when the saved record cannot be read. */
  read: () => unknown
  save: (record: ErrorSummaryConsentRecord) => void
  scope: () => string | undefined
  changed: () => void
  withdraw: () => void
}) {
  let record: ErrorSummaryConsentRecord | null
  try { record = decodeErrorSummaryConsent(deps.read()) } catch { record = null }
  const blocked = new Set<string>()
  const optIn = deps.optIn === true
  const snapshot = (): ErrorSummaryConsentSnapshot => {
    const scope = deps.scope()
    if (!deps.eligible || scope === undefined) return { eligible: false, context: scope ?? null, decision: 'unknown' }
    if (record === null || blocked.has(scope)) return { eligible: true, context: scope, decision: 'unknown' }
    const off = record.denied[scope] || (optIn && !record.allowed?.[scope])
    return { eligible: true, context: scope, decision: off ? 'denied' : 'allowed' }
  }
  return {
    snapshot,
    /**
     * A person signed in: a box changed while nobody was signed in becomes theirs, and the sign-in page's box goes
     * back to its own default. So it never shows one person's choice to the next.
     */
    signedIn() {
      const scope = deps.scope()
      const carried = record?.denied.anonymous ? 'denied' : record?.allowed?.anonymous ? 'allowed' : null
      if (!carried || scope === undefined || scope === 'anonymous') return
      const next = chosen(record, scope, carried, optIn)
      delete next.denied.anonymous
      delete next.allowed?.anonymous
      // Off before disk I/O, as in `set`.
      blocked.add(scope)
      deps.save(next)
      record = next
      blocked.delete(scope)
      deps.changed()
    },
    block() {
      const scope = deps.scope()
      if (scope !== undefined) blocked.add(scope)
      deps.changed()
    },
    set(decision: unknown, expectedScope: unknown) {
      const scope = deps.scope()
      if (!deps.eligible || scope === undefined || expectedScope !== scope || (decision !== 'allowed' && decision !== 'denied')) throw new Error('Error summary consent is unavailable')
      // Turning it off takes effect before disk I/O, including when saving fails.
      if (decision === 'denied') { blocked.add(scope); deps.changed(); deps.withdraw() }
      const next = chosen(record, scope, decision, optIn)
      deps.save(next)
      record = next
      blocked.delete(scope)
      deps.changed()
      return snapshot()
    },
  }
}
