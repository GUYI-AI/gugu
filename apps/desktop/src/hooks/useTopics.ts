// @@@5856 一条线上长出来的话题清单 —— product spec。
//
// 只有一个数据源:topicService.listTopicsOfChat。锚点卡(挂在来源消息底下)和顶栏话题面板
// 共用这一份,❌ 不许各拉各的 —— 两份就会出现「锚点卡说 3 条、面板说 2 条」。
//
// 可见继承来源、参与靠说话:这个 hook 只负责把服务端算好的 is_participant 端上来,
// ❌ 不在客户端二次判断谁看得见谁被通知(那归 RLS 与数据库触发器,客户端再判一遍就是第二个属主)。
import { useCallback, useMemo } from 'react'
import { replica, useReplica } from '../lib/replica'
import type { ChatItem, TopicSummary } from '@gugu/core/shared/types/chat'
import { topicService } from '../lib/topics'
import { rendererLogger } from '../lib/log'
import { ingestMessages } from '../lib/messageIngest'
import { subscribeTopicLineChanges } from '../lib/topicLineChanges'
import { readChatSummary } from '../lib/chatSummariesBridge'

const topicsLog = rendererLogger('chat/topics')


interface UseTopicsOfChatResult {
  /** null until read (`loading`). */
  topics: TopicSummary[] | null
  /** 锚点卡按来源消息分组:一条来源消息可能长出多条话题,所以值是数组而非单条。null = 还没读到(哪条消息下都不画锚点卡)。 */
  bySourceMessageId: Map<string, TopicSummary[]> | null
  loading: boolean
  error: string | null
  /** 开完一条话题后调它,让来源消息底下的锚点卡当场长出来。 */
  reload: () => void
}

/**
 * 单层不嵌套的守卫做成一个纯函数,而不是藏在 hook 里 —— hook 只拿得到一个 id,判断不出
 * 这条会话是不是话题本身。调用点 `useTopicsOfChat(topicsSourceChatId(activeChat))` 即可:
 * 话题上不再开话题(product spec「必须有来源」),所以话题会话直接给 null、不发请求。
 */
export function topicsSourceChatId(chat: Pick<ChatItem, 'id' | 'kind'> | null | undefined): string | null {
  if (!chat) return null
  if (chat.kind === 'topic') return null
  return chat.id
}

/**
 * Read the topics of a line (all of them, or the one asked) and tell the message store what the answer says: which
 * topics are under this line, and that a watched topic left out is gone (@@@watcher-topics). A failed read tells it
 * nothing. My seat in a topic is the chat projection's to say, not this list's.
 */
async function readTopics(userId: string | null, sourceChatId: string, topicChatId?: string) {
  const rows = await topicService.listTopicsOfChat(sourceChatId, topicChatId)
  // The facts go into the message store's write queue (later page writes follow them there); the list never waits on disk.
  const record = () => {
    if (userId) void ingestMessages(userId, { writes: [{ type: 'topicList', sourceChatId, topics: rows.map(topic => topic.chat_id),
      asked: topicChatId ?? null }] }).catch(error => topicsLog.error({ error, sourceChatId }, 'record topic access facts failed'))
  }
  return { rows, record }
}

const lastActivity = (topic: TopicSummary) => (topic.last_message_at ? Date.parse(topic.last_message_at) : -Infinity)

/** One topic's fresh summary in the list; absent means it is gone (archived, or no longer visible). */
function withTopic(topics: TopicSummary[], topicChatId: string, row: TopicSummary | undefined): TopicSummary[] {
  const rest = topics.filter((topic) => topic.chat_id !== topicChatId)
  if (!row) return rest.length === topics.length ? topics : rest
  // The server's order: latest activity first. Array sort is stable, so the fresh row leads its ties.
  return [row, ...rest].sort((a, b) => lastActivity(b) - lastActivity(a))
}

/** A line's topics by the message each grew from: what the anchor cards under the messages draw. A topic without a
 *  source grew from none: no card; its opening line in the line says it was opened. */
export function topicsBySourceMessage(topics: readonly TopicSummary[]): Map<string, TopicSummary[]> {
  const index = new Map<string, TopicSummary[]>()
  for (const topic of topics) {
    if (topic.source_message_id === null) continue
    const bucket = index.get(topic.source_message_id)
    if (bucket) bucket.push(topic)
    else index.set(topic.source_message_id, [topic])
  }
  return index
}

/** The last whole read of each line: an answer asked before it knows nothing of the topics made since. */
const wholeReads = new Map<string, number>()

/**
 * The topics of a line (account replica). Each read records their access facts locally, as of the local revision
 * before the read. fail loud:话题列不出来就说列不出来,❌ 不许静默当成「这条线上没有话题」—— 那会让来源消息底下的锚点卡
 * 凭空消失,用户以为话题被删了。
 */
export const topicsOfChat = replica({
  name: 'topicsOfChat',
  scope: 'account',
  watch: { group: (sourceChatId: string) => sourceChatId, start: followTopics, shareDuringCommit: true },
  // Only a group has a head channel; nothing tells of the topics of another line.
  toldBy: (sourceChatId: string) => (readChatSummary(sourceChatId)?.kind === 'group' ? 'head' : undefined),
  read: async (owner: string, sourceChatId: string): Promise<TopicSummary[]> => {
    const key = `${owner}:${sourceChatId}`, read = (wholeReads.get(key) ?? 0) + 1
    wholeReads.set(key, read)
    const { rows, record } = await readTopics(owner, sourceChatId)
    if (wholeReads.get(key) === read) record()
    return rows
  },
})

// A group, its open topic and the topic picker can all show the same list. Count each head once across them.
function followTopics(userId: string, sourceChatId: string): () => void {
  const reload = () => { void topicsOfChat.refresh(sourceChatId) }
  let active = true
  // A later read of the same topic supersedes an earlier one still in flight.
  const latest = new Map<string, number>()
  // Each message counts once, however often its head arrives (a channel re-delivers after a reconnect).
  const counted = new Set<string>()
  let reads = 0
  const refresh = async (topicChatId: string) => {
    const read = ++reads
    latest.set(topicChatId, read)
    const current = () => active && latest.get(topicChatId) === read
    // Bound before the awaits: a topic read for this account lands in it (❌ the next one's line).
    const entry = topicsOfChat.at(sourceChatId)
    try {
      const { rows, record } = await readTopics(userId, sourceChatId, topicChatId)
      if (!current()) return
      record()
      entry.set((shown) => shown ? withTopic(shown, topicChatId, rows[0]) : shown)
    } catch (err) {
      if (!current()) return
      // One topic could not be read: read the whole line again (I1).
      topicsLog.error({ error: err, sourceChatId, topicChatId }, 'read topic failed; reading the line again')
      reload()
    }
  }
  const unsubscribe = subscribeTopicLineChanges((viewerId, groupId, change) => {
    if (viewerId !== userId || groupId !== sourceChatId) return
    // The whole-line read still in flight may predate this change: read the line again instead.
    if (change.kind === 'all' || topicsOfChat.isFetching(sourceChatId)) { reload(); return }
    if (change.kind === 'row') { void refresh(change.topicId); return }
    if (counted.has(change.messageId)) return
    counted.add(change.messageId)
    topicsOfChat.at(sourceChatId).set((shown) => {
      const topic = shown?.find(item => item.chat_id === change.topicId)
      // A topic not on the list yet is read with its own row event.
      return shown && topic ? withTopic(shown, change.topicId, { ...topic, message_count: topic.message_count + 1,
        last_message_at: change.createdAt || topic.last_message_at }) : shown
    })
  })
  return () => {
    active = false
    unsubscribe()
  }
}

/**
 * A line's topics, read once when shown (list_topics_of_chat), then kept by the group's head channel (@@@topic-lines):
 * a new message in a topic moves its last message time and count; a topic that changed is read again alone; a gap in
 * the head channel reads the whole list again.
 */
export function useTopicsOfChat(sourceChatId: string | null): UseTopicsOfChatResult {
  // Keyed by the line: switching lines never hands out the previous line's topics, and a line seen before has its topics
  // on the first frame (#6519) while it is read again.
  const reading = useReplica(topicsOfChat, sourceChatId ? [sourceChatId] : null)
  // null until the line's topics are read: no anchor card and no topic list yet, ❌ an empty list that says「没有话题」.
  const topics = reading.state === 'value' ? reading.value : null
  const failure = reading.state === 'error' ? reading.error : reading.state === 'value' ? reading.error : null
  const loading = !!sourceChatId && reading.state === 'unknown'

  const reload = useCallback(() => { if (sourceChatId) void topicsOfChat.refresh(sourceChatId) }, [sourceChatId])

  const bySourceMessageId = useMemo(() => topics && topicsBySourceMessage(topics), [topics])

  return { topics, bySourceMessageId, loading, error: failure ? failure.message ?? String(failure) : null, reload }
}
