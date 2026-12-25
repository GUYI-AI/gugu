/**
 * @@@list-wire - reads a whole list row, its shared half and a preview out of what the server sends, the same object in
 * my_list's answer and in a channel event. A field outside the contract throws: a bad row is a failed read, never an
 * empty one.
 */
import type { ChatKind, ChatMessagePosition, ChatStatus, GroupMemberRole, NotificationLevel } from '@gugu/core/shared/types/chat'
import type { ChatFacts, ListRow, Preview } from './conversation'

/** chat.my_list answers at most this many conversations by id. */
export const MY_LIST_BY_ID = 200

type Raw = Record<string, unknown>

export function record(value: unknown, what: string): Raw {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${what} is malformed`)
  return value as Raw
}
export function text(raw: Raw, field: string, what: string): string {
  const value = raw[field]
  if (typeof value !== 'string' || !value) throw new Error(`${what} requires ${field}`)
  return value
}
export function count(raw: Raw, field: string, what: string): number {
  const value = raw[field]
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error(`${what} requires a numeric ${field}`)
  return value
}
export function list(raw: Raw, field: string, what: string): unknown[] {
  const value = raw[field]
  if (!Array.isArray(value)) throw new Error(`${what} requires ${field}`)
  return value
}
/** A Postgres bigint: a decimal string, since a JSON number may lose digits. */
export function decimal(raw: Raw, field: string, what: string): string {
  const value = raw[field]
  if (typeof value !== 'string' || !/^(0|[1-9]\d*)$/.test(value)) throw new Error(`${what} requires a decimal ${field}`)
  return value
}
// The server leaves null fields out.
export const optionalText = (raw: Raw, field: string): string | null => typeof raw[field] === 'string' ? raw[field] as string : null
export const optionalCount = (raw: Raw, field: string, what: string): number | null => raw[field] == null ? null : count(raw, field, what)
function oneOf<T extends string>(raw: Raw, field: string, values: readonly T[], what: string): T {
  const value = raw[field]
  if (!values.includes(value as T)) throw new Error(`${what} has an unknown ${field}: ${String(value)}`)
  return value as T
}

export function readPreview(value: unknown, what: string): Preview {
  const raw = record(value, what)
  return { ...raw, id: text(raw, 'id', what), seq: count(raw, 'seq', what), created_at: text(raw, 'created_at', what) }
}
const readPosition = (value: unknown, what: string): ChatMessagePosition | null => {
  if (value == null) return null
  const raw = record(value, what)
  return { message_id: text(raw, 'message_id', what), seq: count(raw, 'seq', what) }
}

export function readChatFacts(raw: Raw, what: string): ChatFacts {
  return {
    kind: oneOf<ChatKind>(raw, 'kind', ['dm', 'group', 'topic'], what),
    status: oneOf<ChatStatus>(raw, 'status', ['active', 'stopped', 'paused', 'archived'], what),
    public_id: optionalCount(raw, 'public_id', what), name: optionalText(raw, 'name'), avatar_url: optionalText(raw, 'avatar_url'),
    created_at: text(raw, 'created_at', what), source_chat_id: optionalText(raw, 'source_chat_id'),
    pinned_message_id: optionalText(raw, 'pinned_message_id'),
  }
}

export function readListRow(value: unknown, where: string): ListRow {
  const raw = record(value, `${where} row`)
  const id = text(raw, 'id', `${where} row`), what = `${where} row ${id}`
  const chat = readChatFacts(raw, what)
  const preview = raw.preview == null ? null : readPreview(raw.preview, `${what} preview`)
  const latest = raw.latest_call == null ? null : record(raw.latest_call, `${what} latest_call`)
  if (raw.latest_call_is_preview === true && !preview) throw new Error(`${what} names a preview it does not carry`)
  return {
    id, chat, preview, list_v: decimal(raw, 'list_v', what), latest_seq: count(raw, 'latest_seq', what),
    // A direct conversation has no head; a group or topic without one could not be ordered against its channel.
    head_seq: chat.kind === 'dm' ? null : count(raw, 'head_seq', what), settings_v: optionalCount(raw, 'settings_v', what),
    peer_user_id: chat.kind === 'dm' ? text(raw, 'peer_user_id', what) : null,
    first_unread: readPosition(raw.first_unread, `${what} first_unread`), calls: count(raw, 'calls', what),
    first_call: readPosition(raw.first_call, `${what} first_call`),
    latest_call: raw.latest_call_is_preview === true ? preview : latest && readPreview({ ...latest, id: latest.message_id }, `${what} latest_call`),
    seat: {
      role: raw.role == null ? null : oneOf<GroupMemberRole>(raw, 'role', ['owner', 'admin', 'member'], what),
      is_pinned: raw.is_pinned === true,
      notification_level: oneOf<NotificationLevel>(raw, 'notification_level', ['all', 'important', 'none'], what),
      settings_version: count(raw, 'settings_version', what),
      read: { seq: count(raw, 'last_read_seq', what), version: count(raw, 'version', what) },
      activity: { at: optionalText(raw, 'native_personal_activity_at'), revision: decimal(raw, 'native_personal_activity_revision', what) },
    },
  }
}
