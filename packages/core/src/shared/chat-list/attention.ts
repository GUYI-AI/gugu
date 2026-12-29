import type { ChatItem } from '../types/chat'
import { chatAttention } from '../ui/chatModels'
import { isPendingDelivery } from '../ui/systemNotice'
import type { Conversation, Preview } from './conversation'

/**
 * The activity a row shows: the newest of its preview (a message still being delivered is not shown) and my own personal
 * activity. The list row (listView.ts rowOf) takes it from here.
 */
export function shownActivity(c: Pick<Conversation, 'seat'>, preview: Preview | null): { own: string | null; shown: Preview | null; at: string | null } {
  const own = c.seat.activity?.value.at ?? null
  const shown = preview && !isPendingDelivery(preview as unknown as Parameters<typeof isPendingDelivery>[0]) ? preview : null
  if (own && (!shown || Date.parse(own) > Date.parse(shown.created_at))) return { own, shown: null, at: own }
  return { own, shown, at: shown?.created_at ?? null }
}

/**
 * @@@badge-count - the unread badge: what calls me in the conversations shown (chatAttention.askingYou — a muted or hidden
 * one counts nothing). The one sum: the page's tray badge (store/chat.tsx, over its rows with this device's hides applied)
 * and the phone's back button take it.
 */
export function badgeOf(rows: readonly Pick<ChatItem, 'calls' | 'is_muted' | 'hidden' | 'kind' | 'first_unread'>[]): number {
  return rows.reduce((sum, row) => sum + chatAttention(row).askingYou, 0)
}
