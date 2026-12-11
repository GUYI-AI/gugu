// @vitest-environment jsdom
// SPEC §2.2: realtime down while reads answer is not "offline". With the link unknown (the socket fell, no request has
// said since), a read a surface asks for goes once; polls and retries of network reads wait until the link is up.
import { resetConnectionOwner } from '../../../support/connectionOwner'
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createNode, createReactHarness } from '../../../support/testHarness'
import { readByLink, replica, useReplica } from '@/lib/replica'
import { currentLink, noteRequest, noteSocket, onLink } from '@/lib/connection/connectionOwner'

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
  vi.useFakeTimers(); resetConnectionOwner(); readByLink((set) => { set(currentLink()); return onLink(set) })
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

// One key failing changes no other key: each key keeps its own value, freshness and failure (SPEC §2.1). Before the read
// ledger, a batch read was all or nothing (one chat's timeout held back every row of the batch).
const source: Record<string, string> = { good: 'g1' }
let goodReads = 0, badReads = 0
const cells = replica({
  name: 'test-key-isolation',
  scope: 'device',
  networkMode: 'online',
  refreshEvery: 10_000,
  retry: 3,
  retryDelay: () => 1_000,
  read: async (_owner, id: string) => {
    if (id === 'bad') { badReads += 1; throw new Error('read timed out') }
    goodReads += 1
    return source[id]
  },
})
const seen: Record<string, unknown> = {}
function Cell({ id }: { id: string }) { seen[id] = useReplica(cells, [id]); return null }
function Both() { return [createNode(Cell, { id: 'good', key: 'good' }), createNode(Cell, { id: 'bad', key: 'bad' })] }

it('a key that keeps failing leaves another key its value, and the other key still publishes what is new', async () => {
  await harness.render(createNode(Both, {}))
  await act(async () => { await vi.advanceTimersByTimeAsync(10) })
  expect(seen.good).toMatchObject({ state: 'value', value: 'g1' })
  await act(async () => { await vi.advanceTimersByTimeAsync(9_000) })
  expect(badReads).toBeGreaterThanOrEqual(4) // the first read and three retries, all failed
  expect(seen.bad).not.toMatchObject({ state: 'value' })
  expect(seen.good).toMatchObject({ state: 'value', value: 'g1' })

  source.good = 'g2'
  const before = goodReads
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
  expect(goodReads).toBeGreaterThan(before)
  expect(seen.good).toMatchObject({ state: 'value', value: 'g2' })
  expect(seen.bad).not.toMatchObject({ state: 'value' })
})
