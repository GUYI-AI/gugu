/**
 * @@@older-list - the list as a build before local database version 5 stored it (the rows it drew), taken over once as
 * old cells: after the upgrade the list is there with no connection too. Every number is below any the server gives, so
 * the first answer about a conversation replaces all of it.
 */
import type { ChatItem } from '@gugu/core/shared/types/chat'
import { emptyConversation, isStoredConversation, type Conversation, type Preview, type SeatFacts } from '@gugu/core/shared/chat-list/conversation'

const BEFORE = '0'
const asOf = <T>(value: T): { v: string; value: T } => ({ v: BEFORE, value })

/** The last message as far as the row said it. A system row's marker was not kept: its words are the server's. */
function previewOf(row: ChatItem): Preview | null {
  if (!row.last_message_at || row.last_message_preview === null || row.last_message_at === row.native_personal_activity_at) return null
  return { id: '', seq: row.next_message_seq - 1, created_at: row.last_message_at, preview: row.last_message_preview,
    ...(row.last_message_send_group_size ? { send_group_size: row.last_message_send_group_size } : {}),
    ...(row.last_message_is_sticker ? { is_sticker: true } : {}) }
}

function cellOf(row: ChatItem): Conversation {
  const { first_unread = null, calls = 0, first_call = null, latest_call } = row
  const seat: Omit<SeatFacts, 'settings_version'> = {
    role: row.my_role ?? null, is_pinned: row.is_pinned ?? false, notification_level: row.notification_level ?? (row.is_muted ? 'none' : 'all'),
    read: { seq: row.last_read_seq, version: 0 },
    activity: { at: row.native_personal_activity_at ?? null, revision: row.native_personal_activity_revision ?? BEFORE },
  }
  return {
    ...emptyConversation(row.id), listed: { v: BEFORE, out: null, at: 0 }, peer_user_id: row.peer_user_id ?? null,
    chat: asOf({ kind: row.kind, status: row.status, public_id: row.public_id ?? null, name: row.name || null, avatar_url: row.avatar ?? null,
      created_at: row.created_at, source_chat_id: row.source_chat_id ?? null, pinned_message_id: row.pinned_message_id }),
    seat: { settings_version: 0, role: asOf(seat.role), is_pinned: asOf(seat.is_pinned), notification_level: asOf(seat.notification_level), read: asOf(seat.read), activity: asOf(seat.activity) },
    base: { head_seq: -1, latest_seq: row.next_message_seq - 1, list_v: BEFORE, preview: previewOf(row), preview_mine: false, at: 0, short_at: null,
      // A database of version 1 counted unread another way: none of it is here.
      first_unread, calls: first_unread ? calls : 0, first_call,
      latest_call: latest_call ? { id: latest_call.message_id, seq: latest_call.seq, created_at: latest_call.created_at, preview: latest_call.preview } : null },
  }
}

type StoredRow = { accountId: string; [key: string]: unknown }

/** A stored row as this build stores it. One that is already so is itself; one that is neither is left out. */
export function takeOver(stored: StoredRow): StoredRow[] {
  if (isStoredConversation(stored.value)) return [stored]
  const row = stored.value as ChatItem | null
  if (typeof row?.created_at !== 'string' || typeof row.kind !== 'string' || !Number.isInteger(row.next_message_seq) || !Number.isInteger(row.last_read_seq)) return []
  return [{ accountId: stored.accountId, id: stored.id, value: cellOf(row), alias: (row.kind === 'dm' ? row.peer_alias : row.alias) ?? null }]
}
