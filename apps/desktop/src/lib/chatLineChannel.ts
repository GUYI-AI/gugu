// @@@6470 「线」= 屏幕上正在显示的一条会话时间线(话题也是一条真的 chat)。线上的一切 —— 新消息、改动、删除、表情、送达/已读回执、
// 成员已读水位、成员进出 —— **只在这里**接一次:每条线交出同一个 ChatLine 端口,attachChatLine 订这条会话自己的频道
// chat:<id>(conversationChannel)并落地。端口字段全部必填,哪条线少接一个 sink 就编译不过。
import type { Dispatch, SetStateAction } from 'react'
import { announceLiveCalls, liveCallsOf } from './messages/liveCalls'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { advanceMemberReadSeq } from '@gugu/core/shared/ui/messageState'
import { upsertMessageById } from '@gugu/core/shared/ui/messageListModels'
import { chatService } from './chat'
import { UI_EVENTS } from './uiEvents'
import { rendererLogger } from './log'
import { markLatestThreadRead } from './chatUnreadLocator'
import { ingestMessages } from './messageIngest'
import { messageWindow } from './messageWindows'
import { subscribePrivateTopic, unsubscribePrivateTopic, type PrivateTopicHandle } from './realtimeChannel'
import { announceMessageGone } from './messageGone'
import { attachConversationChannel, channelMessageWrite, type NumberedEvent, type RoomKind } from './conversationChannel'
import { conversationEventsSince, refreshStoredRange, type OpenedConversation } from './conversationReads'
import type { TopicPort } from './listChannels'
import { userChannel } from './chatChannelNames'
import { announceRoomChange } from './roomChanges'
import { reconcileMemberReadSeqs } from '../store/chatRealtimeMutations'
import { watchRendererRevisionReconcile } from './accountRevisionReconcile'

const log = rendererLogger('chat/line')

/** 一条线的「对端读到哪了」水位表(per-OTHER-member last_read_seq)。容器见 hooks/the conversation owner。 */
type MemberReadSeqsStore = {
  /** 表现在属于哪条 chat(#1529:同会话单调 merge,换会话整体替换)。 */
  memberReadSeqsChatRef: { current: string | null }
  setMemberReadSeqs: Dispatch<SetStateAction<Record<string, number>>>
  /** 事件时刻读表的真值 —— 成员进出要问「这个人在不在分母里」,❌ 不能等下一次渲染。 */
  readMemberReadSeqs: () => Record<string, number>
}

type ChatLine = MemberReadSeqsStore & {
  userId: string
  chatId: string
  /** The thread this line shows (null = its main timeline); only that thread's replies reach the thread view. */
  threadRootId: () => string | null
  setThreadMessages: Dispatch<SetStateAction<MessageItem[]>>
  /** Main-stream messages that landed while the line is open (the read position may follow them). */
  noteCommittedMessages: (chatId: string, messages: readonly MessageItem[]) => void
  /** Paint what is stored, then open the conversation (open_chat); resolves with what it answered. */
  open: () => Promise<OpenedConversation>
  /** The line could not be kept current (a read failed, or a payload broke the contract). */
  failed: (error: unknown) => void
}

const privateTopics: TopicPort<PrivateTopicHandle> = { subscribe: subscribePrivateTopic, unsubscribe: unsubscribePrivateTopic }

export function attachChatLine(line: ChatLine, topics: TopicPort<unknown> = privateTopics as TopicPort<unknown>): () => void {
  const { chatId, userId } = line
  const readMembers = () => chatService.getOtherMembersReadSeqs(chatId, userId)
    .then(seqs => reconcileMemberReadSeqs(chatId, seqs, line))
  // The newest seq this line has had since it first opened: a call landing above it is new while the conversation is open
  // (@@@live-calls); an edit of an older message is not.
  let openedAt: number | null = null
  const channel = attachConversationChannel(chatId, userId, topics, {
    open: async () => {
      const opened = await line.open()
      openedAt ??= opened.latestSeq
      const others = Object.fromEntries(Object.entries(opened.reads).filter(([member]) => member !== userId))
      reconcileMemberReadSeqs(chatId, others, line)
      return opened
    },
    land: async span => {
      await land(line, span)
      if (openedAt === null) return
      const rows = span.events.flatMap(e => e.kind === 'message' ? [e.message] : [])
      const floor = openedAt
      announceLiveCalls(liveCallsOf(rows.filter(row => row.seq > floor), userId))
      openedAt = Math.max(floor, ...rows.map(row => row.seq))
    },
    eventsSince: ev => conversationEventsSince(userId, chatId, ev),
    read: (member, seq) => line.setMemberReadSeqs(prev => advanceMemberReadSeq(prev, member, seq)),
    room: (kind: RoomKind) => {
      // Who is in the conversation decides whose read rings count; every kind is read again by the surfaces showing it.
      if (kind === 'roster') void readMembers().catch((error: unknown) => log.error({ chatId, error: String(error) }, 'roster re-read failed'))
      announceRoomChange(userId, chatId, kind)
    },
    failed: line.failed,
    // Offline, the read could only fail; the network coming back wakes it again.
    wake: listener => watchRendererRevisionReconcile(() => { if (navigator.onLine) listener() }),
  })
  // My own view of this conversation changed (I hid messages for myself or cleared it, on any device): user: says row
  // without a seq. The open compares view_v and reads the conversation anew (@@@view-v). A row with a seq is a public
  // deletion, which the conversation's channel has carried already.
  const mine = topics.subscribe(userChannel(userId), 'row', (payload) => {
    const raw = payload as { chat_id?: unknown; seq?: unknown } | null
    if (raw?.chat_id === chatId && raw.seq === undefined) channel.reopen()
  }, { onSubscribed: () => undefined })
  const invalidateMembers = (event: Event) => {
    const id = (event as CustomEvent<{ id: string | null }>).detail.id
    if (id !== null && !(id in line.readMemberReadSeqs())) return
    void readMembers().catch(error => log.error({ error }, 'Member identity invalidation failed'))
  }
  window.addEventListener(UI_EVENTS.identityInvalidated, invalidateMembers)
  return () => { window.removeEventListener(UI_EVENTS.identityInvalidated, invalidateMembers); topics.unsubscribe(mine); channel.stop() }
}

/**
 * One gapless span of the conversation's events into the store; the shared window publication shows the main stream.
 * A thread's replies reach the open thread view; a whisper this reader holds a row of and that changed is read again
 * (its change came as `hidden`, the channel cannot carry it).
 */
async function land(line: ChatLine, span: { from: number; to: number; events: readonly NumberedEvent[] }): Promise<void> {
  const { chatId, userId } = line
  const messages = span.events.flatMap(event => event.kind === 'message' ? [event.message] : [])
  await ingestMessages(userId, { writes: messages.map(channelMessageWrite), revisions: [], channel: { chatId, from: span.from, to: span.to } })
  for (const message of messages) if (!message.message || message.message.retracted_at) announceMessageGone(chatId, message.seq)
  const root = line.threadRootId()
  const held = [...messageWindow(userId, chatId) ?? [], ...root ? messageWindow(userId, chatId, root) ?? [] : []]
  for (const event of span.events) {
    if (event.kind !== 'hidden') continue
    const row = held.find(message => message.seq === event.seq)
    if (row && (row.ev ?? 0) < event.ev) {
      await refreshStoredRange(userId, { chatId, threadRootId: row.thread_root_id ?? null, fromSeq: row.seq, toSeq: row.seq, ev: row.ev ?? 0 }, span.to)
    }
  }
  const main = messages.flatMap(message => message.message && !message.message.thread_root_id ? [message.message] : [])
  if (main.length) line.noteCommittedMessages(chatId, main)
  if (!root) return
  const replies = messages.filter(message => message.message ? message.message.thread_root_id === root : true)
  if (!replies.length) return
  line.setThreadMessages(prev => replies.reduce((rows, message) => message.message
    ? upsertMessageById(rows, message.message) : rows.filter(row => row.id !== message.id), prev))
  markLatestThreadRead(chatId, root, replies.flatMap(message => message.message ?? []))
}
