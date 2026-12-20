import { useSupport } from '@/features/support/supportContext'
import { isSupportDm } from '@/features/support/customerSupport'
import { useEffect, useLayoutEffect } from 'react'
import { chatDisplayName } from '@gugu/core/shared/ui/chatModels'
import { useChatStore } from '@/store/chatContext'
import { useContactsStore } from '@/store/contactsContext'
import { useNativeAgentChats } from '@/hooks/useNativeAgentChats'
import { markChatListRestored, publishChatSummaries, publishContactSummaries, registerChatPin, registerChatNotificationLevel } from '@/lib/chatSummariesBridge'

/** One account writer in both shells, even when no desktop chat slot exists. */
export function ChatSummariesHost() {
  const { chats: imChats, chatsRead, loadingChats, chatsLoadFailed, identitiesById, pinChat, setChatNotificationLevel } = useChatStore('chats', 'chatsRead', 'loadingChats', 'chatsLoadFailed', 'identitiesById', 'pinChat', 'setChatNotificationLevel')
  const chats = useNativeAgentChats(imChats)
  const support = useSupport()
  const { contacts } = useContactsStore()
  useLayoutEffect(() => {
    if (chatsRead) publishChatSummaries(chats, chat => support && isSupportDm(chat, support.customer) ? support.name : chatDisplayName(chat, identitiesById[chat.peer_user_id ?? '']?.display_name))
    if (chatsRead || loadingChats || chatsLoadFailed) markChatListRestored()
  }, [chats, chatsRead, loadingChats, chatsLoadFailed, identitiesById, support])
  useLayoutEffect(() => () => { publishChatSummaries([]); publishContactSummaries([]) }, [])
  useEffect(() => { registerChatPin(pinChat); return () => registerChatPin(null) }, [pinChat])
  useEffect(() => { registerChatNotificationLevel(setChatNotificationLevel); return () => registerChatNotificationLevel(null) }, [setChatNotificationLevel])
  useEffect(() => { publishContactSummaries(contacts.map(contact => ({ id: contact.id, name: contact.alias || contact.display_name || contact.id }))) }, [contacts])
  return null
}
