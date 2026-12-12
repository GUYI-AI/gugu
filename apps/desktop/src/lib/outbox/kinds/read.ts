import type { MentionBatch } from '../../messages/mentionWindow'
import { chatDb } from '../../supabase'
import type { ChatSeq, ReadTarget } from '../../readWriter'
import { ensureKind, outbox, type OutboxKind, type OutboxItem } from '..'

/** A cloud read position (a stream's) or a per-message read receipt. */
type CloudRead = Exclude<ReadTarget, { kind: 'native' }>
const READ = 'read'

function readKey(target: CloudRead): string {
  return target.kind === 'receipt' ? `read:receipt:${target.messageId}:${target.readerUserId}`
    : target.kind === 'thread' ? `read:thread:${target.chatId}:${target.rootId}` : `read:main:${target.chatId}`
}

/**
 * One write per stream; the larger seq wins the merge (the server keeps the larger one too, GREATEST). Accepted once on
 * disk: the local read position is the fact, it is never rolled back, and it reaches the server across restarts.
 */
export const readOutboxKind: OutboxKind<CloudRead> = {
  name: READ,
  lane: readKey,
  merge(previous, next) {
    if (previous.kind !== 'main' || next.kind !== 'main')
      return previous.kind === 'thread' && next.kind === 'thread' && previous.seq > next.seq ? previous : next
    const a = previous.mentions, b = next.mentions
    const mentions = a && b && a.seat === b.seat
      ? { seat: a.seat, more: a.more || b.more, items: [...new Map([...a.items, ...b.items].map(i => [i.id, i])).values()] }
      : b ?? a
    const seq = (previous.seq ?? -1) > (next.seq ?? -1) ? previous.seq : next.seq
    return { ...next, seq, ...(mentions && { mentions }) }
  },
  async send({ payload: target }, signal) {
    if (target.kind === 'receipt') {
      // 服务端对「消息还看不到」是 no-op,不抛;抛出来的都是真错误。
      const { error } = await chatDb.rpc('mark_message_read', { p_chat_id: target.chatId, p_message_id: target.messageId, p_agent_user_id: target.readerUserId })
      if (error) throw new Error(error.message, { cause: error })
      return
    }
    const streamId = target.kind === 'thread' ? `thread:${target.chatId}:${target.rootId}` : `main:${target.chatId}`
    if (target.kind === 'main' && target.mentions) {
      const batch = target.mentions
      for (let i = 0; i < batch.items.length; i += 100) {
        signal.throwIfAborted()
        await markStreamRead(target.chatId, streamId, i ? null : target.seq, null, { ...batch, items: batch.items.slice(i, i + 100) })
      }
    } else await markStreamRead(target.chatId, streamId, target.seq, target.kind === 'thread' ? target.rootId : null)
  },
}

// A visibility report can advance the main watermark and see exact mentions together.
// Fold that synchronous turn before the drainer gets the first write, with the same merge as replay.
type Turn = { payload: CloudRead; done: Promise<OutboxItem> }
const turn = new Map<string, Turn>()
function enqueueMain(box: ReturnType<typeof outbox>, target: Extract<CloudRead, { kind: 'main' }>) {
  const owner = box.accountId()
  if (target.viewer && owner !== target.viewer) throw new Error('Mention reader changed')
  const id = readKey(target)
  const key = JSON.stringify([owner, id])
  const pending = turn.get(key)
  if (pending) { pending.payload = readOutboxKind.merge!(pending.payload, target); return pending.done }
  const batch: Turn = { payload: target, done: Promise.resolve().then(() => {
    turn.delete(key)
    if (owner !== box.accountId()) throw new Error('Reader changed')
    return box.enqueue(READ, batch.payload, { id })
  }) }
  turn.set(key, batch)
  return batch.done
}

/** Durable once enqueued; `answered`: also wait for the server's first answer (rejects if it failed; the write keeps retrying). */
export async function enqueueRead(target: CloudRead, answered = false): Promise<void> {
  const box = outbox()
  ensureKind(box, readOutboxKind)
  const item = await (target.kind === 'main' ? enqueueMain(box, target) : box.enqueue(READ, target, { id: readKey(target) }))
  if (answered) await box.answered(item.id)
}

export async function pendingMentions(viewer: string, chatId: string) {
  const box = outbox()
  if (await box.loaded() !== viewer) return
  return box.get<{ mentions?: MentionBatch }>('read:main:' + chatId)?.payload.mentions
}

async function markStreamRead(chatId: string, streamId: string, seq: ChatSeq | null, threadRootId: string | null, mentions?: MentionBatch): Promise<void> {
  const { data, error } = await chatDb.rpc('mark_stream_read', { p_chat_id: chatId, p_stream_id: streamId, p_seq: seq, p_thread_root_id: threadRootId, ...(mentions && { p_mentions: mentions }) })
  if (error) throw new Error(error.message, { cause: error })
  const row = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | null
  if (!row || row.stream_id !== streamId) throw new Error(`mark_stream_read returned no state for ${streamId}`)
}
