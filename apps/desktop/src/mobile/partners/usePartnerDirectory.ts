import { useMemo } from 'react'
import type { ContactGroupChat, ContactUser } from '@gugu/core/shared/types/contacts'
import { myAgents } from '@/components/contacts/contactSelectors'
import { useContactsSections } from '@/components/contacts/contactsSections'
import { sortGroupsByActivity } from '@/components/contacts/groupRowFacts'
import { useChatStore } from '@/store/chatContext'
import { partnerFriends } from './partnersModel'

const NO_ROOMS: ContactGroupChat[] = []

/** List every chat once, regardless of which devices its agents use. */
export function usePartnerDirectory(active: boolean, contacts: ContactUser[], rooms: ContactGroupChat[], owner: string) {
  const { chats } = useChatStore('chats')
  const { agents, friends, pinned } = useMemo(() => {
    const pinned = new Set(chats.flatMap(chat => chat.is_pinned && chat.peer_user_id ? [chat.peer_user_id] : []))
    const pinsFirst = (a: ContactUser, b: ContactUser) => Number(pinned.has(b.id)) - Number(pinned.has(a.id))
    return {
      pinned,
      agents: myAgents(contacts, owner).filter(agent => agent.owner_user_id === owner).sort(pinsFirst),
      friends: partnerFriends(contacts).sort(pinsFirst),
    }
  }, [chats, contacts, owner])
  const groups = useMemo(() => active ? sortGroupsByActivity(rooms, chats, new Map(chats.map(chat => [chat.id, !!chat.is_pinned]))) : NO_ROOMS, [active, rooms, chats])
  const sections = useContactsSections(agents, friends, groups, owner)
  return {
    friends,
    pinned,
    pinnedChats: new Set(chats.filter(chat => chat.is_pinned).map(chat => chat.id)),
    // A device section with nothing in it stays out: the desktop keeps its primary one as the place to create an agent.
    devices: sections.filter(section => section.kind === 'device' && section.agents.length > 0),
    rest: groups,
  }
}
