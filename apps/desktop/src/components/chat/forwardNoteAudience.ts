import type { ChatItem } from '@gugu/core/shared/types/chat'
import { isRoomChat } from '@gugu/core/shared/ui/chatModels'
import { markdownMentionReferences } from '@gugu/session-shared/markdown/dialect'
import { MENTION_ALL_USER_ID } from '@/lib/mention'
import { rosterCell } from '@/lib/rosterChanges'
import type { ForwardNote } from './forwardToChats'

/** Check the addressed forward before the first destination write. The backend still checks later departures. */
export async function checkForwardNoteAudience(draft: ForwardNote, target: ChatItem | undefined, viewerId: string | undefined) {
  if (!target || !isRoomChat(target.kind)) return { note: draft, downgraded: false }
  if (draft.toUserIds.every(id => id === MENTION_ALL_USER_ID)) return { note: draft, downgraded: false }
  if (!viewerId) throw new Error('Forwarding needs an account roster')
  const roster = await rosterCell(viewerId, target.id, true)
  if (!roster) throw new Error('The destination roster could not be confirmed')
  const members = new Set(roster.seats.map(seat => seat.user_id))
  const mayAddress = (id: string) => id === MENTION_ALL_USER_ID || members.has(id)
  const toUserIds = draft.toUserIds.filter(mayAddress)
  const removed = markdownMentionReferences(draft.text).filter(ref => ref.target.startsWith('aid:') && !mayAddress(ref.target.slice(4)))
  let text = draft.text
  for (const { start, end, label } of removed.reverse()) {
    // Keep the label, but not the linked identity (nor formatting from the label).
    text = `${text.slice(0, start)}@${label.replace(/[\\`*_[\]<>~]/g, '\\$&')}${text.slice(end)}`
  }
  return { note: { text, toUserIds }, downgraded: removed.length > 0 || toUserIds.length !== draft.toUserIds.length }
}
