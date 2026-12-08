import { subscribePrivateUserEventBus, unsubscribePrivateUserEventBus } from '../realtimeChannel'
import { chatDb } from '../supabase'
import { readSignal, replica, useReplica } from '../replica'

export type StarMessage = { chat_id: string; seq: number; id: string }
const PAGE = 100
const beforeSeq = (seq: number) => Math.ceil(seq / PAGE) * PAGE + 1

// One listener per account and model. A resubscription repairs hints missed while disconnected.
export function watchMessageStars(refresh: () => void) {
  return {
    start(owner: string) {
      let subscribed = false
      const handle = subscribePrivateUserEventBus(owner, 'star_changed', refresh, {
        onSubscribed() {
          if (subscribed) refresh()
          subscribed = true
        },
      })
      return () => unsubscribePrivateUserEventBus(handle)
    },
  }
}

// At most PAGE messages have sequence numbers in this range. One read therefore covers every bubble in it,
// even if every message is starred. Keep recently viewed ranges when scrolling or switching chats.
const starRange = replica({
  name: 'messageStarRange',
  scope: 'account',
  fresh: Infinity,
  keep: 5 * 60_000,
  watch: watchMessageStars(() => { void starRange.refresh() }),
  refreshOnFocus: true,
  read: async (_owner, chatId: string, before: number): Promise<string[]> => {
    const { data, error } = await chatDb.rpc('message_search_as', { p_chat_id: chatId, p_query: '', p_before_seq: before,
      p_limit: PAGE, p_starred: true, p_with_topics: false }).select('id,seq').gt('seq', before - PAGE - 1).abortSignal(readSignal())
    if (error) throw new Error(error.message)
    return (data as { id: string }[]).map(row => row.id)
  },
})

export function useMessageStarred(message?: StarMessage): boolean | null {
  const reading = useReplica(starRange, message && message.seq > 0 ? [message.chat_id, beforeSeq(message.seq)] : null)
  return message && reading.state === 'value' ? reading.value.includes(message.id) : null
}

const listeners = new Set<() => void>()

/** Hear that a star changed: a search that filters by stars reads again. */
export function subscribeStarChange(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export async function setMessageStar(message: StarMessage, starred: boolean): Promise<void> {
  const entry = starRange.at(message.chat_id, beforeSeq(message.seq))
  const { error } = await chatDb.rpc('message_star_set', { p_message_id: message.id, p_starred: starred })
  if (error) throw new Error(error.message)
  entry.set(ids => ids && (starred ? [...new Set([...ids, message.id])] : ids.filter(id => id !== message.id)))
  for (const listener of listeners) listener()
}
