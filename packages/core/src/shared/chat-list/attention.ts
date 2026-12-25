import type { ChatItem } from '../types/chat'
import { applyConversationHides, chatAttention, liveConversationHides, type LocalConversationHides } from '../ui/chatModels'
import { isPendingDelivery } from '../ui/systemNotice'
import { isListed, lineOf, settingsOf, type Conversation, type Preview } from './conversation'

/**
 * The activity a row shows: the newest of its preview (a message still being delivered is not shown) and my own personal
 * activity. The list row (listView.ts rowOf) and the badge row (`badgeRowOf`) take it from here.
 */
export function shownActivity(c: Pick<Conversation, 'seat'>, preview: Preview | null): { own: string | null; shown: Preview | null; at: string | null } {
  const own = c.seat.activity?.value.at ?? null
  const shown = preview && !isPendingDelivery(preview as unknown as Parameters<typeof isPendingDelivery>[0]) ? preview : null
  if (own && (!shown || Date.parse(own) > Date.parse(shown.created_at))) return { own, shown: null, at: own }
  return { own, shown, at: shown?.created_at ?? null }
}

/** What the badge reads of a listed conversation: the fields of its list row that decide it. */
export type BadgeRow = Pick<ChatItem, 'id' | 'kind' | 'source_chat_id' | 'last_message_at' | 'first_unread' | 'calls' | 'is_muted' | 'hidden'>

/** A listed conversation's badge row, taken as its list row takes those fields (listView.ts rowOf). Null when not listed. */
export function badgeRowOf(c: Conversation, line = lineOf(c)): BadgeRow | null {
  if (!isListed(c) || !c.chat) return null
  const chat = c.chat.value
  return { id: c.id, kind: chat.kind, source_chat_id: chat.source_chat_id, last_message_at: shownActivity(c, line.preview).at,
    first_unread: line.first_unread, calls: line.calls, is_muted: settingsOf(c).notification_level === 'none' }
}

/**
 * @@@badge-count - the unread badge: what calls me in the conversations shown (chatAttention.askingYou — a muted or hidden
 * one counts nothing). The one sum: the page's tray badge (store/chat.tsx, over its rows with this device's hides applied)
 * and each account's process (`badgeCount`, account-unread.ts) take it.
 */
export function badgeOf(rows: readonly Pick<ChatItem, 'calls' | 'is_muted' | 'hidden' | 'kind' | 'first_unread'>[]): number {
  return rows.reduce((sum, row) => sum + chatAttention(row).askingYou, 0)
}

/** The badge of rows read without the page: this device's hides applied as the page applies them (useLocalConversationHiding). */
export function badgeCount(rows: readonly BadgeRow[], hides: LocalConversationHides): number {
  return badgeOf(applyConversationHides(rows, liveConversationHides(rows, hides)))
}
