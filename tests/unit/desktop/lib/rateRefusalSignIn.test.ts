// A refused request waits under authBoundedFetch, so the sign-in it was sent in ends the wait.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createEgress } from '../../../../packages/core/src/shared/egress'
import { authBoundedFetch } from '../../../../apps/desktop/src/lib/account/authBoundedFetch'
import { abortAuthSessionBoundary, keepAuthSessionBoundary, resetAuthSessionBoundary } from '../../../../apps/desktop/src/lib/authSessionLoss'

beforeEach(() => { vi.useFakeTimers(); resetAuthSessionBoundary() })
afterEach(() => vi.useRealTimers())

it.each([
  ['signed out', () => abortAuthSessionBoundary()],
  ['switched to another account', () => resetAuthSessionBoundary()],
  ['signed in to the same account again', () => { abortAuthSessionBoundary(); keepAuthSessionBoundary() }],
])('is sent once when the person has %s meanwhile', async (_name, leave) => {
  const send = vi.fn(async () => Response.json(
    { code: 'PT429', message: 'rate_limited', details: 'Retry after 5 seconds' }, { status: 429 }))
  const egress = createEgress({ name: 'test', fetch: send, webSocket: () => { throw new Error('none') }, classify: () => null })
  const answer = expect(authBoundedFetch('https://backend.invalid/rest/v1/rpc/x', { method: 'POST', body: '{}' }, egress.fetch)).rejects.toMatchObject({ name: 'AbortError' })
  await vi.advanceTimersByTimeAsync(1_000)
  leave()
  await vi.advanceTimersByTimeAsync(20_000)
  await answer
  expect(send).toHaveBeenCalledTimes(1)
})
