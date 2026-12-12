// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { readUserChannelEvent } from '@/lib/listChannels'
import { attachMentions, mentionPage, mentionsFor } from '@/lib/messages/mentionWindow'
import type { ChannelMessage } from '@/lib/channelMessageRow'
import { message } from '../../../support/testHarness'

vi.mock('@/lib/supabase', () => ({ chatDb: {}, dataClient: {}, identityDb: {} }))
const seat = '9007199254740997'
const item = (seq: number) => ({ id: 'm' + seq, seq })
const version = { seat, rev: 3, floor: 2 }
const page = { ...version, items: [5, 20, 45].map(item), more: false }
const seqs = () => mentionsFor('me', 'group')?.snapshot()?.items.map(i => i.seq)
const reopen = vi.fn()
const setup = () => attachMentions('me', 'group', reopen)
afterEach(() => { mentionsFor('me', 'group')?.close(); reopen.mockClear() })

it('honours the floor and durable sparse reads across reopen, never across seats', () => {
  const line = setup()
  const pending = { seat, items: [item(20)], more: false }
  line.open({ ...page, floor: 5 }, 50, pending)
  expect(seqs()).toEqual([45])
  const next = { ...page, seat: '9007199254740998', rev: 0 }
  line.check(next)
  expect(seqs()).toBeUndefined()
  expect(reopen).toHaveBeenCalledOnce()
  line.open(next, 50, pending)
  line.seen(pending)
  line.read({ ...version, rev: 4, acked: [item(5)] })
  expect(seqs()).toEqual([5, 20, 45])
})

it('accepts an exact remote ack once, not an old or a different account echo; revision gaps reopen only this line', () => {
  const line = setup()
  line.open(page, 50)
  const self = { kind: 'read', chat_id: 'group', only_mentions: true, mentions: { ...version, rev: 4, acked: [item(20)] } }
  readUserChannelEvent('self', self, 'another')
  expect(seqs()).toEqual([5, 20, 45])
  expect(readUserChannelEvent('self', self, 'me')).toEqual([])
  line.read({ ...version, acked: [item(45)] })
  line.check(self.mentions)
  expect(seqs()).toEqual([5, 45])
  expect(reopen).not.toHaveBeenCalled()
  line.read({ ...version, rev: 6, acked: [item(5)] })
  line.check({ ...version, rev: 7 })
  expect(reopen).toHaveBeenCalledOnce()
})

it('replaces a saturated page in-band instead of reading an echo', () => {
  const line = setup()
  const items = Array.from({ length: 100 }, (_, i) => item(i + 3))
  expect(mentionPage.safeParse({ ...page, items: [...items, item(103)] }).success).toBe(false)
  line.open({ ...page, items, more: true }, 103)
  line.seen({ seat, items: [item(3)], more: true })
  line.read({ ...version, rev: 4, floor: 3, acked: [item(3)], items: [...items.slice(1), item(103)], more: false })
  expect(seqs()).toEqual(items.map(i => i.seq + 1))
  expect(reopen).not.toHaveBeenCalled()
})

it('accepts @everyone and @me, not self, whispers, replies, or a second file from the same send', () => {
  const line = setup()
  line.open({ ...page, items: [] }, 50)
  const row = (seq: number, extra: Partial<NonNullable<ChannelMessage['message']>> = {}): ChannelMessage =>
    ({ ...item(seq), chat_id: 'group', ev: seq, message: message({ ...item(seq), chat_id: 'group', to_user_ids: ['me'], ...extra }) })
  const album = { content_type: 'attachment' as const, send_group_size: 2, send_group_id: 'a' }
  line.land([row(51), row(52, { is_mine: true }), row(53, { is_whisper: true }), row(54, { thread_root_id: 'r' }),
    row(55, { to_user_ids: ['*'] }), row(56, album), row(57, album)])
  expect(seqs()).toEqual([51, 55, 56])
  line.read({ ...version, rev: 4, acked: [item(58)] })
  line.land([row(58), { ...row(51), message: null }])
  expect(seqs()).toEqual([55, 56])
  expect(reopen).not.toHaveBeenCalled()
})

it('merges normal and exact reads in one synchronous turn; a pure batch never advances the watermark', async () => {
  const { createOutbox } = await import('@/lib/outbox/core')
  const { fakeAccount, memoryStorage } = await import('../store/chatOutboxHarness')
  const { writeRead, chatSeq } = await import('@/lib/readWriter')
  const { chatDb } = await import('@/lib/supabase')
  const rpc = vi.fn(async () => ({ data: [{ stream_id: 'main:group' }], error: null }))
  Object.assign(chatDb, { rpc })
  const box = createOutbox({ storage: memoryStorage(), account: fakeAccount('me'), online: () => () => {} })
  vi.stubGlobal('__GUGU_OUTBOX__', box)
  const exact = (n: number, viewer = 'me') => writeRead({ kind: 'main', viewer, chatId: 'group', seq: null,
    mentions: { seat, more: false, items: [item(n)] } })
  try {
    await box.loaded()
    await Promise.all([writeRead({ kind: 'main', chatId: 'group', seq: chatSeq(50) }), exact(5), exact(20), exact(5)])
    await box.settled('read:main:group')
    expect(rpc).toHaveBeenCalledExactlyOnceWith('mark_stream_read', { p_chat_id: 'group', p_stream_id: 'main:group',
      p_seq: 50, p_thread_root_id: null, p_mentions: { seat, more: false, items: [item(5), item(20)] } })
    await exact(45)
    await box.settled('read:main:group')
    expect(rpc).toHaveBeenLastCalledWith('mark_stream_read', expect.objectContaining({ p_seq: null }))
    await expect(exact(46, 'not-me')).rejects.toThrow('Mention reader changed')
    expect(rpc).toHaveBeenCalledTimes(2)
  } finally { box.dispose(); vi.unstubAllGlobals() }
})
