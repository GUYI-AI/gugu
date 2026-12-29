import { fetchInChunks } from '@gugu/core/shared/inChunks'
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
  if (patches.length) await ingestMessages(userId, { writes: patches.map(patch => ({ type: 'patch', ...patch })) })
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
  /** The agents it wakes and still waits on: read only for my own messages sent and not retracted that come without them (a page's rows). */
  wakes?: string[]
  waiting_agents?: string[]
}

export interface MessageOverlayRows {
  reactions: { message_id: string; user_id: string; emoji: string }[]
  deliveries: { message_id: string; status: MessageDeliveryStatus; device_id: string }[]
  delivery_blocks: { message_id: string; agent_user_id: string; reason: MessageDeliveryRefusalReason }[]
  /** Of the messages wakes were asked for: every one gets a list. */
  wakes?: { asked: readonly string[]; rows: { message_id: string; agent_user_id: string }[]; waits: { message_id: string; agent_user_id: string }[] }
}

// @@@msg-cache (#621/P2/#947) - the mutable BODY fields of an already-cached message that can change after
// it was fetched and have no realtime: an edit rewrites content/content_type, a retract stamps
// retracted_at. A delete (global or delete-for-me) removes the id from the view entirely — that case
// is reported via `presentIds` below, not here.

async function fetchOverlayRows<T>(
  table: 'message_reactions' | 'message_deliveries' | 'message_agent_delivery_blocks' | 'message_agent_waits',
  columns: string,
  messageIds: string[],
  /** Set for facts the caller cannot do without: a failed read throws with this message instead of coming back short. */
  unavailable?: string,
): Promise<T[]> {
  return fetchInChunks(messageIds, async (chunk) => {
    const { data, error } = await chatDb.from(table).select(columns).in('message_id', chunk)
    if (error) {
      if (unavailable) throw new Error(`${unavailable}: ${error.message}`)
      console.warn(`[chat] ${table} overlay fetch failed (${chunk.length} of ${messageIds.length} ids): ${error.message}`)
      return []
    }
    return (data ?? []) as T[]
  })
}

/**
 * Every wake row of these messages. A message missing from the answer is stored as waking none ([]), so the answer must be
 * whole: the server caps the rows of one reply, and a chunk of ids can have more (many agents each), so each chunk is
 * read on in pages until it holds as many rows as the server counted.
 */
async function fetchWakeRows(messageIds: readonly string[]): Promise<{ message_id: string; agent_user_id: string }[]> {
  // Chunks side by side; a chunk's pages one after another (each goes on from the one before).
  return fetchInChunks(messageIds, async (chunk) => {
    const rows: { message_id: string; agent_user_id: string }[] = []
    // The first answer's count is the chunk's: one that is not a count, that changes between pages (an agent removed
    // meanwhile), or a page that is empty or runs past it, refuses the whole read before anything is stored.
    for (let read = 0, total: number | null = null; total === null || read < total;) {
      const { data, error, count } = await chatDb.from('message_agent_wakes').select('message_id, agent_user_id', { count: 'exact' })
        .in('message_id', chunk).order('message_id').order('agent_user_id').range(read, read + WAKE_PAGE - 1)
      if (error) throw new Error(`Message recipients are unavailable: ${error.message}`)
      const page = (data ?? []) as { message_id: string; agent_user_id: string }[]
      const whole = (n: number) => !((page.length === 0 && read < n) || read + page.length > n)
      if (count === null || !Number.isSafeInteger(count) || count < 0 || (total !== null && count !== total) || !whole(count)) {
        throw new Error('Message recipients are unavailable: the answer was not whole')
      }
      total = count
      rows.push(...page)
      read += page.length
    }
    return rows
  })
}
/** One page of wake rows asked for: the server may answer fewer (its own cap), and the read goes on from there. */
const WAKE_PAGE = 1000

/** Overlay facts patch the stored rows where they arrive. */
export async function loadMessageOverlays(messages: readonly (Pick<MessageItem, 'id' | 'chat_id'> & Partial<Pick<MessageItem, 'is_mine' | 'seq' | 'retracted_at' | 'wakes'>>)[], userId: string): Promise<Map<string, MessageOverlay>> {
  // The agents a message wakes count only for my own sent ones; a row read by its message row has them already.
  const wakesOf = messages.filter(message => message.is_mine && (message.seq ?? 0) > 0 && !message.retracted_at && !message.wakes).map(message => message.id)
  const overlays = await fetchMessageOverlays(messages.map(message => message.id), userId, wakesOf)
  await persistMessagePatches(userId, messages.map(message => ({ chatId: message.chat_id, id: message.id, fields: { ...overlays.get(message.id) } })))
  return overlays
}

async function fetchMessageOverlays(
  messageIds: string[],
  userId: string,
  wakesOf: readonly string[],
): Promise<Map<string, MessageOverlay>> {
  if (messageIds.length === 0) return new Map()
  const startedAt = reactionClock
  reactionReads += 1
  try {
    const overlays = await readMessageOverlays(messageIds, userId, wakesOf)
    for (const [id, overlay] of overlays) if ((reactionChangedAt.get(id) ?? 0) > startedAt) delete overlay.reactions
    return overlays
  } finally {
    // With no read in flight no start can predate a recorded change; the table only ever spans live reads.
    if (--reactionReads === 0) reactionChangedAt.clear()
  }
}

async function readMessageOverlays(messageIds: string[], userId: string, wakesOf: readonly string[]): Promise<Map<string, MessageOverlay>> {
  const [reactions, deliveries, blocks, wakes, waits] = await Promise.all([
    fetchOverlayRows<MessageOverlayRows['reactions'][number]>(
      'message_reactions', 'message_id, user_id, emoji', messageIds,
    ),
    fetchOverlayRows<MessageOverlayRows['deliveries'][number]>(
      'message_deliveries', 'message_id, status, device_id', messageIds,
    ),
    fetchOverlayRows<MessageOverlayRows['delivery_blocks'][number]>(
      'message_agent_delivery_blocks', 'message_id, agent_user_id, reason', messageIds, 'Message refusal status is unavailable',
    ),
    // None of mine to ask for: no request.
    wakesOf.length ? fetchWakeRows(wakesOf) : [],
    wakesOf.length ? fetchOverlayRows<{ message_id: string; agent_user_id: string }>('message_agent_waits', 'message_id, agent_user_id', [...wakesOf]) : [],
  ])
  return foldMessageOverlays(messageIds, userId, { reactions, deliveries, delivery_blocks: blocks, wakes: { asked: wakesOf, rows: wakes, waits } })
}

export function foldMessageOverlays(
  messageIds: string[],
  userId: string,
  { reactions, deliveries, delivery_blocks: blocks, wakes }: MessageOverlayRows,
): Map<string, MessageOverlay> {
  const woken = new Map(wakes?.asked.map(id => [id, [] as string[]]))
  for (const row of wakes?.rows ?? []) woken.get(row.message_id)?.push(row.agent_user_id)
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
      ...(woken.has(id) ? { wakes: woken.get(id)!.sort(),
        waiting_agents: wakes!.waits.filter((wait) => wait.message_id === id).map((wait) => wait.agent_user_id).sort() } : {}),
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
