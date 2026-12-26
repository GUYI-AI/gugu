import { createElement, type ReactNode } from 'react'
import { vi } from 'vitest'
import { useContactAliases } from '../../apps/desktop/src/hooks/useContactAliases'
import { i18n } from '../../apps/desktop/src/i18n'
import type { GroupInvitation } from '../../apps/desktop/src/lib/groupInvitations'
import type { ManagedGroupJoinRequest } from '../../apps/desktop/src/lib/groupJoinRequests'
import type { FriendRequestEntry } from '../../apps/desktop/src/lib/requestHistory'
import type { EditionRequest } from '../../apps/desktop/edition-api/contract/renderer'
import { requestItems, type RequestContext } from '../../apps/desktop/src/lib/requests/requestItems'
import { useChatStore } from '../../apps/desktop/src/store/chatContext'
import { ContactsContext, useContactsStore } from '../../apps/desktop/src/store/contactsContext'

/** The lists 「新的请求」 is made of, as a test holds them, and what answering one of them calls. */
export interface RequestLists {
  friendRequests?: FriendRequestEntry[]
  groupInvitations?: GroupInvitation[]
  groupJoinRequests?: ManagedGroupJoinRequest[]
  editionRequests?: EditionRequest[]
  acceptRequest?: RequestContext['acceptRequest']
  rejectRequest?: RequestContext['rejectRequest']
  refreshGroupJoinRequests?: RequestContext['refreshGroupJoinRequests']
}

const nobodyNew = async () => ({ chatId: null, name: null, kind: null, created: false, member_count: null })

/** Puts the items of these lists in the contacts store above, made as the product's store makes them. */
export function WithRequestLists({ lists, children }: { lists: RequestLists; children: ReactNode }) {
  const contacts = useContactsStore()
  const { identitiesById, chats } = useChatStore('identitiesById', 'chats')
  const aliases = useContactAliases()
  const requests = requestItems(
    { friendRequests: lists.friendRequests ?? [], groupInvitations: lists.groupInvitations ?? [], groupJoinRequests: lists.groupJoinRequests ?? [], editionRequests: lists.editionRequests ?? [] },
    {
      t: i18n.getFixedT(null, 'contacts'),
      identity: (id) => identitiesById[id],
      aliases,
      groupAliases: new Map(chats.filter((chat) => chat.kind === 'group').map((chat) => [chat.id, chat.alias])),
      acceptRequest: lists.acceptRequest ?? vi.fn(nobodyNew),
      rejectRequest: lists.rejectRequest ?? vi.fn(async () => {}),
      refreshRequests: contacts.refreshRequests,
      refreshGroupJoinRequests: lists.refreshGroupJoinRequests ?? vi.fn(async () => {}),
    },
  )
  return createElement(ContactsContext.Provider, { value: { ...contacts, requests, pendingRequestCount: requests.filter((item) => item.pending).length } }, children)
}
