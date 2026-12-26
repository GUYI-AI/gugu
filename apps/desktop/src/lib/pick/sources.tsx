import { useEffect, useState } from 'react'
import { Avatar, type AvatarProps } from '@/components/Avatar'
import type { ChatSummary } from '@/lib/chatSummariesBridge'
import { useHeldOrder } from '@/lib/heldOrder'
import { TopicMark } from '@/components/chat/TopicMark'
import { useMobileShell } from '@/hooks/useMobileShell'
import { MessageSquare } from '@/lib/icons'
import type { SessionTranslate } from '@renderer/localization/use-session-messages'
import { TOPICS_SHOWN, type PickItem, type PickSection } from './pickSections'

/** A row's face at the size it is drawn; without an avatar, the topic mark. */
export const avatarFace = (avatar?: AvatarProps, sourceId?: string | null): PickItem['face'] => (size) => avatar
  ? <Avatar {...avatar} size={size} />
  : <PickedTopic sourceId={sourceId} size={size} />

function PickedTopic({ sourceId, size }: { sourceId?: string | null; size: AvatarProps['size'] }) {
  return useMobileShell() ? <MessageSquare size={13} className="shrink-0 self-center" style={{ color: 'var(--faint-fg)' }} />
    : <TopicMark sourceId={sourceId} size={size} />
}

/** Conversations and topics in the chat list's order: pinned first, then the latest. */
export function conversationItems(chats: readonly (readonly [string, ChatSummary])[], face: (id: string, chat: ChatSummary, name: string) => PickItem['face']): PickItem[] {
  const nameOf = (chat?: ChatSummary) => chat?.alias || chat?.name || ''
  const byId = new Map(chats)
  const at = (chat: ChatSummary) => Date.parse(chat.activityAt ?? '') || 0
  return [...chats]
    .sort(([, a], [, b]) => Number(!!b.pinned) - Number(!!a.pinned) || at(b) - at(a))
    .map(([id, chat]) => ({
      id, name: nameOf(chat), also: [chat.name], face: face(id, chat, nameOf(chat)), unread: chat.firstUnread !== null || chat.calls > 0,
      parentId: chat.sourceChatId ?? undefined, hint: nameOf(byId.get(chat.sourceChatId ?? '')) || undefined, sameAs: (chat.kind === 'dm' && chat.peerUserId) || undefined,
    }))
}

/** The conversation sections of a pick: the topics of the group one is in, then the conversations; a search lists the topics on their own. */
export function conversationSections<T extends PickItem>(items: readonly T[], here: { id: string; name: string } | null, typed: boolean, translate: SessionTranslate): PickSection<T>[] {
  return [
    ...(here ? [{ id: 'here', title: translate('palette.hereTopics', { name: here.name }), show: typed ? undefined : TOPICS_SHOWN,
      items: items.filter((item) => item.parentId === here.id).map((item) => ({ ...item, hint: undefined })) }] : []),
    { id: 'chats', title: translate('palette.chats'), items: typed ? items.filter((item) => !item.parentId) : items },
    ...(typed ? [{ id: 'topics', title: translate('palette.topics'), items: items.filter((item) => item.parentId) }] : []),
  ]
}

/** While a pick is open its rows stay where they first stood (useHeldOrder), whatever arrives meanwhile. `of`: the words a read answered; null while it is on its way. */
export function useOrderAtOpen<T extends PickItem>(items: readonly T[], of: string | null = ''): readonly T[] {
  const [held, setHeld] = useState<string | null>(null)
  const some = items.length > 0
  useEffect(() => { if (some) setHeld(of) }, [some, of])
  return useHeldOrder(items, (item) => item.id, held !== null && held === of)
}
