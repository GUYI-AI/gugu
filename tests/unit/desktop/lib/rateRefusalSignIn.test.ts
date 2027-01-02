// A refused request is sent again only for as long as the sign-in it was sent in lasts.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createEgress, installEgress } from '../../../../packages/core/src/shared/egress'
import { provisionOwnedAgent } from '../../../../packages/core/src/cloud/ownedAgent'
import { syncAgentSessionArchival } from '../../../../packages/core/src/cloud/sessionArchival'
import { authBoundedFetch } from '../../../../apps/desktop/src/lib/account/authBoundedFetch'
import { abortAuthSessionBoundary, keepAuthSessionBoundary, resetAuthSessionBoundary } from '../../../../apps/desktop/src/lib/authSessionLoss'

// The configured backend, whatever the environment of the run says.
vi.mock('../../../../packages/core/src/cloud/ownServer', () => ({ ownServer: () => ({ url: 'https://backend.invalid', anonKey: 'anon' }) }))

beforeEach(() => {
  vi.useFakeTimers()
  resetAuthSessionBoundary()
})
afterEach(() => { vi.useRealTimers() })

function refusing() {
  const send = vi.fn(async () => Response.json(
    { code: 'PT429', message: 'rate_limited', details: 'Retry after 5 seconds' }, { status: 429 }))
  return { send, egress: createEgress({ name: 'test', fetch: send, webSocket: () => { throw new Error('none') }, classify: () => null }) }
}

const leavings = [
  ['signed out', () => abortAuthSessionBoundary()],
  ['switched to another account', () => resetAuthSessionBoundary()],
  ['signed in to the same account again', () => { abortAuthSessionBoundary(); keepAuthSessionBoundary() }],
] as const

it('is sent again while the sign-in lasts', async () => {
  const { send, egress } = refusing()
  const answer = authBoundedFetch('https://backend.invalid/rest/v1/rpc/x', { method: 'POST', body: '{}' }, egress.fetch)
  await vi.advanceTimersByTimeAsync(20_000)
  expect((await answer).status).toBe(429)
  expect(send).toHaveBeenCalledTimes(3)
})

it.each(leavings)('is sent once when the person has %s meanwhile', async (_name, leave) => {
  const { send, egress } = refusing()
  const answer = expect(authBoundedFetch('https://backend.invalid/rest/v1/rpc/x', { method: 'POST', body: '{}' }, egress.fetch))
    .rejects.toMatchObject({ name: 'AbortError' })
  await vi.advanceTimersByTimeAsync(1_000)
  leave()
  await vi.advanceTimersByTimeAsync(20_000)
  await answer
  expect(send).toHaveBeenCalledTimes(1)
})

// These post with a token in hand and no sign-in signal, so they are never sent again.
it.each(leavings)('a direct POST is sent once when the person has %s meanwhile', async (_name, leave) => {
  const agent = refusing(), archival = refusing()
  installEgress(archival.egress)
  const provisioned = expect(provisionOwnedAgent({ supabaseUrl: 'https://backend.invalid', anonKey: 'anon', accessToken: 'first',
    displayName: 'a', avatar: null, agentType: 'claude-code', deviceId: 'd', fetchImpl: agent.egress.fetch })).rejects.toThrow('rate_limited')
  const archived = expect(syncAgentSessionArchival('a', 'd', 'first',
    { operationId: 'o', revision: 1, archivedAt: null, intervals: [] })).rejects.toThrow('rate_limited')
  await vi.advanceTimersByTimeAsync(1_000)
  leave()
  await vi.advanceTimersByTimeAsync(20_000)
  await Promise.all([provisioned, archived])
  expect([agent.send.mock.calls.length, archival.send.mock.calls.length]).toEqual([1, 1])
})
