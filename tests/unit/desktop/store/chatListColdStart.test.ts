// @vitest-environment jsdom
// @@@one-list-writer — a read I make offline is a patch the list writer stores at once: quit, start again, and the first
// frame (the stored list, before any read) already shows those conversations read.
import { describe, expect, it, vi } from 'vitest'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import { chatHasUnread } from '@gugu/core/shared/ui/chatModels'
import { createMemoryLocalSyncDb } from '../../../../apps/desktop/src/lib/localSyncDb'
import { openImRepository, replaceChatRowsAndIdentities, type AccountImRepository } from '../../../../apps/desktop/src/lib/imRepository'
import { paintLocalChats } from '../../../../apps/desktop/src/lib/messages/chatSnapshotPublication'
import { createChatList } from '../../../../apps/desktop/src/store/chatListState'
import { advanceReadWatermark, type PatchChat } from '../../../../apps/desktop/src/store/chatRealtimeMutations'
import { chat } from '../../../support/testHarness'

// Offline: the read write never reaches the server (the read outbox keeps it); the list is all this test is about.
vi.mock('../../../../apps/desktop/src/lib/readWriter', () => ({ writeRead: vi.fn(() => new Promise(() => {})), cloudReadTarget: vi.fn(() => ({})) }))

const unread = (id: string): ChatItem => chat({ id, kind: 'group', name: id, peer_user_id: null, last_read_seq: 2, next_message_seq: 10,
  first_unread: { message_id: `${id}-3`, seq: 3 }, calls: 1, first_call: { message_id: `${id}-3`, seq: 3 } })

function firstFrame(repository: AccountImRepository): ChatItem[] {
  const list = createChatList({ current: repository })
  paintLocalChats(repository, { chatsRef: list.ref, projection: { seedFromCache() {} }, paint: list.writer.paint, setChatsLoad: () => {} })
  return list.ref.current
}

describe('cold start after reading offline', () => {
  it('the first frame shows the three conversations I read offline as read', async () => {
    const adapter = createMemoryLocalSyncDb()
    const before = await openImRepository('reader', { adapter, storage: window.localStorage })
    await replaceChatRowsAndIdentities(before, ['g-1', 'g-2', 'g-3', 'g-4'].map(unread), [])

    const list = createChatList({ current: before })
    const patchChat: PatchChat = (chatId, partial) => list.writer.patch({ kind: 'row', chatId, partial })
    list.writer.paint(firstFrame(before))
    for (const id of ['g-1', 'g-2', 'g-3']) advanceReadWatermark(list.ref.current, id, 9, patchChat)
    expect(list.ref.current.filter(chatHasUnread).map(row => row.id)).toEqual(['g-4'])
    await vi.waitFor(() => expect(firstFrame(before).filter(chatHasUnread).map(row => row.id)).toEqual(['g-4']))
    before.close()

    // Quit and start again: the first frame is read from the store, with no read of the server.
    const after = await openImRepository('reader', { adapter, storage: window.localStorage })
    const frame = firstFrame(after)
    expect(frame.map(row => row.id).sort()).toEqual(['g-1', 'g-2', 'g-3', 'g-4'])
    expect(frame.filter(chatHasUnread).map(row => row.id)).toEqual(['g-4'])
    expect(frame.filter(row => row.id !== 'g-4').map(row => [row.last_read_seq, row.calls])).toEqual([[9, 0], [9, 0], [9, 0]])
    after.close()
  })
})
