import type { MessageItem } from '@gugu/core/shared/types/chat'

/** Facts already read by the chat projection or the shared topic list; never display-list differences. */
export interface ImChatAccess {
  chatId: string
  /** Existing account/projection cursor captured when the authoritative read began. */
  revision?: string
  sourceChatId?: string | null
  ownMember?: boolean
  membershipRevoked?: boolean
  archived?: boolean
  clearedAt?: string | null
  /** My view of the conversation's version (open_chat's view_v); a change drops its stored rows and coverage. */
  viewV?: number
}

export type ImMessageWrite =
  /** claimed: set by the store on the put of the revision that first delivered this message (its notification claim). */
  | { type: 'put'; message: MessageItem; claimed?: true }
  /** Overlay fields (receipts, reactions, blocks) applied to the stored row inside the write queue; absent row: nothing. */
  | { type: 'patch'; chatId: string; id: string; fields: Partial<MessageItem> }
  | { type: 'delete'; chatId: string; id: string }
  | { type: 'deleteChat'; chatId: string }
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
  /** Parsed directly from the server's revision page, in revision order. */
  revisions: { revision: string; writes: ImMessageWrite[] }[]
  throughRevision?: string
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
export interface MessageStore {
  ingest(accountId: string, batch: ImMessageBatch): Promise<ImMessageWrite[]>
  windows(accountId: string, chatIds: string[], limit: number): Promise<MessageItem[]>
  page(accountId: string, page: ImMessagePage): Promise<ImMessagePageResult>
  throughRevision(accountId: string): Promise<string | null>
  /** Every stored range of a chat, each stream's, with the event number it is as of; and the view version they are of. */
  coverage(accountId: string, chatId: string): Promise<ImMessageCoverage>
  clearAccount(accountId: string): Promise<void>
  /** Only where the platform indexes message text (the desktop's SQLite FTS). */
  search?(accountId: string, chatId: string, query: string, limit: number, fromUserId?: string): Promise<MessageItem[]>
}
