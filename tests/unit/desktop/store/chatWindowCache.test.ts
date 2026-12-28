import { expect, it } from 'vitest'
import { message } from '../../../support/testHarness'
import { ChatWindowCache, type ConversationSnapshot, type ConversationViewport } from '../../../../apps/desktop/src/store/chatWindowCache'

it('retains the viewport snapshot until the send actually changes that viewport', () => {
  const cache = new ChatWindowCache('viewer')
  const viewport: ConversationViewport = {}
  const read = () => cache.view('room', viewport)
  const seen: ConversationSnapshot[] = []
  const stop = cache.subscribe('room', () => seen.push(read()), undefined, viewport)
  try {
    const before = read()
    seen.length = 0
    const pending = message({ id: 'draft', chat_id: 'room', seq: -1, local_send_state: 'sending' })
    cache.update('room', rows => [...rows, pending])
    expect(seen).toHaveLength(2)
    expect(seen[0]).toBe(before)
    expect(seen[1]).not.toBe(before)
    expect(seen[1]).toBe(read())
    expect(read().messageWindow.messages.map(row => row.id)).toEqual(['draft'])
    expect(cache.view('room').messageWindow.messages.map(row => row.id)).toEqual(['draft'])
  } finally { stop() }
})

it('keeps navigation private to each viewport and exposes changes to shared loading, readiness and seats', () => {
  const cache = new ChatWindowCache('viewer')
  const first: ConversationViewport = {}, other: ConversationViewport = { passive: true }
  const read = () => cache.view('room', first)
  const before = read(), second = cache.view('room', other)
  cache.history('room', first).followForSend()
  expect(read().messageWindow.navigationVersion).toBe(before.messageWindow.navigationVersion + 1)
  expect(cache.view('room', other)).toBe(second)
  cache.patchView('room', { loading: false })
  expect(read().loading).toBe(false)
  expect(cache.view('room', other).loading).toBe(false)
  cache.patchView('room', { openSettled: true })
  expect(read().openSettled).toBe(true)
  const reads = { peer: 8 }, joins = { peer: 2 }
  cache.patchView('room', { memberReadSeqs: reads, memberJoinSeqs: joins })
  expect(read().memberReadSeqs).toBe(reads)
  expect(read().memberJoinSeqs).toBe(joins)
  const joined = { peer: 5 }
  cache.patchView('room', { memberReadSeqs: reads, memberJoinSeqs: joined })
  expect(read().memberJoinSeqs).toBe(joined)
  expect(cache.view('room', other).memberJoinSeqs).toBe(joined)
})
