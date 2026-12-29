// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { chatAttention, chatHasUnread } from '@gugu/core/shared/ui/chatModels'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import { chatLineIsUnread, chatLineNews } from '@/lib/chatLineUnread'
import { markChatsRead, unreadLocatorOf } from '@/lib/chatUnreadLocator'
import { clearUnreadReminder, markChatUnread, useUnreadReminders } from '@/lib/messages/unreadReminder'
import { hasUnreadInRows } from '@renderer/lib/conversation-row-menu'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const row = { id: 'row', kind: 'dm', last_read_seq: 42, next_message_seq: 43, calls: 0, first_unread: null } as ChatItem
const mount = (account: string) => {
  const root = createRoot(document.createElement('div'))
  let listed!: ChatItem
  function List() {
    listed = useUnreadReminders(account, [row])[0]!
    return null
  }
  act(() => root.render(<List />))
  return { current: () => listed, close: () => act(() => root.unmount()) }
}
afterEach(() => clearUnreadReminder(row.id, 'reader'))

it('remembers a row only for its account across remounts, independently of messages and read receipts', async () => {
  const first = mount('reader')
  act(() => markChatUnread(row.id, 'reader'))
  expect(first.current().marked_unread).toBe(true)
  first.close()
  const list = mount('reader')
  const other = mount('other')
  try {
    const marked = list.current()
    expect(other.current()).toBe(row)
    expect(marked).toEqual({ ...row, marked_unread: true })
    expect(chatLineIsUnread(marked, 0)).toBe(true)
    expect(hasUnreadInRows([marked])).toBe(true)
    expect(chatLineNews(marked, 1)).toBe(false)
    expect(chatAttention(marked)).toEqual(chatAttention(row))
    expect(chatHasUnread(marked)).toBe(false)
    expect(unreadLocatorOf(marked)).toBeNull()
    const markRead = vi.fn()
    await markChatsRead({ chats: [marked], markRead })
    expect(markRead).not.toHaveBeenCalled()
    act(() => clearUnreadReminder(row.id, 'reader'))
    expect(list.current()).toBe(row)
    expect(chatLineIsUnread(list.current(), 0)).toBe(false)
  } finally {
    list.close()
    other.close()
  }
})
