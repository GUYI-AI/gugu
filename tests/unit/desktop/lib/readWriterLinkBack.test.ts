// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const db = vi.hoisted(() => ({ rpc: vi.fn() }))
vi.mock('../../../../apps/desktop/src/lib/supabase', () => ({ chatDb: { rpc: db.rpc } }))
vi.mock('../../../../apps/desktop/src/lib/log', () => ({ rendererLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }))

import { freshLink } from '../../../support/freshLink'
import { link } from '../../../../apps/desktop/src/lib/connection/link'
import { chatSeq, writeRead } from '../../../../apps/desktop/src/lib/readWriter'
import { readOutboxKind } from '../../../../apps/desktop/src/lib/outbox/kinds/read'
import { createOutbox, type Outbox } from '../../../../apps/desktop/src/lib/outbox/core'
import { fakeAccount, memoryStorage } from '../store/chatOutboxHarness'

const back = () => { link.os(false); link.os(true) }
// The window's one outbox with the read kind, over memory, for account 'me'.
let box: Outbox
let account: ReturnType<typeof fakeAccount>
beforeEach(() => {
  freshLink()
  account = fakeAccount('me')
  box = createOutbox({ storage: memoryStorage(), account })
  box.register(readOutboxKind)
  ;(globalThis as Record<string, unknown>).__GUGU_OUTBOX__ = box
})
afterEach(() => {
  box.dispose(); delete (globalThis as Record<string, unknown>).__GUGU_OUTBOX__
  vi.useRealTimers()
  db.rpc.mockReset()
})

describe('a cloud read that could not be written goes out again when the link is back', () => {
  const offline = { data: null, error: { message: 'Failed to fetch' } }
  it('is accepted once on disk, keeps the highest read per stream, and writes it once when the link is back', async () => {
    vi.useFakeTimers()
    db.rpc.mockResolvedValue(offline)
    // The local read position is the fact: writing it never fails for the caller.
    await writeRead({ kind: 'main', chatId: 'c', seq: chatSeq(7) })
    await writeRead({ kind: 'main', chatId: 'c', seq: chatSeq(9) })
    await writeRead({ kind: 'main', chatId: 'c', seq: chatSeq(8) })
    expect(box.items()).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(25_000)
    expect(box.items()[0]).toMatchObject({ state: 'failed', payload: { seq: 9 } })
    db.rpc.mockReset()
    db.rpc.mockResolvedValue({ data: [{ stream_id: 'main:c' }], error: null })
    back()
    await vi.advanceTimersByTimeAsync(10)
    expect(db.rpc).toHaveBeenCalledExactlyOnceWith('mark_stream_read', expect.objectContaining({ p_chat_id: 'c', p_seq: 9 }))
    expect(box.items()).toEqual([])
    back()
    await vi.advanceTimersByTimeAsync(10)
    expect(db.rpc).toHaveBeenCalledOnce()
  })

  it('a read still not written then waits for the next one (local is the fact)', async () => {
    vi.useFakeTimers()
    db.rpc.mockResolvedValue(offline)
    await writeRead({ kind: 'thread', chatId: 'c', rootId: 'r', seq: chatSeq(4) })
    await vi.advanceTimersByTimeAsync(25_000)
    const attempts = db.rpc.mock.calls.length
    back()
    await vi.advanceTimersByTimeAsync(10)
    expect(db.rpc).toHaveBeenCalledTimes(attempts + 1)
    expect(box.items()[0]).toMatchObject({ state: 'failed' })
    db.rpc.mockReset()
    db.rpc.mockResolvedValue({ data: [{ stream_id: 'thread:c:r' }], error: null })
    back()
    await vi.advanceTimersByTimeAsync(10)
    expect(db.rpc).toHaveBeenCalledExactlyOnceWith('mark_stream_read', expect.objectContaining({ p_chat_id: 'c', p_thread_root_id: 'r', p_seq: 4 }))
    expect(box.items()).toEqual([])
  })

  it('an account switch never writes the previous account\'s reads under the next one; they wait for their owner', async () => {
    vi.useFakeTimers()
    db.rpc.mockResolvedValue(offline)
    await writeRead({ kind: 'main', chatId: 'shared-group', seq: chatSeq(12) })
    await vi.advanceTimersByTimeAsync(25_000)
    account.set('someone-else')
    await box.loaded()
    db.rpc.mockReset()
    db.rpc.mockResolvedValue({ data: [{ stream_id: 'main:shared-group' }], error: null })
    back()
    await vi.advanceTimersByTimeAsync(10)
    expect(db.rpc).not.toHaveBeenCalled()
    account.set('me')
    await box.loaded()
    back()
    await vi.advanceTimersByTimeAsync(10)
    expect(db.rpc).toHaveBeenCalledExactlyOnceWith('mark_stream_read', expect.objectContaining({ p_chat_id: 'shared-group', p_seq: 12 }))
  })
})

// A read position is a seat's. The server refuses one from a reader of the topic without a seat (can_act_as: 400, P0001);
// the outbox ends it at once, and a read once the seat is there is sent and taken.
describe('a read where I hold no seat', () => {
  const refused = { data: null, error: { code: 'P0001', message: 'not authorized to mark stream read for chat topic-1', details: null, hint: null }, status: 400, statusText: 'Bad Request' }
  it('is refused once and not sent again; a read after the seat came is sent and taken', async () => {
    vi.useFakeTimers()
    db.rpc.mockResolvedValue(refused)
    await writeRead({ kind: 'main', chatId: 'topic-1', seq: chatSeq(5) })
    await vi.advanceTimersByTimeAsync(25_000)
    back()
    await vi.advanceTimersByTimeAsync(25_000)
    expect(db.rpc).toHaveBeenCalledExactlyOnceWith('mark_stream_read', expect.objectContaining({ p_chat_id: 'topic-1', p_seq: 5 }))
    expect(box.items()).toMatchObject([{ state: 'failed', failure: { reason: 'rejected' } }])
    db.rpc.mockReset()
    db.rpc.mockResolvedValue({ data: [{ stream_id: 'main:topic-1', last_read_seq: 6, is_marked_unread: false, version: 1 }], error: null })
    await writeRead({ kind: 'main', chatId: 'topic-1', seq: chatSeq(6) })
    await vi.advanceTimersByTimeAsync(10)
    expect(db.rpc).toHaveBeenCalledExactlyOnceWith('mark_stream_read', expect.objectContaining({ p_chat_id: 'topic-1', p_seq: 6 }))
    expect(box.items()).toEqual([])
  })
})
