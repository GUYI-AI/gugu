import type { ChatItem, MessageItem } from '@gugu/core/shared/types/chat'
import type { ContactUser } from '@gugu/core/shared/types/contacts'
import { isChatListed, isRoomChat } from '@gugu/core/shared/ui/chatModels'
import type { Profile } from '@/lib/displayIdentity'
import { chatSummaryOf } from '@/lib/chatSummariesBridge'
import { isArchivedOwnedAgent } from '@/lib/ownedAgentConversation'
import type { PickItem } from '@/lib/pick/pickSections'
import { avatarFace, conversationItems } from '@/lib/pick/sources'
import type { AvatarProps } from '../Avatar'
import { parseWidgetMessage } from '@gugu/core/shared/ui/widgetModels'

/** Compact, non-text-content preview label for the forwarded message. */
export function forwardPreview(
  message: Pick<MessageItem, 'content' | 'content_type'>,
  labels: { attachment: string; card: string; empty: string },
): string {
  if (message.content_type === 'attachment') return labels.attachment
  if (message.content_type === 'card') return labels.card
  if (message.content_type === 'widget') return parseWidgetMessage(message.content)?.text ?? '[Widget]'
  const text = message.content?.trim()
  return text && text.length > 0 ? text : labels.empty
}

type Identity = Pick<ContactUser, 'display_name' | 'avatar' | 'type' | 'owner_user_id' | 'removed_at'>
type Identities = Readonly<Record<string, Identity | undefined>>

/** A chat's avatar, by the name the caller gives it (its own for a group, the peer's for a private chat); a topic has none. */
export function chatAvatar(chat: ChatItem, name: string, identitiesById: Identities): AvatarProps | undefined {
  if (chat.kind === 'topic') return undefined
  const room = isRoomChat(chat.kind), identity = identitiesById[chat.peer_user_id ?? '']
  // @@@2470 群没有 peer_user_id：不标 variant='group' 会被判成「缺身份 key 的人」，
  // 每次渲染刷一条诊断（agent e2e 的 console 守卫会当场失败）。口径同 ChatListPanel。
  return { name, avatarUrl: room ? chat.avatar : identity?.avatar, seed: room ? chat.id : chat.peer_user_id ?? undefined,
    isAgent: identity?.type === 'agent', variant: room ? 'group' : 'default' }
}

interface SendableQuery {
  /** The signed-in account: whose agents are «own». */
  ownerId: string | undefined
  /** Left out: the chat a forward comes from. */
  sourceChatId?: string
  displayName: (chat: ChatItem) => string
  identitiesById: Identities
  profilesById: Readonly<Record<string, Pick<Profile, 'session_archived_at'> | undefined>>
  /** Private chats never written in too: a search finds them, the list does not show them. */
  empty?: boolean
  /** The chat list's own exceptions to «an empty private chat is not listed»: the one open, one with a draft. */
  activeChatId?: string | null
  drafts?: Readonly<Record<string, string>>
  /** The retired personal assistant: its chat is an archive to read, no place to send to (gugu-dev#2318). */
  retiredAssistantId?: string | null
}

/** The conversations and topics this account can send into, as the chat list lists them (isChatListed). A stale chat row cannot make an archived personal agent sendable. */
export function sendableConversations(chats: readonly ChatItem[], q: SendableQuery): PickItem[] {
  const listed = chats.filter((chat) => chat.id !== q.sourceChatId
    && !(chat.kind === 'dm' && isArchivedOwnedAgent(q.identitiesById[chat.peer_user_id ?? ''], q.profilesById[chat.peer_user_id ?? ''], q.ownerId))
    && !(chat.kind === 'dm' && !!q.retiredAssistantId && chat.peer_user_id === q.retiredAssistantId)
    && (q.empty || isChatListed(chat, { identitiesById: q.identitiesById, activeChatId: q.activeChatId, hasDraft: Boolean(q.drafts?.[chat.id]?.trim()) })))
  const byId = new Map(listed.map((chat) => [chat.id, chat]))
  return conversationItems(listed.map((chat) => [chat.id, chatSummaryOf(chat, q.displayName(chat))]), (id, chat, name) => avatarFace(chatAvatar(byId.get(id)!, name, q.identitiesById), chat.sourceChatId))
}

/**
 * The people this account can write to: friends, and its own agents (the contact list carries no archived one). Who has a conversation in the
 * same pick is listed there (`sameAs`). A pick of one is `person:<id>`; the private chat is found, or opened, when the forward is sent (useResolveTargets).
 */
export function sendablePeople(contacts: readonly ContactUser[], q: Pick<SendableQuery, 'ownerId' | 'retiredAssistantId' | 'profilesById'>): PickItem[] {
  return contacts.filter((contact) => contact.id !== q.ownerId && contact.id !== q.retiredAssistantId && !contact.removed_at && !isArchivedOwnedAgent(contact, q.profilesById[contact.id], q.ownerId)
    && (contact.type !== 'agent' || (!!q.ownerId && contact.owner_user_id === q.ownerId)))
    .map((contact) => ({ ...personPickRow({ id: contact.id, name: contact.alias || contact.display_name, avatar: contact.avatar, isAgent: contact.type === 'agent' }, `${PERSON_ROW}${contact.id}`),
      also: [contact.display_name], sameAs: contact.id }))
}

export const PERSON_ROW = 'person:'

/** A person or agent as a row, wherever one is picked (forwarding, dispatch, a topic invite, sharing an agent, a webhook's targets); `rowId` is the id a caller keys its pick by. */
export function personPickRow(person: { id: string; name: string; avatar?: string | null; isAgent?: boolean; hint?: string }, rowId = person.id): PickItem {
  const { id, name, hint } = person
  return { id: rowId, name, hint, face: avatarFace({ name, avatarUrl: person.avatar, seed: id, isAgent: person.isAgent === true }) }
}
