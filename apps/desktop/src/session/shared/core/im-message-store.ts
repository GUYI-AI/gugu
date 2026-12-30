import { requireMessagePageLimit as requireLimit } from './im-message-page-limit';
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { mergeMessageState } from '@gugu/core/shared/ui/messageState'
import type { ImChatAccess, ImMessageBatch, ImMessageCoverage, ImMessagePage, ImMessagePageResult, ImMessageRange, ImMessageWrite, MessageKey } from './im-messages'

// @@@client-state-model - one IM message storage contract. Every rule about which rows exist, which sequence
// ranges are verified contiguous and how a stored row merges with an arrival lives here, once. A platform supplies
// only an adapter that reads and writes one account's rows synchronously: the desktop's session SQLite, the phone's
// in-memory rows backed by IndexedDB. ❌ Put a storage rule in an adapter.

export type ChatAccessRow = {
  chatId: string
  sourceChatId: string | null
  /** My own view of the conversation's version (open_chat's view_v) the stored rows were read at; null: none yet. */
  viewV: number | null
}

/** Rows fromSeq..toSeq are all present and as of the conversation's event number `ev` (@@@range-ev). */
export type AgentSender = NonNullable<MessageItem['agent_sender']>

export type SeqRange = { fromSeq: number; toSeq: number; ev: number }

/** One account's storage. Every method is synchronous; `transaction` makes a batch all-or-nothing. */
export interface MessageStoreAdapter {
  transaction<T>(body: () => T): T
  row(id: string): { message: MessageItem } | undefined
  /** Returns the row as stored (renderer-only fields dropped). */
  putRow(message: MessageItem): MessageItem
  /** Without ids: every row of the chat. */
  deleteRows(chatId: string, ids?: readonly string[]): void
  /** Which of my agents sent each message, by message id (@@@mine-overlay); an id without one is absent. */
  overlays(ids: readonly string[]): Map<string, AgentSender>
  putOverlay(chatId: string, messageId: string, agentSender: AgentSender): void
  /** Without ids: every overlay of the chat. */
  deleteOverlays(chatId: string, ids?: readonly string[]): void
  /** Main stream when root is null; a thread is its replies plus the root row. Rows in query order. */
  stream(chatId: string, root: string | null, after: number, before: number, limit: number, newer: boolean): MessageItem[]
  /** Newest `limit` main-stream rows of each chat, ordered by chat then seq. */
  latest(chatIds: readonly string[], limit: number): MessageItem[]
  rows(ids: readonly string[]): MessageItem[]
  createdAt(chatId: string): { id: string; createdAt: string }[]
  /** root '' is the main stream. */
  ranges(chatId: string, root: string): SeqRange[]
  /** The streams of a chat that hold ranges ('' is the main stream). */
  rangeRoots(chatId: string): string[]
  setRanges(chatId: string, root: string, ranges: readonly SeqRange[]): void
  dropRanges(chatId: string): void
  /** messageId '' is the conversation departure, which also hides every message of the chat. */
  tombstoned(chatId: string, messageId: string): boolean
  tombstone(chatId: string, messageId: string): void
  clearDeparture(chatId: string): void
  access(chatId: string): ChatAccessRow | undefined
  putAccess(row: ChatAccessRow): void
  accessChildren(sourceChatId: string): ChatAccessRow[]
  clear(): void
}

export function requireId(id: string): void {
  if (typeof id !== 'string' || !id.trim()) throw new Error('Persistent messages require a scoped identity')
}

/** What every platform stores: no renderer-only fields, and no absent (undefined) fields, as a JSON row has none. */
function storedForm(message: MessageItem): MessageItem {
  const value = { ...message } as Record<string, unknown>
  for (const key of Object.keys(value)) if (key.startsWith('local_send_') || value[key] === undefined) delete value[key]
  return value as unknown as MessageItem
}

/**
 * `retain`: how many newest rows of each main stream the store keeps (null: all of them). Older rows and their coverage
 * leave together, so a read below the kept rows is not covered and goes to the server.
 */
export function messageStoreOperations(store: MessageStoreAdapter, retain: number | null = null) {
  const departed = (chatId: string) => store.tombstoned(chatId, '')
  const dropRows = (chatId: string, ids?: readonly string[]) => {
    store.deleteRows(chatId, ids)
    store.deleteOverlays(chatId, ids)
  }
  /**
   * @@@mine-overlay - which of my agents sent a message is mine alone: the row every reader shares never holds it. It
   * lives by message id, may arrive before the row (the sender's `sent` and the conversation's `message` race), and is
   * folded onto the row whenever a row leaves the store.
   */
  const folded = (rows: MessageItem[]): MessageItem[] => {
    if (!rows.length) return rows
    const found = store.overlays(rows.map(row => row.id))
    return found.size ? rows.map(row => found.has(row.id) ? { ...row, agent_sender: found.get(row.id)! } : row) : rows
  }

  function trim(chatId: string): void {
    const kept = store.latest([chatId], retain!)
    if (kept.length < retain!) return
    const oldest = kept[0]!.seq
    const older = store.stream(chatId, null, 0, oldest, Number.MAX_SAFE_INTEGER, false)
    if (older.length) dropRows(chatId, older.map(row => row.id))
    const ranges = store.ranges(chatId, '')
    if (ranges.some(range => range.fromSeq < oldest)) {
      store.setRanges(chatId, '', ranges.filter(range => range.toSeq >= oldest).map(range => ({ ...range, fromSeq: Math.max(range.fromSeq, oldest) })))
    }
  }

  /**
   * @@@range-ev - a range is as of the event number its rows were read at. Two ranges that meet become one as of the
   * older number: whatever changed after it in either part is above it, so changed_in from there still finds it.
   */
  function cover(range: ImMessageRange): void {
    requireId(range.chatId)
    if (!Number.isSafeInteger(range.fromSeq) || !Number.isSafeInteger(range.toSeq)
      || range.fromSeq < 1 || range.toSeq < range.fromSeq) throw new Error('Invalid message coverage range')
    if (!Number.isSafeInteger(range.ev) || range.ev < 0) throw new Error('Invalid message coverage event number')
    if (departed(range.chatId)) return
    const root = range.threadRootId ?? ''
    let from = range.fromSeq
    let to = range.toSeq
    let ev = range.ev
    const kept: SeqRange[] = []
    for (const existing of store.ranges(range.chatId, root)) {
      if (existing.fromSeq <= to + 1 && existing.toSeq >= from - 1) {
        from = Math.min(from, existing.fromSeq)
        to = Math.max(to, existing.toSeq)
        ev = Math.min(ev, existing.ev)
      } else kept.push(existing)
    }
    store.setRanges(range.chatId, root, [...kept, { fromSeq: from, toSeq: to, ev }].sort((a, b) => a.fromSeq - b.fromSeq))
  }

  /**
   * A message from its conversation's gapless events continues its stream's covered tail: every message written after
   * the tail was read took an ev, so none between the tail and this one is missing as of the tail's own number, even
   * where the sequence skips numbers other streams (thread replies) took.
   */
  function extend(message: MessageItem, ev: number): void {
    const ranges = store.ranges(message.chat_id, message.thread_root_id ?? '')
    const tail = ranges.length ? Math.max(...ranges.map(range => range.toSeq)) : null
    cover({ chatId: message.chat_id, threadRootId: message.thread_root_id,
      fromSeq: tail !== null && tail < message.seq ? tail + 1 : message.seq, toSeq: message.seq, ev })
  }

  /**
   * @@@hidden-reach - a `hidden` event is one of the conversation's gapless events too: it names a message (a whisper)
   * whose row the channel does not carry, and proves what a message event proves, that nothing up to its seq is missing
   * from the main stream. The covered tail reaches it. The row, for the two people it is between, comes on their own
   * channel, before or after: one already stored is in the window from now on, and is answered as applied so its window
   * is read again; one that comes later lands inside the range. A seq at or below the tail (a change of an older
   * whisper) proves nothing new.
   */
  function reach(chatId: string, seq: number, ev: number): ImMessageWrite[] {
    if (!Number.isSafeInteger(seq) || seq < 1) throw new Error('Invalid hidden message sequence')
    const ranges = store.ranges(chatId, '')
    const tail = Math.max(0, ...ranges.map(range => range.toSeq))
    if (!ranges.length || seq <= tail) return []
    cover({ chatId, fromSeq: tail + 1, toSeq: seq, ev })
    return folded(store.stream(chatId, null, tail, seq + 1, Number.MAX_SAFE_INTEGER, true)).map(message => ({ type: 'put', message }))
  }

  function updateRangeEvents(chatId: string, root: string, matches: (range: SeqRange) => boolean, ev: number): void {
    const ranges = store.ranges(chatId, root)
    if (ranges.some(matches)) store.setRanges(chatId, root, ranges.map(range => matches(range) ? { ...range, ev } : range))
  }

  /** What changed in this span since each range's own number was read and applied: the range is as of `span.ev`. */
  function verify(span: ImMessageRange): void {
    requireId(span.chatId)
    if (!Number.isSafeInteger(span.ev) || span.ev < 0) throw new Error('Invalid message coverage event number')
    updateRangeEvents(span.chatId, span.threadRootId ?? '',
      range => range.fromSeq >= span.fromSeq && range.toSeq <= span.toSeq && range.ev < span.ev, span.ev)
  }

  /** The conversation's events (from, to] all applied: what was as of `from` is now as of `to`. */
  function advance(channel: { chatId: string; from: number; to: number }): void {
    requireId(channel.chatId)
    if (!Number.isSafeInteger(channel.from) || !Number.isSafeInteger(channel.to) || channel.from < 0 || channel.to < channel.from) {
      throw new Error('Invalid conversation event span')
    }
    for (const root of store.rangeRoots(channel.chatId)) {
      updateRangeEvents(channel.chatId, root, range => range.ev === channel.from, channel.to)
    }
  }

  function put(message: MessageItem, ev?: number, sendConfirmation = false): ImMessageWrite[] {
    requireId(message.id)
    requireId(message.chat_id)
    if (!Number.isSafeInteger(message.seq)) throw new Error('Invalid message sequence')
    if (message.seq < 1 || store.tombstoned(message.chat_id, message.id)) return []
    const old = store.row(message.id)
    // A row that comes with my agent's name (a read of my own message) gives it to the overlay (@@@mine-overlay); so
    // does a row stored with it inline before overlays existed.
    const sender = message.agent_sender ?? old?.message.agent_sender
    if (sender) store.putOverlay(message.chat_id, message.id, sender)
    // A send can return its original row before it gets an event number. A later edit or retraction
    // may already be here by the time that reply reaches the write queue.
    if (sendConfirmation && old && message.ev === undefined && (old.message.ev !== undefined || old.message.edited_at || old.message.retracted_at)) {
      return [{ type: 'put', message: folded([old.message])[0]! }]
    }
    // Receipts only move forward and an arrival without overlays keeps the stored ones: the same merge as the view.
    const { agent_sender: _mine, ...body } = mergeMessageState(old?.message, message)
    const stored = store.putRow(storedForm({ ...body, agent_sender: null } as MessageItem))
    if (ev !== undefined) extend(stored, ev)
    return [{ type: 'put', message: folded([stored])[0]! }]
  }

  /** My agent sent this message (the sender's `sent`); its row may come before or after. */
  function agentSender(chatId: string, id: string, sender: AgentSender): ImMessageWrite[] {
    requireId(chatId)
    requireId(id)
    if (!sender || typeof sender.name !== 'string' || !sender.name) throw new Error('Invalid agent sender')
    if (store.tombstoned(chatId, id)) return []
    store.putOverlay(chatId, id, sender)
    const row = store.row(id)
    return row ? [{ type: 'put', message: folded([row.message])[0]! }] : []
  }

  /** Overlay facts land on the row already stored, inside the write queue: a body read earlier cannot come back. */
  function patch(id: string, fields: Partial<MessageItem>): ImMessageWrite[] {
    requireId(id)
    const old = store.row(id)
    if (!old) return []
    const stored = store.putRow(storedForm(mergeMessageState(old.message, { ...old.message, ...fields })))
    return [{ type: 'put', message: stored }]
  }

  function removeChat(chatId: string): ImMessageWrite {
    store.tombstone(chatId, '')
    dropRows(chatId)
    store.dropRanges(chatId)
    return { type: 'deleteChat', chatId }
  }

  /** Which group a topic is under, my view of a conversation, and whether I may still read it. */
  function applyAccess(access: ImChatAccess): ImMessageWrite[] {
    const { chatId, viewV } = access
    requireId(chatId)
    if (access.sourceChatId !== undefined) requireId(access.sourceChatId)
    if (viewV !== undefined && (!Number.isSafeInteger(viewV) || viewV < 0)) throw new Error('Invalid conversation view version')
    const old = store.access(chatId)
    store.putAccess({ chatId, sourceChatId: access.sourceChatId ?? old?.sourceChatId ?? null, viewV: viewV ?? old?.viewV ?? null })
    // The topics of a group I may not read go with it.
    if (access.unreadable) return [chatId, ...store.accessChildren(chatId).map(child => child.chatId)].map(removeChat)
    if (viewV === undefined) return []
    // The server answered for it, so I may read it, whatever was decided before.
    store.clearDeparture(chatId)
    // @@@view-v - my private view changed (I hid messages for myself) since the rows
    // were stored: they may show what I no longer see, so they and their coverage go, and the conversation opens anew.
    if (viewV === (old?.viewV ?? null)) return []
    const applied = store.createdAt(chatId).map((stored): ImMessageWrite => ({ type: 'delete', chatId, id: stored.id }))
    dropRows(chatId)
    store.dropRanges(chatId)
    return applied
  }

  /**
   * @@@watcher-topics — a group's topic list is the state of "the topics of my group": a topic it lists is under that
   * group and readable; one a whole answer leaves out (or the one asked, answered without it) is gone, and its history
   * goes. A topic deleted while I was away keeps its cached messages until that group's topic list is next read or its
   * head `row` names it; in that window no entry can open it (the list is the only entry).
   */
  function topicList(sourceChatId: string, topics: readonly string[], asked: string | null): ImMessageWrite[] {
    requireId(sourceChatId)
    topics.forEach(requireId)
    if (asked !== null) requireId(asked)
    if (asked !== null && topics.some(chatId => chatId !== asked)) throw new Error('A topic read answered another topic')
    for (const chatId of topics) {
      applyAccess({ chatId, sourceChatId })
      if (!departed(sourceChatId)) store.clearDeparture(chatId)
    }
    const known = store.accessChildren(sourceChatId).map(child => child.chatId)
    return missingTopics(known, topics, asked).filter(chatId => !departed(chatId)).map(removeChat)
  }

  function write(operation: ImMessageWrite, ev?: number): ImMessageWrite[] {
    if (operation.type === 'put') return put(operation.message, ev, operation.sendConfirmation)
    if (operation.type === 'patch') return patch(operation.id, operation.fields)
    if (operation.type === 'chatAccess') return applyAccess(operation.access)
    if (operation.type === 'topicList') return topicList(operation.sourceChatId, operation.topics, operation.asked)
    if (operation.type === 'agentSender') return agentSender(operation.chatId, operation.id, operation.agent_sender)
    requireId(operation.chatId)
    if (operation.type === 'truncateRange') {
      store.dropRanges(operation.chatId)
      return []
    }
    if (operation.type === 'delete') {
      requireId(operation.id)
      store.tombstone(operation.chatId, operation.id)
      dropRows(operation.chatId, [operation.id])
      return [operation]
    }
    throw new Error('deleteChat is what the store applied, not a write it takes')
  }

  // Another window may already have applied the same server view to a cold or outdated chat.
  // An actual departure or a different view still rejects the whole reply, including its coverage.
  function checkOpening({ openedFrom: base, writes }: ImMessageBatch): void {
    if (!base) return
    const { chatId, viewV } = base
    const left = departed(chatId)
    if (left === !!base.departed) {
      const current = store.access(chatId)?.viewV ?? null
      if (current === viewV) return
      const first = writes[0]
      if (!left && first?.type === 'chatAccess' && first.access.chatId === chatId && first.access.viewV === current) return
    }
    throw new Error('Conversation access changed while opening')
  }

  function ingest(batch: ImMessageBatch): ImMessageWrite[] {
    return store.transaction(() => {
      checkOpening(batch)
      const applied: ImMessageWrite[] = []
      const channel = batch.channel
      if (channel) {
        advance(channel)
        for (const operation of batch.writes) {
          if (writtenChat(operation) !== channel.chatId) {
            throw new Error('A conversation\'s events write only that conversation')
          }
        }
      }
      for (const operation of batch.writes) applied.push(...write(operation, channel?.to))
      if (channel?.hidden !== undefined) applied.push(...reach(channel.chatId, channel.hidden, channel.to))
      for (const span of batch.verified ?? []) verify(span)
      for (const range of batch.ranges ?? []) cover(range)
      if (retain !== null) {
        for (const chatId of new Set(applied.flatMap(write => write.type === 'put' && !write.message.thread_root_id ? [write.message.chat_id] : []))) trim(chatId)
      }
      return applied
    })
  }

  function page(options: ImMessagePage): ImMessagePageResult {
    requireLimit(options.limit)
    if (options.ids) {
      if (!options.ids.length || options.ids.length > 500) throw new Error('Invalid local message id page')
      options.ids.forEach(requireId)
      return { rows: folded(store.rows(options.ids).sort((a, b) => a.seq - b.seq)), covered: false, ev: null }
    }
    requireId(options.chatId!)
    const before = options.beforeSeq ?? Number.MAX_SAFE_INTEGER
    const after = options.afterSeq ?? 0
    if (!Number.isSafeInteger(before) || before < 1 || !Number.isSafeInteger(after) || after < 0) {
      throw new Error('Invalid persistent message cursor')
    }
    const newer = options.afterSeq !== undefined
    const rows = store.stream(options.chatId!, options.threadRootId ?? null, after, before, options.limit, newer)
    if (!newer) rows.reverse()
    const bottom = rows[0]?.seq ?? 1
    const top = rows[rows.length - 1]?.seq ?? after
    const low = newer ? after + 1 : bottom
    const high = newer ? top : before - 1
    const ranges = store.ranges(options.chatId!, options.threadRootId ?? '')
    const range = ranges.find(range => range.fromSeq <= low && range.toSeq >= high)
    // A short page reaches the stream's start (older) or, newer, the end of its newest stored range: as far as anything is
    // stored. Whether that end is the conversation's tail is the reader's call, by the number it holds (@@@range-ev).
    const reachesEnd = !!range && (newer ? ranges.every(other => other.fromSeq <= range.fromSeq) : range.fromSeq === 1)
    const covered = !!range && (rows.length === options.limit || reachesEnd)
    return { rows: folded(rows), covered, ev: covered ? range.ev : null }
  }

  return {
    ingest,
    page,
    hiddenIds(messages: readonly MessageKey[]): string[] {
      return messages.filter(row => store.tombstoned(row.chat_id, row.id)).map(row => row.id)
    },
    windows(chatIds: readonly string[], limit: number): MessageItem[] {
      requireLimit(limit)
      chatIds.forEach(requireId)
      // @@@contiguous-window - a window is the newest covered range: an older range, or a row stored with no range
      // around it (a jump's single read, a copy of a whisper that came before the conversation was read), is
      // history with a hole between, and shown with the tail it would read as joined (no older page asked across the
      // hole, a stop in it placed by the rows around it). Above the range only my own sends: a confirmed send is stored
      // before its event covers it. A conversation with no range has no hole to leave out: its rows are what it has.
      const tail = new Map(chatIds.map(chatId => [chatId, store.ranges(chatId, '').reduce<SeqRange | null>((top, range) =>
        !top || range.toSeq > top.toSeq ? range : top, null)]))
      return folded(store.latest(chatIds, limit).filter((row) => {
        const range = tail.get(row.chat_id)
        return !range || (row.seq > range.toSeq ? !!row.is_mine : row.seq >= range.fromSeq)
      }))
    },
    coverage(chatId: string): ImMessageCoverage {
      requireId(chatId)
      return { viewV: store.access(chatId)?.viewV ?? null, ...(departed(chatId) ? { departed: true as const } : {}), ranges: store.rangeRoots(chatId).sort().flatMap(root => store.ranges(chatId, root)
        .map(range => ({ chatId, threadRootId: root || null, fromSeq: range.fromSeq, toSeq: range.toSeq, ev: range.ev }))) }
    },
    clear: () => store.transaction(() => store.clear()),
  }
}

function writtenChat(write: ImMessageWrite): string {
  return write.type === 'put' ? write.message.chat_id : write.type === 'chatAccess' ? write.access.chatId
    : write.type === 'topicList' ? write.sourceChatId : write.chatId
}

// A partial reply can remove only the requested topic. Plan and apply the same removals.
function missingTopics(known: readonly string[], topics: readonly string[], asked: string | null): string[] {
  const listed = new Set(topics)
  return known.filter(id => (asked === null || asked === id) && !listed.has(id))
}

function chatsOfWrites(writes: ImMessageBatch['writes'], children: (chatId: string) => readonly string[]): Set<string> {
  const chats = new Set<string>()
  for (const write of writes) {
    const id = writtenChat(write)
    chats.add(id)
    if (write.type === 'chatAccess' && write.access.sourceChatId) chats.add(write.access.sourceChatId)
    if (write.type === 'topicList') {
      // A listed topic only needs its access row and departure key. A later write
      // in the same batch can drop a topic that this write has just linked.
      if (writes.length > 1) for (const topic of write.topics) chats.add(topic)
      for (const child of missingTopics(children(id), write.topics, write.asked)) chats.add(child)
    }
    if (write.type === 'chatAccess' && write.access.unreadable) {
      for (const child of children(id)) chats.add(child)
    }
  }
  return chats
}

/**
 * Load the histories the synchronous merge may touch. Only a departure or a topic list
 * can remove child histories. Opening a readable group changes only its own view.
 */
export function chatsOfBatch(batch: ImMessageBatch, children: (chatId: string) => readonly string[],
  source: (chatId: string) => string | null): Set<string> {
  const chats = chatsOfWrites(batch.writes, children)
  for (const range of [...batch.ranges ?? [], ...batch.verified ?? []]) chats.add(range.chatId)
  if (batch.channel) chats.add(batch.channel.chatId)
  if (batch.openedFrom) chats.add(batch.openedFrom.chatId)
  for (const chatId of [...chats]) { const parent = source(chatId); if (parent) chats.add(parent) }
  return chats
}
