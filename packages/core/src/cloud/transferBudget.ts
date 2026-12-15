/**
 * @@@transfer-full - the server's transfer budget refused a file transfer (a 429 with `<scope>_<kind>_full`: the account's,
 * the group's or the service's monthly downloads, or stored bytes for an upload). One recognizer for every path that
 * meets it: asking again changes nothing (`retryableStatus`), and the person is told which allowance is used up.
 */
export type TransferBudgetFull = { scope: 'account' | 'group' | 'global'; kind: 'download' | 'storage' }

const FULL = /^(account|group|global)_(download|storage)_full$/

/** The used-up allowance an error (or one it wraps, as `cause`) names; a bare code string too (a persisted reason). */
export function transferBudgetFull(error: unknown): TransferBudgetFull | null {
  let at: unknown = error
  for (let depth = 0; at !== null && at !== undefined && depth < 4; depth++) {
    const code = typeof at === 'string' ? at : (at as { code?: unknown }).code
    const match = typeof code === 'string' ? FULL.exec(code) : null
    if (match) return { scope: match[1] as TransferBudgetFull['scope'], kind: match[2] as TransferBudgetFull['kind'] }
    if (typeof at !== 'object') return null
    at = (at as { cause?: unknown }).cause
  }
  return null
}
