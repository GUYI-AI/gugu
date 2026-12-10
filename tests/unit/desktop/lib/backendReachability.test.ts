// @vitest-environment jsdom
import { resetConnectionOwner } from '../../../support/connectionOwner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const db = vi.hoisted(() => ({
  rpc: vi.fn(),
}))
vi.mock('../../../../apps/desktop/src/lib/supabase', () => ({
  chatDb: { rpc: db.rpc },
}))
vi.mock('../../../../apps/desktop/src/lib/realtimeChannel', () => ({ subscribePrivateUserEventBus: vi.fn(), unsubscribePrivateUserEventBus: vi.fn() }))
vi.mock('../../../../apps/desktop/src/lib/log', () => ({ rendererLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }))

import { bindBackendProbe, noteBackendAnswer, subscribeBackendRecovered } from '../../../../packages/core/src/cloud/backendReachability'
import { noteRequest, noteSocket } from '../../../../apps/desktop/src/lib/connection/connectionOwner'
import { chatSeq, writeRead } from '../../../../apps/desktop/src/lib/readWriter'
import { readOutboxKind } from '../../../../apps/desktop/src/lib/outbox/kinds/read'
import { createOutbox, type Outbox } from '../../../../apps/desktop/src/lib/outbox/core'
import { fakeAccount, memoryStorage } from '../store/chatOutboxHarness'

const unbinds: Array<() => void> = []
// The window's one outbox with the read kind, over memory, for account 'me'.
let box: Outbox
let account: ReturnType<typeof fakeAccount>
beforeEach(() => {
  account = fakeAccount('me')
  resetConnectionOwner()
  box = createOutbox({ storage: memoryStorage(), account })
  box.register(readOutboxKind)
  ;(globalThis as Record<string, unknown>).__GUGU_OUTBOX__ = box
})
afterEach(() => {
  box.dispose(); delete (globalThis as Record<string, unknown>).__GUGU_OUTBOX__
  vi.useRealTimers()
  for (const unbind of unbinds.splice(0)) unbind(); db.rpc.mockReset()
})

// The host's reading (the device runtime host's heartbeat): the renderer has no such signal (SPEC §2.2).
describe('host: backend recovered = the heartbeat failed, then answered', () => {
  it('fires once on the failed → answered edge, never while the backend keeps answering', () => {
    unbinds.push(bindBackendProbe(() => {}))
    const recovered = vi.fn()
    unbinds.push(subscribeBackendRecovered(recovered))
    noteBackendAnswer(true)
    expect(recovered).not.toHaveBeenCalled()
    noteBackendAnswer(false)
    noteBackendAnswer(false)
    noteBackendAnswer(true)
    noteBackendAnswer(true)
    expect(recovered).toHaveBeenCalledOnce()
  })

  it('a host that binds again starts from "answering": the last outage does not fire for it', () => {
    const unbind = bindBackendProbe(() => {})
    noteBackendAnswer(false)
    unbind()
    unbinds.push(bindBackendProbe(() => {}))
    const recovered = vi.fn()
    unbinds.push(subscribeBackendRecovered(recovered))
    noteBackendAnswer(true)
    expect(recovered).not.toHaveBeenCalled()
  })
})

// @@@outbox-clock: a write that could not reach its target stays shown failed and goes again on the one retry clock
// (SPEC §2.3), at once when the link comes back. Before, it waited for the renderer's backend edge (a probe of the beat).
describe('a cloud read that could not be written goes out again on the retry clock', () => {
  const offline = { data: null, error: { message: 'Failed to fetch' } }
  const written = { data: [{ stream_id: 'main:c' }], error: null }
  it('is accepted once on disk, keeps the highest read per stream, and is sent again at 1, 2, 5 s until written', async () => {
    vi.useFakeTimers()
    db.rpc.mockResolvedValue(offline)
    // The local read position is the fact: writing it never fails for the caller.
    await writeRead({ kind: 'main', chatId: 'c', seq: chatSeq(7) })
    await writeRead({ kind: 'main', chatId: 'c', seq: chatSeq(9) })
    await writeRead({ kind: 'main', chatId: 'c', seq: chatSeq(8) })
    expect(box.items()).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(20_100) // 1 + 4 + 15 s in the foreground, then failed
    expect(box.items()[0]).toMatchObject({ state: 'failed', payload: { seq: 9 } })
    const foreground = db.rpc.mock.calls.length
    await vi.advanceTimersByTimeAsync(1_000)
    expect(db.rpc).toHaveBeenCalledTimes(foreground + 1)
    expect(box.items()[0]).toMatchObject({ state: 'failed' }) // still shown failed while it goes again
    await vi.advanceTimersByTimeAsync(2_000)
    expect(db.rpc).toHaveBeenCalledTimes(foreground + 2)
    db.rpc.mockResolvedValue(written)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(db.rpc).toHaveBeenCalledTimes(foreground + 3)
    expect(db.rpc).toHaveBeenLastCalledWith('mark_stream_read', expect.objectContaining({ p_chat_id: 'c', p_seq: 9 }))
    expect(box.items()).toEqual([])
    await vi.advanceTimersByTimeAsync(60_000)
    expect(db.rpc).toHaveBeenCalledTimes(foreground + 3)
  })

  it('sends nothing while the link is down, and once at once when it is back', async () => {
    vi.useFakeTimers()
    db.rpc.mockResolvedValue(offline)
    await writeRead({ kind: 'main', chatId: 'c', seq: chatSeq(4) })
    await vi.advanceTimersByTimeAsync(20_100)
    noteSocket('close'); noteRequest('failed') // the link is down
    const before = db.rpc.mock.calls.length
    await vi.advanceTimersByTimeAsync(120_000)
    expect(db.rpc).toHaveBeenCalledTimes(before)
    db.rpc.mockResolvedValue(written)
    noteSocket('open')
    await vi.advanceTimersByTimeAsync(10)
    expect(db.rpc).toHaveBeenCalledTimes(before + 1)
    expect(box.items()).toEqual([])
  })

  it('an account switch never writes the previous account\'s reads under the next one; they wait for their owner', async () => {
    vi.useFakeTimers()
    db.rpc.mockResolvedValue(offline)
    await writeRead({ kind: 'main', chatId: 'shared-group', seq: chatSeq(12) })
    await vi.advanceTimersByTimeAsync(20_100)
    account.set('someone-else')
    await box.loaded()
    db.rpc.mockReset()
    db.rpc.mockResolvedValue({ data: [{ stream_id: 'main:shared-group' }], error: null })
    await vi.advanceTimersByTimeAsync(120_000)
    expect(db.rpc).not.toHaveBeenCalled()
    account.set('me')
    await box.loaded()
    await vi.advanceTimersByTimeAsync(10)
    expect(db.rpc).toHaveBeenCalledExactlyOnceWith('mark_stream_read', expect.objectContaining({ p_chat_id: 'shared-group', p_seq: 12 }))
  })
})
