/**
 * The server answered and refused this write: the same write gets the same answer, so it is not sent again on its own.
 * Judged from what the server said, not its wording: a Postgres SQLSTATE (PostgREST passes the database's own through)
 * refuses unless its class is transient (connection 08, rollback 40, resources 53, operator 57, system 58, internal XX,
 * lock not available 55P03); an HTTP status refuses when it is a 4xx other than 401, 408, 425 or 429. No answer, a 5xx or
 * PostgREST's own PGRST codes (its connection and credential failures) may differ next time. Looks through `cause`:
 * a writer may wrap the server's error.
 */
export function isServerRefusal(error: unknown): boolean {
  for (let at = error, depth = 0; at && typeof at === 'object' && depth < 4; at = (at as { cause?: unknown }).cause, depth += 1) {
    const { code, status } = at as { code?: unknown; status?: unknown }
    if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)) return !/^(08|40|53|57|58|XX)/.test(code) && code !== '55P03'
    if (typeof status === 'number' && status >= 400 && status < 500) return ![401, 408, 425, 429].includes(status)
  }
  return false
}
