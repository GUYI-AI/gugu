import { useMemo } from 'react'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { visibleDeliveryMessages } from '@gugu/core/shared/ui/systemNotice'
import { projectTurnFailureMessages } from '../../lib/projectTurnFailureMessages'
import type { ChatListRowItem } from './MessageList'

/** A conversation's list rows: its visible messages, with turn failures projected into them. */
export function useChatRows(messages: readonly MessageItem[]): { rows: ChatListRowItem[]; listedMessages: MessageItem[] } {
  return useMemo(() => {
    const listedMessages = projectTurnFailureMessages(visibleDeliveryMessages(messages))
    return { rows: listedMessages.map((message) => ({ type: 'message' as const, message })), listedMessages }
  }, [messages])
}
