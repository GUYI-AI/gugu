import type { MessageItem, MessageSendState } from '../types/chat'
import { parseComposerCard } from './agentCardModels'

type DeliveryStatus = NonNullable<MessageItem['delivery_status']>

const deliveryRank: Record<DeliveryStatus, number> = {
  delivered: 1,
  read: 2,
}

function maxDeliveryStatus(
  a: MessageItem['delivery_status'],
  b: MessageItem['delivery_status'],
): MessageItem['delivery_status'] {
  if (!a) return b
  if (!b) return a
  return deliveryRank[a] >= deliveryRank[b] ? a : b
}

// @@@per-message-read (#598) - reads are monotonic; UNION readers so a stale fetch can't drop a
// realtime-added reader (mirrors the non-downgrade of delivery_status in mergeMessageState).
function mergeReaders(existing: MessageItem, incoming: MessageItem): MessageItem['readers'] {
  return existing.readers?.length || incoming.readers?.length
    ? [...new Set([...(existing.readers ?? []), ...(incoming.readers ?? [])])]
    : incoming.readers
}

// Question settlement is terminal. A page requested before it committed must not reopen the same card.
function settledCardContent(existing: MessageItem, incoming: MessageItem): MessageItem['content'] {
  if (existing.content_type !== 'card' || incoming.content_type !== 'card' || incoming.retracted_at) return incoming.content
  const previous = parseComposerCard(existing.content)
  const next = parseComposerCard(incoming.content)
  return previous?.type === 'question' && previous.settled && next?.type === 'question'
    && previous.questionId === next.questionId && !next.settled ? existing.content : incoming.content
}

/** The size a row names for its image: the one it was sent with, else its file's metadata. */
function namedSize(message: MessageItem): MessageItem['image_dimensions'] {
  if (message.image_dimensions) return message.image_dimensions
  const file = message.file_metadata
  const { width, height } = (file?.status === 'ready' ? file.revision : file?.status === 'pending' ? file : undefined) ?? {}
  return typeof width === 'number' && typeof height === 'number' && width > 0 && height > 0 ? { width, height } : undefined
}

/** A size once known for the same file stays: a later row that leaves the file's metadata unresolved does not take it away. */
function knownSize(existing: MessageItem, incoming: MessageItem): MessageItem['image_dimensions'] {
  const sameFile = existing.file_item_id === incoming.file_item_id && existing.file_blob_id === incoming.file_blob_id
  return namedSize(incoming) ?? (sameFile ? namedSize(existing) : undefined)
}

export function mergeMessageState(existing: MessageItem | undefined, incoming: MessageItem): MessageItem {
  if (!existing) return incoming
  // @@@range-ev - every change to a message takes a higher event number: a row read before the one held (a page whose
  // query ran before an edit its channel already delivered) is older in every field and changes nothing.
  if (typeof existing.ev === 'number' && typeof incoming.ev === 'number' && incoming.ev < existing.ev) return existing

  const deliveryStatus = maxDeliveryStatus(existing.delivery_status, incoming.delivery_status)
  const size = knownSize(existing, incoming)
  return {
    ...incoming,
    content: settledCardContent(existing, incoming),
    // Body-only rows (page reads, message_created revisions) carry no overlay snapshot.
    reactions: incoming.reactions ?? existing.reactions,
    delivery_blocks: incoming.delivery_blocks ?? existing.delivery_blocks,
    delivered: existing.delivered || incoming.delivered || deliveryStatus !== null,
    delivery_status: deliveryStatus,
    readers: mergeReaders(existing, incoming),
    local_send_state: incoming.seq >= 0 ? null : incoming.local_send_state ?? existing.local_send_state ?? null,
    local_timeline: incoming.seq < 1 ? existing.local_timeline ?? incoming.local_timeline : undefined,
    local_send_index: incoming.local_send_index ?? existing.local_send_index,
    ...(size ? { image_dimensions: size } : {}),
  }
}

// @@@1529 member read watermark is monotonic — the server only ever advances last_read_seq. Apply a realtime
// member_read_changed delta as a non-downgrading merge (mirrors the readers UNION above) so a stale/out-of-order
// event can never revert 已读 back to 未读 (the initial DM row's 已读→未读 flicker). Returns the SAME reference
// when no advance happens, so a React state setter skips a needless re-render.
export function advanceMemberReadSeq(
  prev: Record<string, number>,
  userId: string,
  lastReadSeq: number,
): Record<string, number> {
  const current = prev[userId] ?? -1
  if (lastReadSeq <= current) return prev
  return { ...prev, [userId]: lastReadSeq }
}

// @@@1529 merge a fresh DB snapshot of member read watermarks into the current map, monotonically. The
// snapshot is authoritative for MEMBERSHIP — the result key set is the snapshot's, so a member who left is
// dropped from the unread denominator and a member present in the snapshot is included. But each watermark is
// monotonic, so keep max(prev, snapshot) per member: a snapshot issued before an agent's mark_read committed
// can't drag a 已读 back to 未读 on chat open / gap-heal (the #1529 flicker that also hit the snapshot paths,
// not just the realtime handler). Callers must only use this for a snapshot of the SAME chat the map already
// represents; a different chat's snapshot must wholesale-replace (no shared-watermark borrow across chats).
export function mergeMemberReadSeqs(
  prev: Record<string, number>,
  snapshot: Record<string, number>,
): Record<string, number> {
  const result: Record<string, number> = {}
  for (const userId of Object.keys(snapshot)) {
    const prevSeq = prev[userId] ?? -1
    result[userId] = prevSeq > snapshot[userId] ? prevSeq : snapshot[userId]
  }
  return result
}

export function applyDeliveryReceipt(
  message: MessageItem,
  receipt: { status?: DeliveryStatus | null; device_id?: string | null },
  currentUserId: string,
): MessageItem {
  const isCurrentUserDevice = receipt.device_id === `gugu-agent:${currentUserId}`
  return {
    ...message,
    delivered: true,
    delivery_status: isCurrentUserDevice
      ? maxDeliveryStatus(message.delivery_status, receipt.status ?? null)
      : message.delivery_status,
  }
}

// @@@recipient-read (#521) - last_read_seq per OTHER member of the chat (the viewer is excluded
// upstream, where the map is built with `.neq('user_id', self)`).
type MemberReadSeqs = Record<string, number>

/** Agents each message wakes (chat.message_agent_wakes), decided by the server when the message was written. */
export type MessageAgentWakes = ReadonlyMap<string, ReadonlySet<string>>

/**
 * Who a message is for. People: its mentions ∪ resolved reply sender, or everyone when it names no one or '*'.
 * Agents: exactly the ones delivery chose when the message was written (wakes), plus ones refused there
 * (delivery_blocks) — so a passive agent counts only when named, @all'd or whispered to, and a later listen-mode
 * change does not move an old message. Only current OTHER members count, and none for a message sent before they joined
 * (`joins`; a member whose join is not known counts as always there). null = this message's wakes are not
 * loaded yet while the chat has agents.
 */
export interface MessageRecipientFacts {
  agentIds: ReadonlySet<string>
  wakes: MessageAgentWakes
  /** Where members joined, where it is known: a message at or below it was sent before them and is not theirs. */
  joins?: Readonly<Record<string, number>>
}

function messageRecipientIds(message: MessageItem, memberIds: readonly string[], facts: MessageRecipientFacts): string[] | null {
  const woken = facts.wakes.get(message.id)
  if (!woken && memberIds.some((id) => facts.agentIds.has(id))) return null
  const ids = new Set(message.to_user_ids)
  if (message.reply_to_sender_user_id) ids.add(message.reply_to_sender_user_id)
  return memberIds.filter((id) => (facts.joins?.[id] ?? -1) < message.seq && (facts.agentIds.has(id)
    ? woken!.has(id) || !!message.delivery_blocks?.some((block) => block.agent_user_id === id)
    : ids.size === 0 || ids.has('*') || ids.has(id)))
}

// @@@recipient-read (#521): every current recipient must have read the message.
function everyRecipientRead(message: MessageItem, memberIds: readonly string[], facts: MessageRecipientFacts, read: (id: string) => boolean): boolean {
  const recipients = messageRecipientIds(message, memberIds, facts)
  return !!recipients?.length && recipients.every(read)
}

// @@@per-message-read (#598) - per-message set of recipient user_ids that have read it, sourced from
// chat.message_deliveries 'read' rows (agents). Decoupled from the monotonic last_read_seq watermark:
// a directed message's receipt can flip to 已读 even when earlier directed-to-OTHERS messages keep the
// agent's watermark behind (the watermark stays honest for unread counts; the guard is untouched).
type MessageReaders = Partial<Record<string, ReadonlySet<string>>>

// @@@per-message-read (#598) - extract the agent's user_id from a message_deliveries device_id
// ('gugu-agent:<uid>'); null for anything that isn't an agent delivery row.
export function agentReaderUserId(deviceId: string | null | undefined): string | null {
  if (!deviceId) return null
  const prefix = 'gugu-agent:'
  return deviceId.startsWith(prefix) ? deviceId.slice(prefix.length) || null : null
}

export function deriveMessageSendState(
  message: MessageItem,
  memberReadSeqs: MemberReadSeqs,
  facts: MessageRecipientFacts,
  // @@@per-message-read (#598) - optional precise read source; when present it can flip 已读 independently
  // of the watermark (fixes agent directed-message receipts). Falls back to the watermark path otherwise.
  precise?: { memberIds: readonly string[]; messageReaders: MessageReaders },
): MessageSendState {
  if (message.local_send_state === 'failed') return 'failed'
  if (message.local_send_state === 'sending' || message.seq < 0) return 'sending'
  const readers = precise?.messageReaders[message.id]
  const preciseRead = precise && readers?.size && everyRecipientRead(message, precise.memberIds, facts, (id) => readers.has(id))
  if (message.delivery_status === 'read' || preciseRead || everyRecipientRead(message, Object.keys(memberReadSeqs), facts,
    (id) => memberReadSeqs[id] >= message.seq)) return 'read'
  if (message.delivered || message.delivery_status === 'delivered') return 'delivered'
  return 'sent'
}

// @@@1313 逐成员读回执（水位派生，不建逐条表，Supervisor 拍板）：
// 消息「已读成员」= 其收件方中 last_read_seq ≥ message.seq 的成员（∪ agent 的 precise 读行）。
// 「已读 N / 未读 M」+ 已读名单全派生自现有 memberReadSeqs（per-other-member 水位）；群聊/私聊同机制。
interface MessageReadReceipt {
  // 已读人数（收件方中已读的）。
  readCount: number
  // 未读人数（收件方总数 − 已读）。
  unreadCount: number
  // 收件方总数（分母）。
  totalRecipients: number
  // 已读成员 user_id 列表（供 UI 展示头像/名单）。
  readerIds: string[]
  // @@@1345 收件方全员 user_id 列表（分母成员）。未读名单 = recipientIds \ readerIds，供点击圆环弹层用。
  recipientIds: string[]
}

// 派生某消息的逐成员读回执。memberReadSeqs = per-OTHER-member 水位（viewer 已在上游排除）。
// precise（可选）= agent 的 message_deliveries 'read' 行，与水位并集（与 deriveMessageSendState 一致口径）。
// null = recipients not known yet (see MessageRecipientFacts).
export function deriveReadReceipt(
  message: MessageItem,
  memberReadSeqs: MemberReadSeqs,
  facts: MessageRecipientFacts,
  precise?: { messageReaders: MessageReaders },
): MessageReadReceipt | null {
  const recipients = messageRecipientIds(message, Object.keys(memberReadSeqs), facts)
  if (!recipients) return null

  const preciseReaders = precise?.messageReaders[message.id]
  const readerIds = recipients.filter(
    (id) => memberReadSeqs[id] >= message.seq || (!!preciseReaders && preciseReaders.has(id)),
  )
  const totalRecipients = recipients.length
  const readCount = readerIds.length
  return {
    readCount,
    unreadCount: totalRecipients - readCount,
    totalRecipients,
    readerIds,
    recipientIds: recipients,
  }
}
