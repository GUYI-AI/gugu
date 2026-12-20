import { useSupportDm } from '@/features/support/supportContext'
import type { ComponentProps } from 'react'
import { useAuth } from '@/store/auth'
import { useActiveChatIdentity, useChatStore } from '@/store/chatContext'
import { HumanDmFriendshipNotice } from './HumanDmFriendshipNotice'
import { MessageList } from './MessageList'
import { RetiredAssistantNotice } from './RetiredAssistantNotice'
export type { MessageListRowProps } from './MessageList'

/** Conversation-only footer composition; the generic list also serves tasks and split panes. */
export function ChatMessageList({ header, ...props }: Omit<ComponentProps<typeof MessageList>, 'footer'>) {
  const { user } = useAuth()
  const chat = useActiveChatIdentity()
  const { activeChatId, identitiesById, messageWindow } = useChatStore('activeChatId', 'identitiesById', 'messageWindow')
  const support = useSupportDm(chat)
  const peer = identitiesById[chat?.peer_user_id ?? '']
  // The conversation's opening (a topic's original message) heads its history: shown once nothing older is left to load.
  return <MessageList {...props} header={messageWindow?.hasOlder ? null : header} footer={!support && <>
    {!messageWindow?.hasNewer && activeChatId && <HumanDmFriendshipNotice chatId={activeChatId} kind={chat?.kind} currentUserId={user?.id ?? null} peer={peer} />}
    {!messageWindow?.hasNewer && chat?.kind === 'dm' && peer?.type === 'agent' && user?.id && <RetiredAssistantNotice currentUserId={user.id} peerId={peer.id} />}
  </>} />
}
