import type { RawMessageRow } from '@gugu/core/cloud/messageItem'

// The shape of one account revision operation and the pure readers of its payload, shared by the revision runtime's
// message writes and the coordinator. No runtime imports: it sits below both.
export type AccountRevisionOperation = {
  revision: string
  event: string
  payload: unknown
}

export const ACCOUNT_REVISION_EVENTS = [
  'agent_changed',
  'chat_changed',
  'chat_members_changed',
  'chat_meta_changed',
  'delivery_changed',
  'device_changed',
  'friend_requests_changed',
  'friendship_changed',
  'group_collab_changed',
  'group_invitations_changed',
  'gugu_decision_event',
  'member_read_changed',
  'member_stream_read_changed',
  'message_created',
  'message_deleted',
  'message_file_changed',
  'presence_changed',
  'reaction_changed',
  'workspace_changed',
] as const

export type AccountRevisionEvent = typeof ACCOUNT_REVISION_EVENTS[number]

export function readRevisionResourceKey(
  payload: unknown,
  event: AccountRevisionEvent,
): { chatId: string; entityId: string | null } {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error(`${event} revision payload is malformed`)
  }
  const key = payload as { chat_id?: unknown; entity_id?: unknown; user_id?: unknown }
  if (typeof key.chat_id !== 'string' || !key.chat_id) {
    throw new Error(`${event} revision payload requires chat_id`)
  }
  if (key.entity_id !== undefined && (typeof key.entity_id !== 'string' || !key.entity_id)) {
    throw new Error(`${event} revision payload has malformed entity_id`)
  }
  // @@@membership-resource-key - Row-trigger revisions name the member with user_id; broadcasts use entity_id.
  if (event === 'chat_members_changed' && key.user_id !== undefined) {
    if (typeof key.user_id !== 'string' || !key.user_id) {
      throw new Error(`${event} revision payload has malformed user_id`)
    }
    if (key.entity_id !== undefined && key.entity_id !== key.user_id) {
      throw new Error(`${event} revision payload has conflicting member ids`)
    }
    return { chatId: key.chat_id, entityId: key.user_id }
  }
  return { chatId: key.chat_id, entityId: key.entity_id ?? null }
}

// chat_members_changed distinguishes roster mutations from the row owner's private state.
// Revisions written before kind was introduced retain roster semantics.
// sync_since 给每条 payload 并上 tombstone(= TG_OP 'DELETE'),这是分辨「退出」与「加入/行更新」的唯一依据。
// memberId 为 null = 不知道是谁变了(调用方按整读处理)。
export function readMemberRosterRevision(
  payload: unknown,
): { chatId: string; memberId: string | null; left: boolean; own: boolean } {
  const key = readRevisionResourceKey(payload, 'chat_members_changed')
  const { tombstone, kind } = payload as { tombstone?: unknown; kind?: unknown }
  if (kind !== undefined && kind !== 'roster' && kind !== 'own') throw new Error('chat_members_changed revision has unknown kind')
  if (typeof tombstone !== 'boolean') throw new Error('chat_members_changed revision requires boolean tombstone')
  return { chatId: key.chatId, memberId: key.entityId, left: tombstone, own: kind === 'own' }
}

// @@@5649 message_created 的 payload 自迁移 20260915083000 起由 sync_since 带上消息行本身(messages_view 同形,键 message),
// 客户端直接追加进窗口,不再跑一次「断线补洞」。旧行 / 行已硬删 ⇒ message 为 null,调用方按旧路补洞。
export function readMessageCreatedRevision(
  payload: unknown,
): { chatId: string; messageId: string; message: RawMessageRow | null } {
  const key = readRevisionResourceKey(payload, 'message_created')
  if (!key.entityId) throw new Error('message_created revision requires entity_id')
  const raw = (payload as { message?: unknown }).message
  if (raw === undefined || raw === null) return { chatId: key.chatId, messageId: key.entityId, message: null }
  if (typeof raw !== 'object' || Array.isArray(raw) || (raw as { id?: unknown }).id !== key.entityId) {
    throw new Error('message_created revision has malformed message')
  }
  return { chatId: key.chatId, messageId: key.entityId, message: raw as RawMessageRow }
}

/** An additive chat_changed fact refreshes an existing body without announcing another arrival. */
export function readMessageRefreshRevision(payload: unknown): { chatId: string; messageId: string; message: RawMessageRow | null } | null {
  const key = readRevisionResourceKey(payload, 'chat_changed')
  const raw = payload as { message_id?: unknown; message?: unknown }
  if (raw.message_id === undefined) return null
  if (typeof raw.message_id !== 'string' || !raw.message_id) throw new Error('chat_changed revision has malformed message_id')
  if (raw.message === undefined || raw.message === null) return { chatId: key.chatId, messageId: raw.message_id, message: null }
  if (typeof raw.message !== 'object' || Array.isArray(raw.message) || (raw.message as RawMessageRow).id !== raw.message_id
    || (raw.message as RawMessageRow).chat_id !== key.chatId) throw new Error('chat_changed revision has malformed message')
  return { chatId: key.chatId, messageId: raw.message_id, message: raw.message as RawMessageRow }
}
