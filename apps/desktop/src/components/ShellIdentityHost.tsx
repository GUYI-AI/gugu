import { useEffect } from 'react'
import { installShellIdentityBridge, publishShellIdentity } from '../lib/shellIdentity'
import { retiredAssistantState, useRetiredAssistantContact, useRetiredAssistantDm } from '../lib/retiredAssistant'
import { useAuth } from '../store/auth'
import { useContactsStore } from '../store/contactsContext'

installShellIdentityBridge()

/** Publishes who is signed in (and their retired assistant, lib/retiredAssistant.ts) for the session page (lib/shellIdentity.ts). */
export function ShellIdentityHost() {
  const { user } = useAuth()
  const { contacts, contactsStatus } = useContactsStore()
  const { reading, contact } = useRetiredAssistantContact(contacts)
  const dm = useRetiredAssistantDm(contact?.id ?? null)
  const state = retiredAssistantState(contact !== null, reading, contactsStatus)
  useEffect(() => {
    publishShellIdentity({
      ownerId: user?.id ?? null,
      ownerName: user?.nickname ?? null,
      ownerAvatar: user?.avatarUrl ?? null,
      retiredAssistant: contact ? { id: contact.id, display_name: contact.display_name, avatar: contact.avatar ?? null } : null,
      retiredAssistantState: state,
      retiredAssistantChatId: dm.chatId,
    })
  }, [user?.id, user?.nickname, user?.avatarUrl, contact, state, dm.chatId])
  return null
}
