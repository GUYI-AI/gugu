// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { agentFloodNotice } from '../../../../apps/desktop/src/lib/agentFloodAdjustments'
import { ownSettings } from '../../../../apps/desktop/src/lib/ownSettings'
import { followRendererSession, queryClient } from '../../../../apps/desktop/src/lib/replica'

afterEach(() => {
  queryClient.clear()
  followRendererSession('SIGNED_OUT', null)
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('cancels the pending transport retries of discarded group settings and flood reads', async () => {
  vi.useFakeTimers()
  const started = vi.fn(async (_input: RequestInfo | URL) => new Response('', { status: 520 }))
  vi.stubGlobal('fetch', started)
  followRendererSession('SIGNED_IN', 'user-1')
  const reads = Promise.allSettled([ownSettings.fetch('user'), agentFloodNotice.fetch('g1')])
  await vi.advanceTimersByTimeAsync(0)
  expect(started.mock.calls.map(([input]) => endpoint(input)).sort()).toEqual([
    '/rest/v1/agent_flood_adjustments', '/rest/v1/user_settings',
  ])
  queryClient.clear()
  const nextFetch = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response('[]'))
  vi.stubGlobal('fetch', nextFetch)
  await vi.advanceTimersByTimeAsync(1000)
  await reads
  expect(nextFetch.mock.calls.map(([input, init]) => [endpoint(input), new Headers(init?.headers).get('X-Retry-Count')])).toEqual([])
})

const endpoint = (input: RequestInfo | URL) => new URL(input instanceof Request ? input.url : String(input)).pathname
