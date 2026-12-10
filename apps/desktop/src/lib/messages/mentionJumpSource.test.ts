// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { openMentionJumpSource, parseMentionJumpSnapshot, useConversationMentionAttention, type MentionAttention, type MentionJumpPort, type MentionJumpSnapshot } from './mentionJumpSource'

const wire = vi.hoisted(() => ({ subscribe: vi.fn(), unsubscribe: vi.fn(), rpc: vi.fn() }))
vi.mock('../realtimeChannel', () => ({ subscribePrivateTopic: wire.subscribe, unsubscribePrivateTopic: wire.unsubscribe }))
vi.mock('../supabase', () => ({ chatDb: { rpc: wire.rpc } }))
const one = { message_id: 'm1', seq: 101 }, two = { message_id: 'm2', seq: 112 }
const empty = { count: 0, oldest: null, head_seq: 0 }
const snapshotOf = (count: number, oldest: MentionJumpSnapshot['oldest'], head_seq = 0) => ({ count, oldest, head_seq })
const turns = async () => { for (let i = 0; i < 8; i++) await Promise.resolve() }
function suspended<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(end => { resolve = end })
  return { promise, resolve }
}

it('both devices on the same private account refresh immediately after the exact settled marker; other accounts and rooms do not', async () => {
  type Handle = { topic: string; event: string; run: (payload: unknown) => void }
  const callbacks = new Set<Handle>()
  const views = new Map<string, MentionAttention | null>()
  let queue = [one, two]
  const snapshot = () => snapshotOf(queue.length, queue[0] ?? null)
  const emit = (topic: string, payload: unknown) => {
    for (const item of callbacks) if (item.topic === topic && item.event === 'mention_jumps_changed') item.run(payload)
  }
  wire.subscribe.mockImplementation((topic: string, event: string, run: (payload: unknown) => void) => {
    const handle = { topic, event, run }
    callbacks.add(handle)
    return handle
  })
  wire.unsubscribe.mockImplementation((handle: Handle) => { callbacks.delete(handle) })
  wire.rpc.mockImplementation(async (name: string, args: { p_chat_id: string; p_message_id?: string; p_seq?: number }) => {
    if (name === 'read_mention_jumps' || name === 'open_mention_jumps') return { data: snapshot(), error: null }
    expect(name).toBe('acknowledge_mention_jump')
    expect(args.p_chat_id).toBe('room')
    expect(args.p_seq).toBe(queue.find(item => item.message_id === args.p_message_id)?.seq)
    queue = queue.filter(marker => marker.message_id !== args.p_message_id)
    emit('user:same-user', { chat_id: args.p_chat_id }) // one directional server-like broadcast (no count or message id)
    return { data: snapshot(), error: null }
  })
  function Presented({ id, account, chat }: { id: string; account: string; chat: string }) {
    const attention = useConversationMentionAttention(account, chat, true)
    views.set(id, attention)
    return null
  }
  const device = async (id: string, account: string, chat: string) => {
    const root = createRoot(document.createElement('div'))
    await act(async () => { root.render(createElement(Presented, { id, account, chat })); await turns() })
    let mounted = true
    return async () => {
      if (mounted) { mounted = false; await act(async () => root.unmount()) }
    }
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const a = await device('desktop', 'same-user', 'room'), b = await device('phone', 'same-user', 'room')
  const c = await device('other', 'other-user', 'room'), d = await device('another-room', 'same-user', 'another')
  const check = (id: string, expected: MentionJumpSnapshot) => expect(views.get(id)).toMatchObject(expected)
  try {
    check('phone', snapshotOf(2, one))
    await act(async () => { await views.get('desktop')!.acknowledge(two); await turns() })
    for (const id of ['desktop', 'phone']) check(id, snapshotOf(1, one))
    for (const id of ['other', 'another-room']) check(id, snapshotOf(2, one))
    const phoneHandler = [...callbacks].filter(item => item.topic === 'user:same-user' && item.event === 'mention_jumps_changed')[1]!
    await b() // real unmount, not a mock cleanup signal
    const phoneReadAfterUnmount = views.get('phone')
    await act(async () => {
      await views.get('desktop')!.acknowledge(one)
      phoneHandler.run({ chat_id: 'room' }) // even a callback already queued at teardown is inert
      await turns()
    })
    check('desktop', empty)
    expect(views.get('phone')).toEqual(phoneReadAfterUnmount)
    const returnedPhone = await device('phone', 'same-user', 'room')
    check('phone', empty)
    await returnedPhone()
  } finally {
    await a(); await b(); await c(); await d()
    vi.unstubAllGlobals()
  }
  expect(callbacks.size).toBe(0)
})

it('never paints an older read after an ack, retains the exact unsettled marker on failure, and refuses writes after a scope change', async () => {
  const old = suspended<MentionJumpSnapshot>()
  let live = true
  const previous = snapshotOf(2, one), next = snapshotOf(1, two, one.seq)
  const publish = vi.fn()
  let notify = () => {}
  const port: MentionJumpPort = {
    open: vi.fn().mockResolvedValue(previous),
    read: vi.fn().mockReturnValueOnce(old.promise).mockResolvedValue(next),
    acknowledge: vi.fn().mockResolvedValueOnce(next).mockRejectedValueOnce(new Error('Synthetic offline')).mockResolvedValue(empty),
    subscribe: (_uid, _chat, run) => { notify = run; return () => {} },
  }
  const source = openMentionJumpSource({
    accountId: 'one', chatId: 'r', current: () => live, publish, failed: vi.fn(),
  }, port)
  try {
    await turns()
    expect(publish).toHaveBeenLastCalledWith(previous)
    notify(); await turns()
    await source.acknowledge(one)
    expect(publish).toHaveBeenLastCalledWith(next)
    old.resolve(previous); await turns()
    expect(publish).toHaveBeenLastCalledWith(next)
    await expect(source.acknowledge(two)).rejects.toThrow('Synthetic offline')
    await turns()
    expect(publish).toHaveBeenLastCalledWith(next)
    await source.acknowledge(two)
    expect(publish).toHaveBeenLastCalledWith(empty)
    live = false
    await source.acknowledge(one)
    expect(port.acknowledge).toHaveBeenCalledTimes(3)
    expect(vi.mocked(port.acknowledge).mock.calls)
      .toEqual([['r', one], ['r', two], ['r', two]])
  } finally { source.close() }
})

it('rejects missing IDs and malformed counts rather than guessing a marker', () => {
  expect(parseMentionJumpSnapshot(empty)).toEqual(empty)
  expect(parseMentionJumpSnapshot(snapshotOf(100, one))).toEqual(snapshotOf(100, one))
  const album = snapshotOf(1, { ...two, anchor: one })
  expect(parseMentionJumpSnapshot(album)).toEqual(album)
  for (const bad of [
    undefined, [], snapshotOf(0, one), snapshotOf(1, null), snapshotOf(101, one), snapshotOf(0, null, -1),
    snapshotOf(1, { message_id: '', seq: 4 }), { count: 1, oldest: { message_id: 'm1', seq: '4' }, head_seq: 0 },
    snapshotOf(1, { ...two, anchor: { ...one, seq: 0 } }),
  ]) expect(() => parseMentionJumpSnapshot(bad)).toThrow('Invalid mention jump snapshot')
})


it('opens explicitly once and only queries after own targeted @, recalls, private hidden/handled and reconnect', async () => {
  const callbacks = new Map<string, { run: (payload: unknown) => void; reconnect?: () => void }>()
  wire.subscribe.mockImplementation((topic: string, event: string, run: (payload: unknown) => void, flags?: { onSubscribed?: () => void }) => {
    const key = `${topic}/${event}`
    callbacks.set(key, { run, reconnect: flags?.onSubscribed })
    return key
  })
  wire.unsubscribe.mockImplementation((key: string) => callbacks.delete(key))
  wire.rpc.mockClear().mockResolvedValue({ data: empty, error: null })
  const source = openMentionJumpSource({
    accountId: 'here', chatId: 'room', current: () => true, publish: vi.fn(), failed: vi.fn(),
  })
  const emit = (channel: string, event: string, payload: unknown) => callbacks.get(`${channel}/${event}`)?.run(payload)
  const emitMessage = (rest: Record<string, unknown>) => emit('chat:room', 'message', {
    row: { chat_id: 'room', sender_user_id: 'sender', is_whisper: false, thread_root_id: null, ...rest },
  })
  const names = () => wire.rpc.mock.calls.map(([name]) => name)
  try {
    await turns()
    expect(names()).toEqual(['open_mention_jumps'])
    emitMessage({ to_user_ids: [] })
    emitMessage({ to_user_ids: ['other'] })
    emitMessage({ to_user_ids: ['here'], sender_user_id: 'here' })
    emitMessage({ to_user_ids: ['here'], is_whisper: true })
    emitMessage({ to_user_ids: ['here'], thread_root_id: 'thread' })
    emitMessage({ to_user_ids: ['here'], chat_id: 'other' })
    emit('chat:room', 'hidden', { ev: 3, seq: 6 })
    emit('chat:room', 'room', { kind: 'roster' })
    emit('user:here', 'row', { chat_id: 'room', seq: 6 })
    emit('user:here', 'mention_jumps_changed', { chat_id: 'other' })
    await turns()
    expect(names()).toEqual(['open_mention_jumps'])
    for (const change of [
      () => emitMessage({ to_user_ids: ['here'] }), () => emitMessage({ to_user_ids: ['*'] }),
      () => emitMessage({ retracted_at: 'recalled' }), () => emitMessage({ deleted_at: 'deleted' }),
      () => emit('user:here', 'row', { chat_id: 'room' }),
      () => emit('user:here', 'mention_jumps_changed', { chat_id: 'room' }),
      () => callbacks.get('chat:room/message')?.reconnect?.(),
    ]) { change(); await turns() }
    expect(names()).toEqual(['open_mention_jumps', ...Array(7).fill('read_mention_jumps')])
  } finally { source.close() }
})

it('deduplicates seen rows, skips an exact queued write after losing the foreground, and never submits historical rows', async () => {
  const settled = suspended<MentionJumpSnapshot>()
  const acknowledge = vi.fn().mockReturnValue(settled.promise)
  const published = vi.fn()
  const source = openMentionJumpSource({
    accountId: 'a', chatId: 'r', current: () => true, publish: published, failed: vi.fn(),
  }, { open: async () => snapshotOf(2, one, 99), read: async () => empty, acknowledge, subscribe: () => () => {} })
  let foreground = true
  try {
    await turns()
    const first = source.acknowledge(one, () => foreground)
    expect(source.acknowledge(one, () => foreground)).toBe(first)
    const next = source.acknowledge(two, () => foreground)
    await turns()
    expect(acknowledge.mock.calls).toEqual([['r', one]])
    foreground = false
    settled.resolve(snapshotOf(1, two, one.seq))
    await Promise.all([first, next])
    await source.acknowledge(one)
    expect(acknowledge.mock.calls).toEqual([['r', one]])
  } finally { source.close() }
})
