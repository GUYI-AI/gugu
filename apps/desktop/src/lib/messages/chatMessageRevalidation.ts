import { agentReaderUserId } from '@gugu/core/shared/ui/messageState'
import type {
  MessageDeliveryRefusalReason,
  MessageDeliveryStatus,
  MessageItem,
  ReactionGroup,
} from '@gugu/core/shared/types/chat'
import { chatDb } from '../supabase'
import { ingestMessages } from '../messageIngest'

/** Server overlay facts land on the stored rows inside the store's write queue, merged by the store's own rules. */
export async function persistMessagePatches(userId: string, patches: { chatId: string; id: string; fields: Partial<MessageItem> }[]): Promise<void> {
  if (patches.length) await ingestMessages(userId, { writes: patches.map(patch => ({ type: 'patch', ...patch })), revisions: [] })
}

// @@@reaction-read-order - reactions are last-writer-wins and a change only invalidates (the revision names the message,
// not the new value). A read that began before the latest change of a message cannot speak for that message's reactions:
// its answer may predate the change (a removed 👍 would come back). The read started for that change lands it instead.
// Reads go to the primary database, so a read begun after the change sees it.
let reactionClock = 0
let reactionReads = 0
const reactionChangedAt = new Map<string, number>()

/** A reaction of these messages changed (a revision, or this device's own toggle): earlier reads no longer speak for them. */
export function invalidateReactions(messageIds: readonly string[]): void {
  for (const id of messageIds) reactionChangedAt.set(id, ++reactionClock)
}

export interface MessageOverlay {
  /** Absent: a newer read owns this message's reactions (@@@reaction-read-order). */
  reactions?: ReactionGroup[]
  delivered: boolean
  delivery_status: MessageDeliveryStatus | null
  // @@@per-message-read (#598) - recipient user_ids with a 'read' delivery row for this message (any agent,
  // not just the viewer's own) — RLS already exposes co-members' rows. Powers watermark-independent receipts.
  readers: string[]
  delivery_blocks: NonNullable<MessageItem['delivery_blocks']>
}

export interface MessageOverlayRows {
  reactions: { message_id: string; user_id: string; emoji: string }[]
  deliveries: { message_id: string; status: MessageDeliveryStatus; device_id: string }[]
  delivery_blocks: { message_id: string; agent_user_id: string; reason: MessageDeliveryRefusalReason }[]
}

// @@@msg-cache (#621/P2/#947) - the mutable BODY fields of an already-cached message that can change after
// it was fetched and have no realtime: an edit rewrites content/content_type, a retract stamps
// retracted_at. A delete (global or delete-for-me) removes the id from the view entirely — that case
// is reported via `presentIds` below, not here.
// @@@overlay-in-chunked — see git history for full context.
const OVERLAY_IN_CHUNK = 64

async function fetchOverlayRows<T>(
  table: 'message_reactions' | 'message_deliveries' | 'message_agent_wakes' | 'message_agent_delivery_blocks',
  columns: string,
  messageIds: string[],
  /** Set for facts the caller cannot do without: a failed read throws with this message instead of coming back short. */
  unavailable?: string,
): Promise<T[]> {
  const rows: T[] = []
  for (let i = 0; i < messageIds.length; i += OVERLAY_IN_CHUNK) {
    const chunk = messageIds.slice(i, i + OVERLAY_IN_CHUNK)
    const { data, error } = await chatDb.from(table).select(columns).in('message_id', chunk)
    if (error) {
      if (unavailable) throw new Error(`${unavailable}: ${error.message}`)
      console.warn(
        `[chat] ${table} overlay fetch failed (offset ${i}/${messageIds.length}): ${error.message}`
      )
      continue
    }
    if (data) rows.push(...(data as T[]))
  }
  return rows
}

/** The agents each message wakes (chat.message_agent_wakes: decided once, when it was written). Every queried id gets an entry. */
export async function loadMessageAgentWakes(messageIds: string[]): Promise<Map<string, Set<string>>> {
  const wakes = new Map(messageIds.map((id) => [id, new Set<string>()]))
  const rows = await fetchOverlayRows<{ message_id: string; agent_user_id: string }>('message_agent_wakes', 'message_id, agent_user_id', messageIds, 'Message recipients are unavailable')
  for (const row of rows) wakes.get(row.message_id)?.add(row.agent_user_id)
  return wakes
}

/** Overlay facts patch the stored rows where they arrive. */
export async function loadMessageOverlays(messages: readonly Pick<MessageItem, 'id' | 'chat_id'>[], userId: string): Promise<Map<string, MessageOverlay>> {
  const overlays = await fetchMessageOverlays(messages.map(message => message.id), userId)
  await persistMessagePatches(userId, messages.map(message => ({ chatId: message.chat_id, id: message.id, fields: { ...overlays.get(message.id) } })))
  return overlays
}

async function fetchMessageOverlays(
  messageIds: string[],
  userId: string
): Promise<Map<string, MessageOverlay>> {
  if (messageIds.length === 0) return new Map()
  const startedAt = reactionClock
  reactionReads += 1
  try {
    const overlays = await readMessageOverlays(messageIds, userId)
    for (const [id, overlay] of overlays) if ((reactionChangedAt.get(id) ?? 0) > startedAt) delete overlay.reactions
    return overlays
  } finally {
    // With no read in flight no start can predate a recorded change; the table only ever spans live reads.
    if (--reactionReads === 0) reactionChangedAt.clear()
  }
}

async function readMessageOverlays(messageIds: string[], userId: string): Promise<Map<string, MessageOverlay>> {
  const [reactions, deliveries, blocks] = await Promise.all([
    fetchOverlayRows<MessageOverlayRows['reactions'][number]>(
      'message_reactions', 'message_id, user_id, emoji', messageIds,
    ),
    fetchOverlayRows<MessageOverlayRows['deliveries'][number]>(
      'message_deliveries', 'message_id, status, device_id', messageIds,
    ),
    fetchOverlayRows<MessageOverlayRows['delivery_blocks'][number]>(
      'message_agent_delivery_blocks', 'message_id, agent_user_id, reason', messageIds, 'Message refusal status is unavailable',
    ),
  ])
  return foldMessageOverlays(messageIds, userId, { reactions, deliveries, delivery_blocks: blocks })
}

export function foldMessageOverlays(
  messageIds: string[],
  userId: string,
  { reactions, deliveries, delivery_blocks: blocks }: MessageOverlayRows,
): Map<string, MessageOverlay> {
  const out = new Map<string, MessageOverlay>()
  const reactionsMap = new Map<string, ReactionGroup[]>()
  for (const r of reactions) {
    const groups = reactionsMap.get(r.message_id) ?? []
    const existing = groups.find((g) => g.emoji === r.emoji)
    if (existing) {
      existing.count++
      if (r.user_id === userId) existing.my_reaction = true
    } else {
      groups.push({ emoji: r.emoji, count: 1, my_reaction: r.user_id === userId })
    }
    reactionsMap.set(r.message_id, groups)
  }
  const deliveredMessageIds = new Set<string>()
  const ownDeliveryStatusMap = new Map<string, MessageDeliveryStatus>()
  // @@@per-message-read (#598) - per-message set of recipient agents that have READ it (any agent, not just
  // the viewer's own). Decoupled from the watermark so directed receipts flip even when last_read_seq is stuck.
  const readersMap = new Map<string, Set<string>>()
  for (const d of deliveries) {
    deliveredMessageIds.add(d.message_id)
    if (d.status === 'read') {
      const reader = agentReaderUserId(d.device_id)
      if (reader) {
        const set = readersMap.get(d.message_id) ?? new Set<string>()
        set.add(reader)
        readersMap.set(d.message_id, set)
      }
    }
    if (d.device_id !== `gugu-agent:${userId}`) continue
    const current = ownDeliveryStatusMap.get(d.message_id)
    if (d.status === 'read' || !current) ownDeliveryStatusMap.set(d.message_id, d.status)
  }
  for (const id of messageIds) {
    out.set(id, {
      reactions: reactionsMap.get(id) ?? [],
      delivered: deliveredMessageIds.has(id),
      delivery_status: ownDeliveryStatusMap.get(id) ?? null,
      readers: [...(readersMap.get(id) ?? [])],
      delivery_blocks: blocks.filter((block) => block.message_id === id).map(({ agent_user_id, reason }) => ({ agent_user_id, reason })),
    })
  }
  return out
}


export async function applyMessageOverlays(items: MessageItem[], userId: string): Promise<MessageItem[]> {
  const overlays = await loadMessageOverlays(items, userId)
  return items.map((m) => ({
    ...m,
    ...(overlays.get(m.id) ?? { reactions: [], delivered: false, delivery_status: null, readers: [] }),
  }))
}
