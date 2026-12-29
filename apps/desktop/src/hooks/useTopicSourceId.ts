import { topicSourceOf, useChatSummaries } from '../lib/chatSummariesBridge'
import { readableTopic } from '../lib/readableTopic'
import { useReplica, valueOf } from '../lib/replica'

/** The conversation `chatId` came from when it is a topic, joined or not; else null. A topic the reader has not joined has
 *  no summary (the list holds joined conversations), so its own record says. `read: false` uses that record only where
 *  the open conversation has read it, and asks for nothing. */
export function useTopicSourceId(chatId: string | null, { read }: { read?: boolean } = {}): string | null {
  const summaries = useChatSummaries()
  const topic = valueOf(useReplica(readableTopic, chatId && !summaries.has(chatId) ? [chatId] : null, { read }))
  return (chatId ? topicSourceOf(summaries, chatId) : null) ?? topic?.source_chat_id ?? null
}
