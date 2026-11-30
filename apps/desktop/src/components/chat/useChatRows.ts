import { useMemo } from 'react'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { visibleDeliveryMessages } from '@gugu/core/shared/ui/systemNotice'
import { projectTurnFailureMessages } from '../../lib/projectTurnFailureMessages'
import type { ChatListRowItem } from './MessageList'

/** The rows a chat's message list draws: its visible messages, a failed turn's notice projected in place. */
export function useChatRows(messages: readonly MessageItem[]): { rows: ChatListRowItem[]; listedMessages: MessageItem[] } {
  return useMemo(() => {
    const listedMessages = projectTurnFailureMessages(visibleDeliveryMessages(messages))
    return { rows: listedMessages.map((message) => ({ type: 'message', message })), listedMessages }
  }, [messages])
}
