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
    if (typeof code === 'string' && (code === TRANSFER_NOT_CONFIGURED || FULL.test(code))) return code
    if (typeof at !== 'object') return null
    if (('hint' in at && at.hint === TRANSFER_NOT_CONFIGURED) ||
      (code === 'not_configured' && 'route' in at)) return TRANSFER_NOT_CONFIGURED
    at = (at as { cause?: unknown }).cause
  }
  return null
}

export function transferBudgetFull(error: unknown): TransferBudgetFull | null {
  const code = transferRefusalCode(error)
  const match = code && FULL.exec(code)
  return match ? { scope: match[1] as TransferBudgetFull['scope'], kind: match[2] as TransferBudgetFull['kind'] } : null
}
