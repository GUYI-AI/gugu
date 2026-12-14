// @vitest-environment node
// @@@one-page-read — every history page (older, newer, around a saved anchor) is read the same way: stored rows when a
// range covers it and the open conversation holds them to its number; a range behind it reads changed_in for exactly the
// span first; uncovered, or the conversation not open: the network.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { MessageItem } from '@gugu/core/shared/types/chat'

const store = vi.hoisted(() => ({ page: vi.fn(), held: vi.fn() }))
const reads = vi.hoisted(() => ({ refreshStoredRange: vi.fn(async () => {}) }))
const chat = vi.hoisted(() => ({ getMessages: vi.fn(async () => [] as MessageItem[]), getMessageById: vi.fn() }))
vi.mock('../../../../apps/desktop/src/lib/messageIngest', () => ({ readMessagePage: store.page }))
vi.mock('../../../../apps/desktop/src/lib/conversationChannel', () => ({ heldConversationEv: store.held, conversationOpened: async () => undefined }))
vi.mock('../../../../apps/desktop/src/lib/conversationReads', () => ({ openConversation: vi.fn(), refreshStoredRange: reads.refreshStoredRange }))
vi.mock('../../../../apps/desktop/src/lib/chat', () => ({ chatService: chat }))

const { fetchChatHistoryPage, restoreChatHistoryAnchor } = await import('../../../../apps/desktop/src/store/chatWindowPublication')
const row = (seq: number, content = `m${seq}`) => ({ id: `m${seq}`, chat_id: 'c-1', seq, content }) as unknown as MessageItem

describe('one history page read', () => {
  beforeEach(() => {
    store.page.mockReset(); store.held.mockReset().mockReturnValue(40); reads.refreshStoredRange.mockClear()
    chat.getMessages.mockClear(); chat.getMessageById.mockReset()
  })

  it.each([['older', { beforeSeq: 13 }], ['newer', { afterSeq: 10 }]] as const)('%s: rows as of the held number are shown as stored, with no read', async (way, cursor) => {
    store.page.mockResolvedValue({ rows: [row(11), row(12)], covered: true, ev: 40 })
    await expect(fetchChatHistoryPage('me')('c-1', way, way === 'older' ? 13 : 10, 2)).resolves.toEqual([row(11), row(12)])
    expect(store.page).toHaveBeenCalledWith('me', { chatId: 'c-1', limit: 2, ...cursor })
    expect(reads.refreshStoredRange).not.toHaveBeenCalled()
    expect(chat.getMessages).not.toHaveBeenCalled()
  })

  it('rows behind it: changed_in for exactly the page span since their number, then the page again', async () => {
    store.page.mockResolvedValueOnce({ rows: [row(11), row(12)], covered: true, ev: 25 })
      .mockResolvedValueOnce({ rows: [row(11, 'edited')], covered: true, ev: 25 })
    await expect(fetchChatHistoryPage('me')('c-1', 'older', 13, 2)).resolves.toEqual([row(11, 'edited')])
    expect(reads.refreshStoredRange).toHaveBeenCalledWith('me', { chatId: 'c-1', threadRootId: null, fromSeq: 11, toSeq: 12, ev: 25 }, 40)
    expect(chat.getMessages).not.toHaveBeenCalled()
  })

  it('uncovered rows, or a conversation whose channel holds no number, come from the network', async () => {
    store.page.mockResolvedValue({ rows: [], covered: false, ev: null })
    await fetchChatHistoryPage('me')('c-1', 'older', 13, 2)
    expect(chat.getMessages).toHaveBeenLastCalledWith('c-1', 'me', 'loadOlder', 2, 13)
    store.page.mockResolvedValue({ rows: [row(11)], covered: true, ev: 40 })
    store.held.mockReturnValue(null)
    await fetchChatHistoryPage('me')('c-1', 'newer', 10, 2)
    expect(chat.getMessages).toHaveBeenLastCalledWith('c-1', 'me', 'loadNewer', 2, undefined, 10)
  })

  it('a saved anchor held locally is restored from the store: the anchor, the page up to it and the page after it', async () => {
    store.page.mockImplementation(async (_me: string, page: { ids?: string[]; beforeSeq?: number }) => page.ids
      ? { rows: [row(2)], covered: false, ev: null }
      : { rows: page.beforeSeq ? [row(1), row(2)] : [row(3)], covered: true, ev: 40 })
    let fetched: { messages: MessageItem[]; hasNewer: boolean } | undefined
    const window = { restoreAnchor: async (fetch: (chatId: string, current: () => boolean) => Promise<typeof fetched>) => { fetched = await fetch('c-1', () => true); return true } }
    await restoreChatHistoryAnchor(window as never, 'me', 'm2')
    expect(fetched?.messages.map(message => message.seq)).toEqual([1, 2, 3])
    expect(chat.getMessageById).not.toHaveBeenCalled()
    expect(chat.getMessages).not.toHaveBeenCalled()
  })
})
