import { AuthApiError, AuthRetryableFetchError, AuthUnknownError, type Session } from '@supabase/supabase-js'
import { getSupabaseAnonKey, getSupabaseUrl } from '@gugu/core/cloud/config'
import { withServerClock } from '@gugu/core/shared/serverClock'
import { authBoundedFetch } from './authBoundedFetch'

const fetchWithServerClock = withServerClock((input: RequestInfo | URL, init?: RequestInit) => authBoundedFetch(input, init))

/**
 * @@@one-refresh-request — one POST /auth/v1/token per call; the session coordinator owns every retry.
 *
 * auth-js `refreshSession` retries a failed request by itself (200·2ⁿ ms sleeps, up to 30 s) while holding the auth
 * lock, and nothing can wake it early. A refresh that started while the network was down slept through the network
 * coming back (after a laptop wake the new token came 6.7 s after the network, while realtime had already rejoined
 * with the expired one). One request per call lets the coordinator's own backoff and its network-back signal decide
 * when the next attempt goes out. Errors keep auth-js's shapes, which the coordinator reads
 * (`isAuthRetryableFetchError`, `code`).
 */
export async function refreshSessionOnce(refreshToken: string): Promise<{ data: { session: Session | null }; error: unknown }> {
  const anonKey = getSupabaseAnonKey()
  let response: Response
  try {
    response = await fetchWithServerClock(`${getSupabaseUrl()}/auth/v1/token?grant_type=refresh_token`, {
      method: 'POST',
      headers: { apikey: anonKey, Authorization: `Bearer ${anonKey}`, 'Content-Type': 'application/json;charset=UTF-8', 'X-Supabase-Api-Version': '2024-01-01' },
      body: JSON.stringify({ refresh_token: refreshToken }),
    })
  } catch (error) {
    return failed(new AuthRetryableFetchError(error instanceof Error ? error.message : String(error), 0))
  }
  if (response.status >= 502 && response.status <= 504) return failed(new AuthRetryableFetchError(response.statusText, response.status))
  const body: unknown = await response.json().catch(() => null)
  if (!body || typeof body !== 'object') return failed(new AuthUnknownError(`Token refresh answer was not JSON (${response.status})`, body))
  const answer = body as Record<string, unknown>
  if (!response.ok) {
    const code = typeof answer.code === 'string' ? answer.code : typeof answer.error_code === 'string' ? answer.error_code : undefined
    const message = [answer.msg, answer.message, answer.error_description, answer.error].find((part) => typeof part === 'string') as string | undefined
    return failed(new AuthApiError(message ?? `Token refresh failed (${response.status})`, response.status, code))
  }
  const session = answer as unknown as Session
  if (typeof session.access_token !== 'string' || typeof session.refresh_token !== 'string' || !session.user) {
    return failed(new AuthUnknownError('Token refresh answer had no session', body))
  }
  // authBoundedFetch drops the server's expires_at (@@@local-clock-expiry); derive it on the local clock like auth-js.
  return { data: { session: { ...session, expires_at: Math.round(Date.now() / 1000) + session.expires_in } }, error: null }
}

function failed(error: Error): { data: { session: null }; error: Error } {
  return { data: { session: null }, error }
}
