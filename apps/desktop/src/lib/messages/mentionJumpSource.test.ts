// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { openMentionJumpSource, parseMentionJumpSnapshot, useConversationMentionAttention, type MentionAttention, type MentionJumpPort, type MentionJumpSnapshot } from './mentionJumpSource'

const wire = vi.hoisted(() => ({ subscribe: vi.fn(), unsubscribe: vi.fn(), rpc: vi.fn() }))
vi.mock('../realtimeChannel', () => ({ subscribePrivateTopic: wire.subscribe, unsubscribePrivateTopic: wire.unsubscribe }))
vi.mock('../supabase', () => ({ chatDb: { rpc: wire.rpc } }))
const one = { message_id: 'm1', seq: 101 }, two = { message_id: 'm2', seq: 112 }
const empty = { count: 0, oldest: null }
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
  const snapshot = () => ({ oldest: queue[0] ?? null, count: queue.length })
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
    if (name === 'read_mention_jumps') return { data: snapshot(), error: null }
    expect(name).toBe('acknowledge_mention_jump')
    expect(args.p_chat_id).toBe('room')
    expect(args.p_message_id).toBe(queue[0]?.message_id)
    expect(args.p_seq).toBe(queue[0]?.seq)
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
    check('phone', { count: 2, oldest: one })
    await act(async () => { await views.get('desktop')!.acknowledge(one); await turns() })
    for (const id of ['desktop', 'phone']) check(id, { count: 1, oldest: two })
    for (const id of ['other', 'another-room']) check(id, { count: 2, oldest: one })
    const phoneHandler = [...callbacks].filter(item => item.topic === 'user:same-user' && item.event === 'mention_jumps_changed')[1]!
    await b() // real unmount, not a mock cleanup signal
    const phoneReadAfterUnmount = views.get('phone')
    await act(async () => {
      await views.get('desktop')!.acknowledge(two)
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
  const previous = { count: 2, oldest: one }, next = { count: 1, oldest: two }
  const publish = vi.fn()
  let notify = () => {}
  const port: MentionJumpPort = {
    read: vi.fn()
      .mockResolvedValueOnce(previous).mockReturnValueOnce(old.promise).mockResolvedValue(next),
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
  expect(parseMentionJumpSnapshot({ count: 100, oldest: one })).toEqual({ count: 100, oldest: one })
  const album = { count: 1, oldest: { ...two, anchor: one } }
  expect(parseMentionJumpSnapshot(album)).toEqual(album)
  for (const bad of [
    undefined, [], { count: 0, oldest: one }, { count: 1, oldest: null }, { count: 101, oldest: one },
    { count: 1, oldest: { message_id: '', seq: 4 } }, { count: 1, oldest: { message_id: 'm1', seq: '4' } },
    { count: 1, oldest: { ...two, anchor: { ...one, seq: 0 } } },
  ]) expect(() => parseMentionJumpSnapshot(bad)).toThrow('Invalid mention jump snapshot')
})
