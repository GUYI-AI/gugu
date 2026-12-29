import { useMemo } from 'react'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import { useSelect } from '../selectStore'
import { clearViewState, readPanelEntries, readViewState, writeViewState } from '../viewStateTable'
import { viewStateCache } from '../../session/renderer/lib/stores/view-state-cache'

/** A reminder belongs to the reader on this device. The IM read cursor and delivery receipts only move forward. */
const panel = 'unread-reminder'
const reminder = (conversation: string, account?: string) => ({ conversation, panel, account })
type Reminder = { unread: true }

export function markChatUnread(chatId: string, account?: string): void {
  writeViewState<Reminder>(reminder(chatId, account), { unread: true })
}

export function clearUnreadReminder(chatId: string, account?: string): void {
  const entry = reminder(chatId, account)
  if (readViewState<Reminder>(entry).unread) clearViewState(entry)
}

export function useUnreadReminders(account: string | null, chats: ChatItem[]) {
  const ids = useSelect(viewStateCache.changes, () => account
    ? readPanelEntries<Reminder>(panel, account).filter(([, entry]) => entry.unread).map(([id]) => id)
    : [])
  return useMemo(() => {
    if (!ids.length) return chats
    const marked = new Set(ids)
    return chats.map(chat => marked.has(chat.id) ? { ...chat, marked_unread: true } : chat)
  }, [chats, ids])
}
