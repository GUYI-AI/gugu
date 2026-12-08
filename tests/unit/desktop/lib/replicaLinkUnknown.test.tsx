// @vitest-environment jsdom
// SPEC §2.2: realtime down while reads answer is not "offline". With the link unknown (the socket fell, no request has
// said since), a read a surface asks for goes once; polls and retries of network reads wait until the link is up.
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createNode, createReactHarness } from '../../../support/testHarness'
import { readByLink, replica, useReplica } from '@/lib/replica'
import { _resetConnectionOwnerForTesting, currentLink, noteRequest, noteSocket, onLink } from '@/lib/connection/connectionOwner'

let reads = 0
let failing = false
const rows = replica({
  name: 'test-link-unknown',
  scope: 'device',
  networkMode: 'online',
  refreshEvery: 10_000,
  retry: 3,
  retryDelay: () => 1_000,
  read: async (_owner, id: string) => {
    reads += 1
    if (failing) throw new Error('read failed')
    return `${id} ${reads}`
  },
})

let harness: ReturnType<typeof createReactHarness>
let shown: unknown = null
function Reader({ id }: { id: string }) { shown = useReplica(rows, [id]); return null }
beforeEach(() => {
  vi.useFakeTimers(); _resetConnectionOwnerForTesting(); readByLink((set) => { set(currentLink()); return onLink(set) })
  reads = 0; failing = false; harness = createReactHarness()
})
afterEach(() => { harness.cleanup(); vi.useRealTimers() })

it('reads a surface that opens while the link is unknown, then polls only once a request answered', async () => {
  act(() => noteSocket('close'))
  expect(currentLink()).toBe('unknown')
  await harness.render(createNode(Reader, { id: 'a' }))
  await act(async () => { await vi.advanceTimersByTimeAsync(10) })
  expect(reads).toBe(1) // the person opened it: it reads
  expect(shown).toMatchObject({ state: 'value' })

  await act(async () => { await vi.advanceTimersByTimeAsync(35_000) })
  expect(reads).toBe(1) // no poll while unknown

  act(() => noteRequest('answered')) // the fetch layer saw an HTTP answer: reads work, realtime is what is down
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
  expect(reads).toBe(2)
})

it('does not retry a failed read while the link is unknown; reads it again when a request answers', async () => {
  act(() => noteSocket('close'))
  failing = true
  await harness.render(createNode(Reader, { id: 'b' }))
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
  expect(reads).toBe(1)

  failing = false
  act(() => noteRequest('answered'))
  await act(async () => { await vi.advanceTimersByTimeAsync(10) })
  expect(reads).toBe(2)
  expect(shown).toMatchObject({ state: 'value' })
})
