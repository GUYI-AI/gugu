// @@@one-retry-layer: the head read of the account revision drain fails at once when the network is down, so the drain's
// own backoff (which coming back online clears) is the only retry. With postgrest-js's built-in retry, a read that
// failed just before the network came back slept 1 s under the drain, and resume() could not cut it short.
import { afterEach, expect, it, vi } from 'vitest'

const fetchMock = vi.hoisted(() => vi.fn(async (..._args: unknown[]): Promise<Response> => { throw new TypeError('Failed to fetch') }))
vi.mock('../../../../apps/desktop/src/lib/supabase', async () => {
  const { createClient } = await import('@supabase/supabase-js')
  return { dataClient: createClient('https://db.example.test', 'anon', { global: { fetch: (...args: unknown[]) => fetchMock(...args) }, auth: { persistSession: false, autoRefreshToken: false } }) }
})
vi.mock('../../../../apps/desktop/src/lib/realtimeChannel', () => ({
  subscribePrivateUserEventBus: vi.fn(),
  unsubscribePrivateUserEventBus: vi.fn(),
}))
vi.mock('@gugu/core/cloud/backendReachability', () => ({ noteBackendAnswer: vi.fn() }))

afterEach(() => { vi.useRealTimers() })

it('a head read that fails on the network fails at once instead of sleeping in a retry', async () => {
  vi.useFakeTimers()
  const { createSupabaseAccountRevisionSource } = await import('../../../../apps/desktop/src/lib/account/supabaseAccountRevisionSource')
  const outcome = createSupabaseAccountRevisionSource().head(new AbortController().signal).then(() => 'resolved', () => 'rejected')
  await vi.advanceTimersByTimeAsync(0)
  await expect(Promise.race([outcome, Promise.resolve('pending')])).resolves.toBe('rejected')
  expect(fetchMock).toHaveBeenCalledTimes(1)
})
