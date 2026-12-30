import { resourceLimitMessage } from './resourceLimit'

/**
 * @@@transfer-full - the server's transfer budget refused a file transfer (a 429 with `<scope>_<kind>_full`: the account's,
 * the group's or the service's monthly downloads, or stored bytes for an upload). One recognizer for every path that
 * meets it: asking again changes nothing (`retryableStatus`), and the person is told which allowance is used up.
 */
export type TransferBudgetFull = { scope: 'account' | 'group' | 'global'; kind: 'download' | 'storage' }

const FULL = /^(account|group|global)_(download|storage)_full$/

export const TRANSFER_NOT_CONFIGURED = 'file_transfer_not_configured'

/** Keep the same refusal code through a wrapped error, a PostgREST hint and a persisted outbox row. */
export function transferRefusalCode(error: unknown): string | null {
  let at: unknown = error
  for (let depth = 0; at !== null && at !== undefined && depth < 4; depth++) {
    const code = typeof at === 'string' ? at : (at as { code?: unknown }).code
    const hint = typeof at === 'object' && 'hint' in at ? at.hint : null
    for (const value of [code, hint]) {
      if (typeof value !== 'string') continue
      if (value === TRANSFER_NOT_CONFIGURED) return value
      const name = value.replace(/^file_transfer_/, '')
      if (FULL.test(name) || name === 'too_large') return name
    }
    if (typeof at !== 'object') return null
    at = (at as { cause?: unknown }).cause
  }
  return null
}

/** Only a safe, complete refusal or a known code may enter the durable outbox or upload progress. */
export function transferRefusalReason(error: unknown): string | null {
  return resourceLimitMessage(error) ?? transferRefusalCode(error)
}

export function transferBudgetFull(error: unknown): TransferBudgetFull | null {
  const code = transferRefusalCode(error)
  const match = code && FULL.exec(code)
  return match ? { scope: match[1] as TransferBudgetFull['scope'], kind: match[2] as TransferBudgetFull['kind'] } : null
}
