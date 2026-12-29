// @vitest-environment node
import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'

vi.mock('../../../../apps/desktop/src/lib/supabase', () => ({ chatDb: {}, dataClient: {}, identityDb: {} }))
const { openedBatch, readEventsSince } = await import('../../../../apps/desktop/src/lib/conversationReads')

// The backend's answers at aa5b596 (fake ids): b opens the group after a whisper to them (seq 3) and a deletion (seq 2).
const samples = JSON.parse(readFileSync(new URL('../../../fixtures/delivery/conversation-reads.json', import.meta.url), 'utf8'))
const CHAT = '99999999-0000-4000-8000-0000000000a1'
const A = 'aaaaaaaa-0000-4000-8000-000000000001'
const B = 'bbbbbbbb-0000-4000-8000-000000000002'

describe('open_chat\'s answer as the store writes it', () => {
  it('lands every row it gave, confirms the ranges it was sent, and covers the tail it read through the latest seq', () => {
    const sent = [{ chatId: CHAT, threadRootId: null, fromSeq: 1, toSeq: 2, ev: 2 }]
    const { batch, opened, people } = openedBatch(CHAT, B, samples.open_chat, sent)
    // Everyone the rows draw, as identity cells (absent fields are null).
    expect(people.map(person => [person.id, person.display_name, person.avatar])).toEqual([[A, 'A', null], [B, 'B', null]])
    expect(opened).toEqual({ ev: 5, latestSeq: 3, viewV: 0, room: { roster: 3, settings: 1, tasks: 1, announcements: 0 }, reads: { [A]: 0, [B]: 2 }, joins: { [A]: 0, [B]: 0 } })
    // changed: seq 2 was deleted after ev 2; latest: the whisper to b (seq 3).
    expect(batch.writes).toEqual([
      { type: 'chatAccess', access: { chatId: CHAT, viewV: 0 } },
      { type: 'delete', chatId: CHAT, id: expect.any(String) },
      { type: 'put', message: expect.objectContaining({ seq: 3, is_whisper: true, content: 'just between us' }) },
    ])
    expect(batch.verified).toEqual([{ ...sent[0], ev: 5 }])
    // Fewer than a page of newest messages: the tail reaches back to the start.
    expect(batch.ranges).toEqual([{ chatId: CHAT, threadRootId: null, fromSeq: 1, toSeq: 3, ev: 5 }])
  })

  it('keeps gaps before the stored main page open, including an entirely hidden extension', () => {
    const sent = [{ chatId: CHAT, threadRootId: null, fromSeq: 90, toSeq: 119, ev: 119 }]
    const row = { ...samples.open_chat.latest[0], seq: 120, ev: 120 }
    const answer = { ...samples.open_chat, changed: [], latest: [row], latest_after: 119, latest_seq: 121, ev: 122 }
    for (const latest of [[row], []]) {
      const { batch } = openedBatch(CHAT, B, { ...answer, latest }, sent)
      expect(batch.ranges).toEqual([{ chatId: CHAT, threadRootId: null, fromSeq: 120, toSeq: 121, ev: 122 }])
      expect(batch.verified).toEqual([{ ...sent[0], ev: 122 }])
    }
    for (const latest_after of [-1, 100, 120, 121]) {
      expect(() => openedBatch(CHAT, B, { ...answer, latest_after }, sent)).toThrow()
    }
    expect(() => openedBatch(CHAT, B, answer, [{ ...sent[0], threadRootId: 'thread' }])).toThrow('tail boundary')
    expect(() => openedBatch(CHAT, B, answer, [])).toThrow('tail boundary')
  })

  it('a full page after a burst covers only the rows reached by the page', () => {
    const sent = [{ chatId: CHAT, fromSeq: 5, toSeq: 34, ev: 34 }]
    const latest = Array.from({ length: 30 }, (_, i) => ({ ...samples.open_chat.latest[0], id: 'id-' + i, seq: 71 + i, ev: 71 + i }))
    const { batch } = openedBatch(CHAT, B, { ...samples.open_chat, latest, latest_after: 34, latest_seq: 100, ev: 100 }, sent)
    expect(batch.ranges).toEqual([{ chatId: CHAT, threadRootId: null, fromSeq: 71, toSeq: 100, ev: 100 }])
  })

  it('a tail already current gives no newest page and no new range', () => {
    const { batch } = openedBatch(CHAT, B, { ...samples.open_chat, latest: null }, [])
    expect(batch.ranges).toEqual([])
  })

  it('an answer outside the contract fails loudly', () => {
    expect(() => openedBatch(CHAT, B, { ...samples.open_chat, room: { roster: { v: 1 } } }, [])).toThrow('room settings')
    expect(() => openedBatch('another-chat', B, samples.open_chat, [])).toThrow('another conversation')
    expect(() => openedBatch(CHAT, B, { ...samples.open_chat, people: undefined }, [])).toThrow('people is not a list')
    // Every read has its join point (the backend fills a seat taken before they were kept with 0): one without it fails the
    // whole answer, said with the conversation and the member.
    const unjoined = { ...samples.open_chat, reads: [{ user_id: A, last_read_seq: 0 }, { user_id: B, last_read_seq: 2, joined_seq: 0 }] }
    expect(() => openedBatch(CHAT, B, unjoined, [])).toThrow(`open_chat answer of ${CHAT} read of ${A} requires a numeric joined_seq`)
  })
})

describe('events_since\'s answer', () => {
  it('is the channel\'s own events, in number order; past its limit it says so', () => {
    const [full, cut] = samples.events_since
    expect(readEventsSince(CHAT, B, full)).toEqual({ truncated: false, events: [
      { kind: 'hidden', ev: 3, seq: 1 },
      expect.objectContaining({ kind: 'message', ev: 4, message: expect.objectContaining({ seq: 3 }) }),
      expect.objectContaining({ kind: 'message', ev: 5, message: expect.objectContaining({ seq: 2, message: null }) }),
    ] })
    expect(readEventsSince(CHAT, B, cut).truncated).toBe(true)
  })
})
