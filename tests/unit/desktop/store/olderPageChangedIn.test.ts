// @vitest-environment node
// @@@range-ev — paging up into rows held locally: they are shown as stored when their range is as of the conversation's
// newest verified event number; behind it, changed_in for exactly that span, then the page read again.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { MessageItem } from '@gugu/core/shared/types/chat'

const store = vi.hoisted(() => ({ page: vi.fn(), coverage: vi.fn() }))
const reads = vi.hoisted(() => ({ refreshStoredRange: vi.fn(async () => {}) }))
const chat = vi.hoisted(() => ({ getMessages: vi.fn(async () => [] as MessageItem[]) }))
vi.mock('../../../../apps/desktop/src/lib/messageIngest', () => ({ readMessagePage: store.page, readMessageCoverage: store.coverage }))
vi.mock('../../../../apps/desktop/src/lib/conversationReads', () => ({ openConversation: vi.fn(), refreshStoredRange: reads.refreshStoredRange }))
vi.mock('../../../../apps/desktop/src/lib/chat', () => ({ chatService: chat }))

const { fetchChatHistoryPage } = await import('../../../../apps/desktop/src/store/chatWindowPublication')
const row = (seq: number, content = `m${seq}`) => ({ id: `m${seq}`, chat_id: 'c-1', seq, content }) as unknown as MessageItem

describe('older page over stored rows', () => {
  beforeEach(() => { store.page.mockReset(); store.coverage.mockReset(); reads.refreshStoredRange.mockClear(); chat.getMessages.mockClear() })

  it('rows as of the newest verified number are shown as stored, with no read', async () => {
    store.page.mockResolvedValue({ rows: [row(11), row(12)], covered: true, ev: 40 })
    store.coverage.mockResolvedValue({ viewV: 1, ranges: [{ chatId: 'c-1', threadRootId: null, fromSeq: 1, toSeq: 30, ev: 40 }] })
    await expect(fetchChatHistoryPage('me')('c-1', 'older', 13, 2)).resolves.toEqual([row(11), row(12)])
    expect(reads.refreshStoredRange).not.toHaveBeenCalled()
    expect(chat.getMessages).not.toHaveBeenCalled()
  })

  it('rows behind it: changed_in for exactly the page span since their number, then the page again', async () => {
    store.page.mockResolvedValueOnce({ rows: [row(11), row(12)], covered: true, ev: 25 })
      .mockResolvedValueOnce({ rows: [row(11, 'edited')], covered: true, ev: 40 })
    store.coverage.mockResolvedValue({ viewV: 1, ranges: [
      { chatId: 'c-1', threadRootId: null, fromSeq: 1, toSeq: 12, ev: 25 },
      { chatId: 'c-1', threadRootId: null, fromSeq: 13, toSeq: 30, ev: 40 },
      { chatId: 'c-1', threadRootId: 'root', fromSeq: 1, toSeq: 5, ev: 99 },
    ] })
    await expect(fetchChatHistoryPage('me')('c-1', 'older', 13, 2)).resolves.toEqual([row(11, 'edited')])
    expect(reads.refreshStoredRange).toHaveBeenCalledWith('me', { chatId: 'c-1', threadRootId: null, fromSeq: 11, toSeq: 12, ev: 25 }, 40)
    expect(chat.getMessages).not.toHaveBeenCalled()
  })

  it('rows not held locally come from the network as before', async () => {
    store.page.mockResolvedValue({ rows: [], covered: false, ev: null })
    await fetchChatHistoryPage('me')('c-1', 'older', 13, 2)
    expect(chat.getMessages).toHaveBeenCalledWith('c-1', 'me', 'loadOlder', 2, 13)
    expect(reads.refreshStoredRange).not.toHaveBeenCalled()
  })
})
