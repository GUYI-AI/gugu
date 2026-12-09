import type { MessageItem } from '@gugu/core/shared/types/chat'

/** Facts already read by the chat projection or the shared topic list; never display-list differences. */
export interface ImChatAccess {
  chatId: string
  /** The projection cell's stamp the fact is as of; a fact without one is as of its own arrival. */
  revision?: string
  sourceChatId?: string | null
  /** My seat: written only by the chat projection, from my membership cell. */
  ownMember?: boolean
  /** My view of the conversation's version (open_chat's view_v); a change drops its stored rows and coverage. */
  viewV?: number
}

export type ImMessageWrite =
  | { type: 'put'; message: MessageItem }
  /** Overlay fields (receipts, reactions, blocks) applied to the stored row inside the write queue; absent row: nothing. */
  | { type: 'patch'; chatId: string; id: string; fields: Partial<MessageItem> }
  | { type: 'delete'; chatId: string; id: string }
  /** What the store applied when a conversation's history went (never an input): its windows drop the chat. */
  | { type: 'deleteChat'; chatId: string }
  /**
   * A group's topics as its topic list answered them (@@@watcher-topics): every topic (`asked` null) or the one asked.
   * A topic of that group I watch without a seat, and the answer leaves out, is gone: its history goes.
   */
  | { type: 'topicList'; sourceChatId: string; topics: string[]; asked: string | null }
  | { type: 'chatAccess'; access: ImChatAccess }
  | { type: 'truncateRange'; chatId: string }
  /** Which of my agents sent a message: kept by message id apart from the shared row, folded onto it when read. */
  | { type: 'agentSender'; chatId: string; id: string; agent_sender: NonNullable<MessageItem['agent_sender']> }

export interface ImMessageRange {
  chatId: string
  threadRootId?: string | null
  fromSeq: number
  toSeq: number
  /** The conversation's event number the rows were read at: a row in the range changed after it has a higher ev. */
  ev: number
}

export interface ImMessageCoverage { viewV: number | null; ranges: ImMessageRange[] }

export interface ImMessageBatch {
  writes: ImMessageWrite[]
  ranges?: ImMessageRange[]
  /**
   * Spans a read confirmed as of its event number (open_chat or changed_in answered what changed in them since their
   * own): each stored range inside one is as of that number now, if it was older.
   */
  verified?: ImMessageRange[]
  /**
   * The batch is the conversation's own events from just after `from` through `to`, without a gap (its channel, or
   * events_since): ranges read at `from` are now as of `to`, and each message continues its stream's covered tail.
   */
  channel?: { chatId: string; from: number; to: number }
}

export interface ImMessagePage {
  chatId?: string
  /** Bounded canonical-row reads for server overlay patches, never rows from the view cache. */
  ids?: string[]
  threadRootId?: string | null
  beforeSeq?: number
  afterSeq?: number
  limit: number
}

export interface ImMessagePageResult {
  rows: MessageItem[]
  /** An incomplete range must be read from the network, even when older local rows exist. */
  covered: boolean
  /** Covered rows are as of this event number; the reader asks changed_in for what changed after it. */
  ev: number | null
}

/** The local host owns these rows even when the workbench is connected to another machine. */
export type MessageKey = Pick<MessageItem, 'id' | 'chat_id'>

export interface MessageStore {
  hiddenIds(accountId: string, messages: readonly MessageKey[]): Promise<string[]>
  ingest(accountId: string, batch: ImMessageBatch): Promise<ImMessageWrite[]>
  windows(accountId: string, chatIds: string[], limit: number): Promise<MessageItem[]>
  page(accountId: string, page: ImMessagePage): Promise<ImMessagePageResult>
  /** Every stored range of a chat, each stream's, with the event number it is as of; and the view version they are of. */
  coverage(accountId: string, chatId: string): Promise<ImMessageCoverage>
  clearAccount(accountId: string): Promise<void>
}
