import { expect, it, vi } from 'vitest'
import { optimisticReplyFields } from '@gugu/core/shared/ui/messageListModels'
import { message } from '../../../support/testHarness'
import { ChatWindowCache, type ConversationSnapshot, type ConversationViewport } from '../../../../apps/desktop/src/store/chatWindowCache'

it('only reads the conversation histories to preview a reply', () => {
  const read = vi.fn(() => [message({ id: 'quoted', content: 'earlier', sender_user_id: 'peer' })])
  expect(optimisticReplyFields(read, null)).toEqual({ reply_to_message_id: null, reply_to_content: null, reply_to_sender_user_id: null })
  expect(read).not.toHaveBeenCalled()
  expect(optimisticReplyFields(read, 'quoted')).toEqual({ reply_to_message_id: 'quoted', reply_to_content: 'earlier', reply_to_sender_user_id: 'peer' })
  expect(read).toHaveBeenCalledTimes(1)
})

it('notifies the viewport only when the pending send reaches its own history', () => {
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
    expect(seen).toHaveLength(1)
    expect(seen[0]).not.toBe(before)
    expect(seen[0]).toBe(read())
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

it('merges a pending send and its confirmation once across matching tails, keeping navigation local', () => {
  const cache = new ChatWindowCache('viewer')
  const viewport: ConversationViewport = {}
  const stop = cache.subscribe('room', () => {}, undefined, viewport)
  const visible = () => cache.view('room', viewport).messageWindow
  const shared = () => cache.view('room').messageWindow
  try {
    const draft = message({ id: 'draft', chat_id: 'room', seq: -1, is_mine: true, delivered: false, local_send_state: 'sending' })
    cache.update('room', rows => [...rows, draft])
    cache.history('room', viewport).followForSend()
    const navigation = visible().navigationVersion
    const position = { afterSeq: 0, createdAt: draft.created_at }
    cache.update('room', rows => rows.map(row => ({ ...row, local_timeline: position })))
    expect(visible().messages[0]?.local_timeline).toEqual(position)
    expect(visible().messages[0]).toBe(shared().messages[0])

    cache.set('room', [{ ...draft, seq: 1, local_send_state: null }])
    expect(visible().messages).toMatchObject([{ id: 'draft', seq: 1, local_send_state: null }])
    expect(visible().messages[0]).toBe(shared().messages[0])
    expect(visible().navigationVersion).toBe(navigation)
    expect(visible().navigationVersion).not.toBe(shared().navigationVersion)
    cache.update('room', rows => rows.filter(row => row.id !== 'draft'))
    expect(visible().messages).toEqual([])
    expect(shared().messages).toEqual([])
  } finally { stop() }
})

it('does not reuse a merge for the same message key with a newer revision in another viewport', () => {
  const cache = new ChatWindowCache('viewer')
  const viewport: ConversationViewport = { passive: true }
  const old = message({ id: 'm', chat_id: 'room', ev: 1 })
  cache.set('room', [old])
  const stop = cache.subscribe('room', () => {}, undefined, viewport)
  try {
    const newer = { ...old, ev: 3, content: 'later edit' }
    cache.history('room', viewport).reset('room', [newer])
    cache.set('room', [{ ...old, ev: 2, content: 'earlier edit' }])
    expect(cache.view('room').messageWindow.messages[0]?.content).toBe('earlier edit')
    expect(cache.view('room', viewport).messageWindow.messages[0]).toBe(newer)
  } finally { stop() }
})

it('publishes a received row once per changed viewport and still shares readiness and reads', () => {
  const cache = new ChatWindowCache('viewer')
  const active: ConversationViewport = {}, preview: ConversationViewport = { passive: true }
  const listen = (viewport: ConversationViewport) => {
    const seen: ConversationSnapshot[] = []
    const stop = cache.subscribe('room', () => seen.push(cache.view('room', viewport)), undefined, viewport)
    seen.length = 0
    return { seen, stop }
  }
  const a = listen(active), b = listen(preview)
  try {
    const row = message({ id: 'incoming', chat_id: 'room', seq: 1, ev: 1 })
    cache.set('room', [row])
    for (const { seen } of [a, b]) {
      expect(seen).toHaveLength(1)
      expect(seen[0]!.messageWindow.messages).toMatchObject([{ id: 'incoming' }])
    }
    expect(cache.view('room').messageWindow.messages).toMatchObject([{ id: 'incoming' }])

    cache.history('room', preview).update([{ ...row, ev: 3, content: 'newer' }])
    a.seen.length = b.seen.length = 0
    cache.set('room', [{ ...row, ev: 2, content: 'edited' }])
    expect(a.seen).toHaveLength(1)
    expect(a.seen[0]!.messageWindow.messages[0]?.content).toBe('edited')
    expect(b.seen).toHaveLength(0)
    expect(cache.view('room', preview).messageWindow.messages[0]?.content).toBe('newer')

    a.seen.length = 0
    cache.patchView('room', { openSettled: true, loading: false })
    cache.patchView('room', { memberReadSeqs: { peer: 1 }, memberJoinSeqs: { peer: 0 } })
    for (const { seen } of [a, b]) {
      expect(seen).toMatchObject([{ openSettled: true, loading: false }, { memberReadSeqs: { peer: 1 } }])
    }
  } finally { a.stop(); b.stop() }
})
