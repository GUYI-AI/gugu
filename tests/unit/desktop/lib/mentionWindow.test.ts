// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { openedBatch } from '@/lib/conversationReads'
import { readUserChannelEvent } from '@/lib/listChannels'
import { readOutboxKind } from '@/lib/outbox/kinds/read'
import { chatSeq } from '@/lib/readWriter'
import { createOutbox } from '@/lib/outbox/core'
import { fakeAccount, memoryStorage } from '../store/chatOutboxHarness'
import samples from '../../../fixtures/delivery/conversation-reads.json'

const rpc = vi.hoisted(() => vi.fn())
vi.mock('@/lib/supabase', () => ({ chatDb: { rpc }, dataClient: {}, identityDb: {} }))
const seat = '9007199254740997'
const item = (seq: number) => ({ id: 'm' + seq, seq })
const page = { seat, rev: 3, floor: 2, items: [5, 20, 45].map(item), more: false }
const self = { kind: 'read', chat_id: 'group', value: 48, version: 19, only_mentions: true,
  mentions: { seat, rev: 4, floor: 2, acked: [item(20)] } }
afterEach(() => rpc.mockReset())

describe('mention envelopes, simulated server', () => {
  it('retains the private open_chat page, without converting a seat to a number', () => {
    const { opened } = openedBatch('99999999-0000-4000-8000-0000000000a1', 'me',
      { ...samples.open_chat, latest: null, changed: [], mentions: page }, [])
    expect(opened).toMatchObject({ mentions: page })
  })
  it('a pure self/read does not touch the ordinary watermark or trigger its reload', () => {
    expect(readUserChannelEvent('self', self, 'me')).toEqual([])
    expect(readUserChannelEvent('self', { ...self, only_mentions: false }, 'me')).toEqual([
      { kind: 'read', chat_id: 'group', last_read_seq: 48, version: 19 },
    ])
  })
  it('unions exact keys across offline merges, keeps the ordinary max and sends at most 100 per batch', async () => {
    const account = fakeAccount('me')
    const box = createOutbox({ storage: memoryStorage(), account, online: () => () => {} })
    try {
      const id = 'read:main:group'
      const enqueue = (seq: number | null, start: number) => box.enqueue('read', { kind: 'main', chatId: 'group',
        seq: seq == null ? null : chatSeq(seq), mentions: { seat, items: Array.from({ length: 60 }, (_, i) => item(start+i)), more: start === 1 } }, { id })
      rpc.mockResolvedValue({ data: [{ stream_id: 'main:group' }], error: null })
      box.register(readOutboxKind)
      await Promise.all([enqueue(49, 1), enqueue(null, 60), enqueue(7, 60)])
      await box.settled(id)
      const batches = rpc.mock.calls.map(([, body]) => body)
      expect(batches[0].p_seq).toBe(49)
      expect(batches.every(b => b.p_mentions?.seat === seat && b.p_mentions.items.length <= 100)).toBe(true)
      expect(new Set(batches.flatMap(b => b.p_mentions.items.map((i: { seq: number }) => i.seq))).size).toBe(119)
    } finally { box.dispose() }
  })
})
