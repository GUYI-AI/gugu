// @@@6470 「线」= 屏幕上正在显示的一条会话时间线(话题也是一条真的 chat)。线上的一切 —— 新消息、改动、删除、表情、送达/已读回执、
// 成员已读水位、成员进出 —— **只在这里**接一次:每条线交出同一个 ChatLine 端口,attachChatLine 订这条会话自己的频道
// chat:<id>(conversationChannel)并落地。端口字段全部必填,哪条线少接一个 sink 就编译不过。
import type { Dispatch, SetStateAction } from 'react'
import { announceLiveCalls, liveCallsOf } from './messages/liveCalls'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { advanceMemberReadSeq } from '@gugu/core/shared/ui/messageState'
import { upsertMessageById } from '@gugu/core/shared/ui/messageListModels'
import { markLatestThreadRead } from './chatUnreadLocator'
import { ingestMessages } from './messageIngest'
import { messageWindow } from './messageWindows'
import * as channels from './connection'
import { requests } from './connection/clock'
import { link } from './connection/link'
import { announceMessageGone } from './messageGone'
import { attachConversationChannel, channelMessageWrite, type ConversationConnection, type NumberedEvent, type RoomKind } from './conversationChannel'
import { rosterVersion } from './rosterChanges'
import type { RosterSeat } from './sync/rosterSeats'
import { conversationEventsSince, refreshStoredRange, type OpenedConversation } from './conversationReads'
import { userChannel } from './chatChannelNames'
import { announceRoomChange, lineShown } from './roomChanges'

/** 一条线的「对端读到哪了」水位表(per-OTHER-member last_read_seq)。容器见 hooks/the conversation owner。 */
type MemberReadSeqsStore = {
  /** The members' reads; with `joins`, who the members are changes too (an open, a roster event) in the same step. */
  setMemberReadSeqs: (update: (prev: Record<string, number>) => Record<string, number>, joins?: (prev: Record<string, number>) => Record<string, number>) => void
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
  /** The account's store is open: what it knows of the room (its roster version) is there to ask. */
  ready?: () => Promise<unknown>
  /** The line could not be kept current (a read failed, or a payload broke the contract). */
  failed: (error: unknown) => void
  /** Its channel stands and everything before that is here (@@@current). */
  current: () => void
}

const connection: ConversationConnection = { ...channels, link, clock: requests }

/**
 * How far each other member has read, as an open says it: who sits in it, as of its answer. What came on the channel
 * while it was out is said again after it, in order (@@@roster-delta), so its answer replaces what was held.
 */
function takeReads(line: ChatLine, opened: OpenedConversation): void {
  const { [line.userId]: _mine, ...others } = opened.reads
  line.setMemberReadSeqs(() => others, () => opened.joins ?? {})
}

/**
 * A roster event's seats on the members: one who sits reads from where the event says (its value at that commit, so a
 * seat taken again does not keep the read of the one before), one who left is gone.
 */
function takeSeats(line: ChatLine, seats: readonly RosterSeat[], answer?: OpenedConversation): void {
  const moved = (prev: Record<string, number>, value: (seat: RosterSeat) => number | null | undefined) => {
    const next = { ...prev }
    for (const seat of seats) {
      const now = seat.user_id === line.userId || (seat.left && !answer) ? null : value(seat)
      if (now === null || now === undefined) delete next[seat.user_id]
      else next[seat.user_id] = now
    }
    return next
  }
  // Seats its answer covers are as the answer has them: what was said of them before (an older seat's read) is undone.
  if (answer) line.setMemberReadSeqs(prev => moved(prev, seat => answer.reads[seat.user_id]), prev => moved(prev, seat => answer.joins?.[seat.user_id]))
  else line.setMemberReadSeqs(prev => moved(prev, seat => seat.last_read_seq), prev => moved(prev, seat => seat.joined_seq))
}

export function attachChatLine(line: ChatLine, at: ConversationConnection = connection): () => void {
  const { chatId, userId } = line
  const unshown = lineShown(userId, chatId)
  // The newest seq this line has had since it first opened: a call landing above it is new while the conversation is open
  // (@@@live-calls); an edit of an older message is not.
  let openedAt: number | null = null
  let answer: OpenedConversation | null = null
  // A read of someone not a member (yet, or any more) is not theirs to count.
  const read = (member: string, seq: number) => {
    if (Object.hasOwn(line.readMemberReadSeqs(), member)) line.setMemberReadSeqs(prev => advanceMemberReadSeq(prev, member, seq))
  }
  const channel = attachConversationChannel(chatId, userId, at, {
    open: async roster => {
      const opened = await line.open()
      openedAt ??= opened.latestSeq
      if (opened.room.roster < roster) return opened // from before a roster already heard: its reads are not who sits now
      takeReads(line, opened)
      answer = opened
      // The version it is as of: who shows the roster reads it unless it holds that version.
      announceRoomChange(userId, chatId, 'roster', opened.room.roster)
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
    floor: () => rosterVersion(userId, chatId),
    ready: line.ready,
    read,
    room: (kind: RoomKind, v: number, seats?: readonly RosterSeat[], covered?: true) => {
      // Who sits in it decides whose read rings count (@@@roster-delta): its seats change them now; without them the
      // conversation is being opened again, and what comes waits for that answer (the channel keeps it in order).
      if (seats) takeSeats(line, seats, covered && answer ? answer : undefined)
      if (!covered) announceRoomChange(userId, chatId, kind, v, seats)
    },
    failed: line.failed,
    current: line.current,
  })
  // My own view of this conversation changed (I hid messages for myself or cleared it, on any device): user: says row
  // without a seq. The open compares view_v and reads the conversation anew (@@@view-v). A row with a seq is a public
  // deletion, which the conversation's channel has carried already.
  const stopMine = at.listen(userChannel(userId), 'row', (payload) => {
    const raw = payload as { chat_id?: unknown; seq?: unknown } | null
    if (raw?.chat_id === chatId && raw.seq === undefined) channel.reopen()
  })
  return () => { stopMine(); channel.stop(); unshown() }
}

/**
 * One gapless span of the conversation's events into the store; the shared window publication shows the main stream.
 * A thread's replies reach the open thread view; a whisper this reader holds a row of and that changed is read again
 * (its change came as `hidden`, the channel cannot carry it).
 */
async function land(line: ChatLine, span: { from: number; to: number; events: readonly NumberedEvent[] }): Promise<void> {
  const { chatId, userId } = line
  const messages = span.events.flatMap(event => event.kind === 'message' ? [event.message] : [])
  await ingestMessages(userId, { writes: messages.map(channelMessageWrite), channel: { chatId, from: span.from, to: span.to } })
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
