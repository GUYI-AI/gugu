// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { chat, message, unread } from '../../../support/testHarness'

vi.mock('../../../../apps/desktop/src/lib/supabase', () => ({ chatDb: {}, dataClient: {}, identityDb: {} }))
const reads = vi.hoisted(() => [] as unknown[])
vi.mock('../../../../apps/desktop/src/lib/readWriter', async (original) => ({
  ...await original<typeof import('../../../../apps/desktop/src/lib/readWriter')>(),
  writeRead: vi.fn(async (target: unknown) => { reads.push(target) }),
}))

const { markChatsRead, markLatestThreadRead } = await import('../../../../apps/desktop/src/lib/chatUnreadLocator')

it('marks the highest thread sequence and skips a thread with only pending messages', () => {
  reads.length = 0
  markLatestThreadRead('room', 'root', [message({ seq: -1 })])
  expect(reads).toEqual([])
  markLatestThreadRead('room', 'root', [message({ seq: 2 }), message({ seq: 9 }), message({ seq: 5 })])
  expect(reads).toEqual([{ kind: 'thread', chatId: 'room', rootId: 'root', seq: 9 }])
})

describe('mark all read', () => {
  beforeEach(() => { reads.length = 0 })

  // The store may be behind the server: then fewer messages are marked and the rest stays unread, never more.
  it('marks each unread main line up to the newest message the store knows, without asking the server', async () => {
    const result = await markChatsRead({
      chats: [
        chat({ id: 'room', kind: 'group', next_message_seq: 12, ...unread(4, 1, 8) }),
        chat({ id: 'calls-only', kind: 'dm', next_message_seq: 5, ...unread(0, 1) }),
        chat({ id: 'read', kind: 'dm', next_message_seq: 30 }),
      ],
      markRead: async (chatId, seq) => { reads.push({ kind: 'main', chatId, seq }) },
    })
    expect(result).toEqual({ failedChats: 0 })
    expect(reads).toEqual([{ kind: 'main', chatId: 'room', seq: 11 }, { kind: 'main', chatId: 'calls-only', seq: 4 }])
  })

  it('one that could not be marked is counted, and the others are marked all the same', async () => {
    const refused = new Error('refused')
    const markRead = vi.fn(async (chatId: string) => { if (chatId === 'room') throw refused })
    const chats = ['room', 'direct'].map(id => chat({ id, next_message_seq: 3, ...unread(1) }))
    expect(await markChatsRead({ chats, markRead })).toEqual({ failedChats: 1, error: refused })
    expect(markRead.mock.calls).toEqual([['room', 2], ['direct', 2]])
  })
})
