import { useCallback, useEffect, useRef, type RefObject } from 'react'
import { useChatStoreSelect } from '../../store/chatContext'
import { useNearViewport } from './useNearViewport'

/**
 * The early read of an unread room's row, shared by the conversation list and the topic column. The local cursors are
 * read once the row is on screen, so the click can send open_chat before the old rows are laid out; a read that only
 * starts at the click resolves after that layout. Never a network read before the click.
 * Returns what the row's onClickCapture calls: capture runs before onClick, which opens the pane.
 */
export function useUnreadOpenRead(row: RefObject<Element | null>, chatId: string, unreadMessageId: string | null | undefined): (event: { defaultPrevented: boolean }) => void {
  const startRead = useRef<(() => void) | undefined>(undefined)
  const prepare = useChatStoreSelect(store => store.conversations.prepareUnread)
  // Phone lists mount every row: only the visible unread ones read their cursors.
  const visible = useNearViewport(row, !!prepare && !!unreadMessageId, '0px', true)
  useEffect(() => {
    if (visible && unreadMessageId) startRead.current = prepare?.(chatId)
    return () => { startRead.current = undefined }
  }, [chatId, unreadMessageId, visible, prepare])
  return useCallback(event => {
    if (unreadMessageId && !event.defaultPrevented) startRead.current?.()
    startRead.current = undefined
  }, [unreadMessageId])
}
