import { useCallback, useEffect, useState } from 'react'
import { hasProfile, type ContactGroupChat, type ContactUser } from '@gugu/core/shared/types/contacts'
import { isCloudAgentMarked } from '@gugu/core/shared/enums/agentTypeModels'
import { chatKey, personKey } from '@/lib/contactGrouping'

export function canSelectContact(contact: ContactUser) {
  return contact.type !== 'agent' || (hasProfile(contact) && !isCloudAgentMarked(contact))
}

// Contact ids stay the selection keys the agent tree and chat creator know.
// A selected chat has its own key and is never offered as a person to invite.
export function useDirectorySelection(contacts: ContactUser[], chats: ContactGroupChat[]) {
  const [active, setActive] = useState(false)
  const [ids, setIds] = useState<Set<string>>(new Set())
  useEffect(() => {
    if (!ids.size) return
    const live = new Set([...contacts.map(row => row.id), ...chats.map(row => chatKey(row.id))])
    setIds(current => {
      const next = new Set([...current].filter(id => live.has(id)))
      return next.size === current.size ? current : next
    })
  }, [contacts, chats, ids.size])

  const finish = useCallback(() => {
    setActive(false)
    setIds(new Set())
  }, [])
  const toggle = (id: string) => setIds(current => {
    const next = new Set(current)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return next
  })
  const toggleContact = (contact: ContactUser) => {
    if (canSelectContact(contact)) toggle(contact.id)
  }
  const chosen = ids.size ? contacts.filter(contact => ids.has(contact.id)) : []
  const members = chosen.map(row => personKey(row.id))
  if (ids.size) for (const chat of chats) if (ids.has(chatKey(chat.id))) members.push(chatKey(chat.id))
  return {
    active, ids, members, invitees: chosen.map(row => row.id), finish, toggleContact,
    toggleGroup: (chat: ContactGroupChat) => toggle(chatKey(chat.id)),
    enter: () => setActive(true),
    change: (left: Set<string>) => left.size ? setIds(left) : finish(),
  }
}
