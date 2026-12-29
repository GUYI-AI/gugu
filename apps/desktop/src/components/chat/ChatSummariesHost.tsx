import { useEffect, useLayoutEffect } from 'react'
import { chatDisplayName } from '@gugu/core/shared/ui/chatModels'
import { useChatStore } from '@/store/chatContext'
import { useContactsStore } from '@/store/contactsContext'
import { useNativeAgentChats } from '@/hooks/useNativeAgentChats'
import { useContactAliases } from '@/hooks/useContactAliases'
import { markChatListRestored, publishChatSummaries, publishContactAliases, publishContactSummaries, registerChatPin, registerChatNotificationLevel } from '@/lib/chatSummariesBridge'

/** One account writer in both shells, even when no desktop chat slot exists. */
export function ChatSummariesHost() {
  const { chats: imChats, chatsRead, loadingChats, chatsLoadFailed, identitiesById, pinChat, setChatNotificationLevel } = useChatStore('chats', 'chatsRead', 'loadingChats', 'chatsLoadFailed', 'identitiesById', 'pinChat', 'setChatNotificationLevel')
  const chats = useNativeAgentChats(imChats)
  const { contacts } = useContactsStore()
  const aliases = useContactAliases()
  useLayoutEffect(() => {
    if (chatsRead) publishChatSummaries(chats, chat => chatDisplayName(chat, identitiesById[chat.peer_user_id ?? '']?.display_name))
    if (chatsRead || loadingChats || chatsLoadFailed) markChatListRestored()
  }, [chats, chatsRead, loadingChats, chatsLoadFailed, identitiesById])
  useLayoutEffect(() => () => { publishChatSummaries([]); publishContactSummaries([]); publishContactAliases({}) }, [])
  useEffect(() => { registerChatPin(pinChat); return () => registerChatPin(null) }, [pinChat])
  useEffect(() => { registerChatNotificationLevel(setChatNotificationLevel); return () => registerChatNotificationLevel(null) }, [setChatNotificationLevel])
  useEffect(() => { publishContactSummaries(contacts.map(contact => ({ id: contact.id, name: contact.alias || contact.display_name || contact.id }))) }, [contacts])
  useEffect(() => { publishContactAliases(aliases) }, [aliases])
  return null
}
