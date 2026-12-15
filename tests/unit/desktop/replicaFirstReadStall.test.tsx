// @vitest-environment jsdom
import { act } from 'react'
import { onlineManager } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createNode, createReactHarness } from '../../support/testHarness'
import { FIRST_READ_STALL_MS, queryClient, replica, stalledRetry, useReplica, type Reading } from '@/lib/replica'

/**
 * @@@first-read-stall: no read has a deadline of its own and a refresh only marks a first read on its way, so a first read
 * that never answers held whatever waited on it, unsaid (the new agent's first message, review of #5696). Past one deadline
 * the reading stays `unknown` with a `stalled` retry: the entry's reset (also what its read waits on, `onReset`).
 */
type Pending = { name: string; resolve: (value: string) => void; reject: (error: Error) => void }
let pending: Pending[] = []
const onReset = vi.fn()
const read = vi.fn((_device: string, name: string) => new Promise<string>((resolve, reject) => { pending.push({ name, resolve, reject }) }))
const model = replica({ name: 'first-read-stall', scope: 'device', read, onReset })
const online = replica({ name: 'first-read-stall-online', scope: 'device', read, networkMode: 'online' })

let harness: ReturnType<typeof createReactHarness>
let shown: Reading<string> = { state: 'unknown' }
function Reader({ of = model, name }: { of?: typeof model; name: string }) {
  shown = useReplica(of, [name])
  return createNode('span', {}, shown.state)
}
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  queryClient.clear()
  pending = []
  read.mockClear()
  onReset.mockClear()
  shown = { state: 'unknown' }
  harness = createReactHarness()
})
afterEach(() => { harness.cleanup(); onlineManager.setOnline(true); vi.useRealTimers() })

describe('a first read that never answers becomes a stalled reading with a retry (@@@first-read-stall)', () => {
  it('is said only past the deadline, and stays unknown', async () => {
    await harness.render(createNode(Reader, { name: 'a' }))
    await tick(0)
    expect(read).toHaveBeenCalledTimes(1)
    await tick(FIRST_READ_STALL_MS - 1)
    expect(shown).toEqual({ state: 'unknown' })
    await tick(1)
    expect(shown.state).toBe('unknown')
    expect(stalledRetry(shown)).toBeTypeOf('function')
  })

  it('a read paused for the link is not stalled (the connection says why)', async () => {
    onlineManager.setOnline(false)
    await harness.render(createNode(Reader, { of: online, name: 'b' }))
    await tick(FIRST_READ_STALL_MS * 2)
    expect(read).not.toHaveBeenCalled()
    expect(shown).toEqual({ state: 'unknown' })
  })

  it('the retry cancels the read on its way, reads afresh with a new deadline, and the old answer is not written', async () => {
    await harness.render(createNode(Reader, { name: 'c' }))
    await tick(FIRST_READ_STALL_MS)
    const first = pending[0]!
    await act(async () => { stalledRetry(shown)!() })
    await tick(0)
    expect(onReset).toHaveBeenCalledWith('c')
    expect(read).toHaveBeenCalledTimes(2)
    expect(shown).toEqual({ state: 'unknown' })

    await act(async () => { first.resolve('old answer') })
    await tick(0)
    expect(shown).toEqual({ state: 'unknown' })
    await tick(FIRST_READ_STALL_MS - 1)
    expect(stalledRetry(shown)).toBeUndefined()

    await act(async () => { pending[1]!.resolve('new answer') })
    await tick(0)
    expect(shown).toEqual(expect.objectContaining({ state: 'value', value: 'new answer' }))
  })

  it('an answer that comes after all clears the stall', async () => {
    await harness.render(createNode(Reader, { name: 'd' }))
    await tick(FIRST_READ_STALL_MS)
    expect(stalledRetry(shown)).toBeTypeOf('function')
    await act(async () => { pending[0]!.resolve('late') })
    await tick(0)
    expect(shown).toEqual(expect.objectContaining({ state: 'value', value: 'late' }))
    await tick(FIRST_READ_STALL_MS)
    expect(shown.state).toBe('value')
  })

  it('a failure is an error, not a stall, before or after the deadline', async () => {
    await harness.render(createNode(Reader, { name: 'e' }))
    await tick(0)
    await act(async () => { pending[0]!.reject(new Error('refused')) })
    await tick(FIRST_READ_STALL_MS)
    expect(shown).toEqual(expect.objectContaining({ state: 'error' }))

    await harness.render(createNode(Reader, { name: 'f' }))
    await tick(FIRST_READ_STALL_MS)
    expect(stalledRetry(shown)).toBeTypeOf('function')
    await act(async () => { pending.find((entry) => entry.name === 'f')!.reject(new Error('late refusal')) })
    await tick(0)
    expect(shown).toEqual(expect.objectContaining({ state: 'error' }))
    expect(stalledRetry(shown)).toBeUndefined()
  })
})
