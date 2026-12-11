/**
 * @@@list-channels — the channels that keep my list rows current (delivery contract v0.9 §3): my own `user:<me>` and
 * the head channel `chat:<group>:head` of every group in my list. This module reads their payloads into list-line
 * events and keeps the subscriptions; the projection applies the events (chatProjection `applyChannel`).
 *
 * What each event means for a line:
 * - head channel `head`: a public message in the group or one of its topics (`topic_id`): news, with the preview,
 *   as of its `head_seq`. `row`: that line's shared half as of its `head_seq` (`line`), or, with none, re-read that
 *   line. Both first check the group's head_seq for a gap.
 * - `user:` `call`: a message calling me, with the preview (a direct conversation takes it; a group's comes from its
 *   head). Every call is also news (listRowAttention). `head` (no head_seq): a direct conversation's new message that does not call me. `sent`: my agent's message
 *   for me; a whisper I sent changes no list row. `self`: my seat from any device (read, pin, mute, activity). `list`, `row`:
 *   my whole row (`row`), or, with none, re-read that line or drop it. `self`, `list` and `row` are as of my seat's
 *   `list_v` (@@@list-v).
 * The channels carry changes only. What the rows are now comes from reading my whole list (chatProjection
 * @@@back-read), not from each channel when it stands.
 */
import type { MessageArrival } from '@gugu/core/shared/ui/notificationModels'
import { headChannel, userChannel } from './chatChannelNames'
import { rendererLogger } from './log'

const log = rendererLogger('chat/list-channels')

type Preview = Record<string, unknown>

export type LineEvent =
  /** A public message in this conversation: `order` is the channel number it is as of (head_seq, or the seq). */
  | { kind: 'news'; chat_id: string; order: number; seq: number; message_id: string; mine: boolean; calls_me: boolean; preview: Preview
    /** The group whose topic this is (a head with topic_id). */
    topic_of?: string }
  /** A message that calls me; `explicit` unless its reason is peer (any message of a direct conversation's other side). */
  | { kind: 'call'; chat_id: string; seq: number; message_id: string; explicit: boolean; preview: Preview }
  /** My agent's message for me (not a whisper). A group's head channel carries it too; a direct conversation only this. */
  | { kind: 'sent'; chat_id: string; seq: number; message_id: string; preview: Preview | null }
  /** My read position in this conversation. */
  | { kind: 'read'; chat_id: string; last_read_seq: number; version: number; list_v: string }
  /**
   * My seat changed (from any of my devices): pin or mute at the seat's `settings_version` (a read moves only its
   * `version`); my activity in a native conversation at its own revision.
   */
  | { kind: 'seat'; chat_id: string; list_v: string; settings_version?: number; is_pinned?: boolean; notification_level?: string
    activity?: { at: string | null; revision: string } }
  /** My whole list row as my_list gives it, with its people: written as a read of it would be, nothing read. */
  | { kind: 'row'; chat_id: string; list_v: string; row: Record<string, unknown>; people: readonly unknown[] }
  /** A group's or topic's shared half as of `head_seq`: written into a line I hold, keeping what is mine (§1). */
  | { kind: 'line'; chat_id: string; head_seq: number; line: Record<string, unknown>; topic_of?: string }
  /** An event numbered `head_seq` on this group's head channel; one past the last seen re-reads the group's lines. */
  | { kind: 'head_gap'; group_id: string; head_seq: number }
  /**
   * Re-read these lines; `seq`: what changed is that one message (deleted or recalled), so a row past it may skip.
   * `refused`: an event about them was outside the contract (@@@refused-event): their rosters, if held, are read too.
   * `list_v`: my channel's, about one conversation.
   */
  | { kind: 'reread'; chat_ids: readonly string[]; seq?: number; topic_of?: string; refused?: true; list_v?: string }
  /** This conversation left my list (@@@list-kinds): drop its row, and my seat when `seat` is gone; nothing to read. */
  | { kind: 'gone'; chat_id: string; archived: boolean; seat: 'gone' | 'kept'; list_v: string }
  /** A group's roster changed (to version `v`): read it again. */
  | { kind: 'roster'; chat_id: string; v: number }

export type TopicPort<Handle> = {
  subscribe: (topic: string, event: string, onEvent: (payload: unknown) => void, options: { onSubscribed: () => void }) => Handle
  unsubscribe: (handle: Handle) => void
}

const HEAD_EVENTS = ['head', 'row', 'roster'] as const
const CALL_REASONS = new Set(['named', 'reply', 'everyone', 'peer'])
const USER_EVENTS = ['call', 'sent', 'head', 'self', 'list', 'row'] as const

function record(payload: unknown, what: string): Record<string, unknown> {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error(`${what} payload is malformed`)
  return payload as Record<string, unknown>
}
function text(raw: Record<string, unknown>, field: string, what: string): string {
  const value = raw[field]
  if (typeof value !== 'string' || !value) throw new Error(`${what} requires ${field}`)
  return value
}
function count(raw: Record<string, unknown>, field: string, what: string): number {
  const value = raw[field]
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error(`${what} requires a numeric ${field}`)
  return value
}
/** My seat's version (@@@list-v): a decimal string, compared as a big integer. My channel's events, my_list's rows and the
 * calls that take a conversation out of my list (archive, leave) carry it. */
export function listVersion(raw: Record<string, unknown>, what: string): string {
  const value = raw.list_v
  if (typeof value !== 'string' || !/^(0|[1-9]\d*)$/.test(value)) throw new Error(`${what} requires list_v`)
  return value
}
/**
 * The value a `row` or `list joined` carries (§2, §3): my whole row, or `read: true` (left out: read the line). `row`
 * with neither: my_list has no row for it now.
 */
function carriedRow(raw: Record<string, unknown>, chatId: string, listV: string, what: string): LineEvent | 'read' | null {
  if (raw.row === undefined) return raw.read === true ? 'read' : null
  if (raw.read !== undefined) throw new Error(`${what} carries both a row and read`)
  const row = record(raw.row, `${what} row`)
  if (row.id !== chatId) throw new Error(`${what} row names another conversation`)
  if (listVersion(row, `${what} row`) !== listV) throw new Error(`${what} row is at another list_v`)
  if (raw.people !== undefined && !Array.isArray(raw.people)) throw new Error(`${what} people is malformed`)
  return { kind: 'row', chat_id: chatId, list_v: listV, row, people: (raw.people as unknown[] | undefined) ?? [] }
}

/** A head's `calls`: whom the message calls — `*` for everyone, or user ids; always present. */
function callsMe(calls: unknown, viewerId: string, what: string): boolean {
  if (!Array.isArray(calls) || calls.some(id => typeof id !== 'string')) throw new Error(`${what} requires calls`)
  return calls.includes('*') || calls.includes(viewerId)
}

/**
 * The new message an event announces (@@@message-arrivals): a group's `head`, and on my channel a `call` and a direct
 * conversation's `head` — each carries the message's preview, one shape on every channel. `calls`: the server's call
 * rows say it calls me (a head's `calls`; a `call` always). My agent's `sent` calls no one and, in a group, its head
 * announces it already. Any other event announces none.
 */
/** An arrival as a channel event carries it; whether it is new, and its send's first, is the projection's mark (@@@announced-mark). */
export type PushedArrival = Omit<MessageArrival, 'sameSend'>

export function readMessageArrival(channel: 'head' | 'user', event: string, payload: unknown, viewerId: string): PushedArrival | null {
  const what = `${channel} channel ${event} arrival`
  const raw = record(payload, what)
  if (channel === 'head' ? event !== 'head' : event !== 'call' && event !== 'head') return null
  const preview = record(raw.preview, `${what} preview`)
  const row = event === 'call' ? record(raw.row, `${what} row`) : undefined
  const size = preview.send_group_size
  return { id: text(preview, 'id', what), chat_id: text(preview, 'chat_id', what), seq: count(preview, 'seq', what),
    sender_user_id: typeof preview.sender_user_id === 'string' ? preview.sender_user_id : null, created_at: text(preview, 'created_at', what),
    content_type: text(preview, 'content_type', what) as MessageArrival['content_type'], client_message_id: typeof preview.client_message_id === 'string' ? preview.client_message_id : null,
    preview: typeof preview.preview === 'string' ? preview.preview : '',
    // Files sent at once share it (one banner for them all): a call's row carries it, a head's preview too.
    send_group_id: typeof row?.send_group_id === 'string' ? row.send_group_id : typeof preview.send_group_id === 'string' ? preview.send_group_id : null,
    send_group_size: typeof size === 'number' && Number.isSafeInteger(size) ? size : null,
    calls: event === 'call' || (channel === 'head' && callsMe(raw.calls, viewerId, what)) }
}

/** One event of `chat:<group>:head`. */
/**
 * @@@list-kinds — a `list` event on user:<me> other than `joined` (gugu-supabase 20261208100500): the conversation left my
 * list, and whether my seat in it went too. A seat gone lets the message store drop the conversation; a seat kept keeps
 * it readable (its history stays, as it does on the server).
 * - left / removed: I left, or was removed: row and seat gone.
 * - archived: the conversation was archived (a dissolved group, a closed topic): row gone, seat kept.
 * - closed: a direct conversation closed for me (I deleted it from my list, or its agent was removed): row gone, seat kept.
 * - offline: my archived agent's direct conversation: row gone, seat kept.
 * Any other kind is a defect on one side of the contract: rejected loudly.
 */
const LEAVES_MY_LIST: Record<string, { archived: boolean; seat: 'gone' | 'kept' }> = {
  left: { archived: false, seat: 'gone' },
  removed: { archived: false, seat: 'gone' },
  archived: { archived: true, seat: 'kept' },
  closed: { archived: false, seat: 'kept' },
  offline: { archived: false, seat: 'kept' },
}

export function readHeadChannelEvent(groupId: string, event: string, payload: unknown, viewerId: string): LineEvent[] {
  const what = `head channel ${event}`
  const raw = record(payload, what)
  if (raw.chat_id !== groupId) throw new Error(`${what} names another group`)
  // The roster has its own number, not head_seq (@@@roster-cell).
  if (event === 'roster') return [{ kind: 'roster', chat_id: groupId, v: count(raw, 'v', what) }]
  const headSeq = count(raw, 'head_seq', what)
  const chatId = typeof raw.topic_id === 'string' && raw.topic_id ? raw.topic_id : groupId
  const gap: LineEvent = { kind: 'head_gap', group_id: groupId, head_seq: headSeq }
  const topicOf = chatId !== groupId ? { topic_of: groupId } : {}
  if (event === 'row') {
    if (raw.line === undefined) return [gap, { kind: 'reread', chat_ids: [chatId], ...(raw.seq === undefined ? {} : { seq: count(raw, 'seq', what) }), ...topicOf }]
    // A deleted or recalled message carries no value; a value left out says read (§1).
    if (raw.seq !== undefined || raw.read !== undefined) throw new Error(`${what} carries a line with seq or read`)
    const line = record(raw.line, `${what} line`)
    if (line.id !== chatId) throw new Error(`${what} line names another conversation`)
    return [gap, { kind: 'line', chat_id: chatId, head_seq: headSeq, line, ...topicOf }]
  }
  if (event !== 'head') throw new Error(`unknown head channel event: ${event}`)
  return [gap, {
    kind: 'news', chat_id: chatId, order: headSeq, seq: count(raw, 'seq', what), message_id: text(raw, 'message_id', what),
    mine: raw.sender_user_id === viewerId, calls_me: callsMe(raw.calls, viewerId, what), preview: record(raw.preview, `${what} preview`), ...topicOf,
  }]
}

/** One event of `user:<me>`. */
export function readUserChannelEvent(event: string, payload: unknown, viewerId: string): LineEvent[] {
  const what = `user channel ${event}`
  const raw = record(payload, what)
  const chatId = text(raw, 'chat_id', what)
  switch (event) {
    case 'call': {
      const row = record(raw.row, `${what} row`)
      const reason = text(raw, 'reason', what)
      if (!CALL_REASONS.has(reason)) throw new Error(`${what} has an unknown reason: ${reason}`)
      return [{ kind: 'call', chat_id: chatId, seq: count(row, 'seq', what), message_id: text(row, 'id', what), explicit: reason !== 'peer',
        preview: record(raw.preview, `${what} preview`) }]
    }
    case 'head': {
      const seq = count(raw, 'seq', what)
      return [{ kind: 'news', chat_id: chatId, order: seq, seq, message_id: text(raw, 'message_id', what),
        mine: raw.sender_user_id === viewerId, calls_me: false, preview: record(raw.preview, `${what} preview`) }]
    }
    case 'sent':
      // A whisper I sent carries its row (its content reaches my other devices only here) and changes no list row.
      if (raw.row !== undefined) {
        if (record(raw.row, `${what} row`).is_whisper !== true) throw new Error(`${what} carries a row that is not a whisper`)
        return []
      }
      // My agent's message for me: the row comes on the conversation's channel, my agent's name only here.
      return [{ kind: 'sent', chat_id: chatId, seq: count(raw, 'seq', what), message_id: text(raw, 'message_id', what),
        preview: record(raw.preview, `${what} preview`) }]
    case 'self': {
      const listV = listVersion(raw, what)
      if (raw.kind === 'read') return [{ kind: 'read', chat_id: chatId, last_read_seq: count(raw, 'value', what), version: count(raw, 'version', what), list_v: listV }]
      if (raw.kind === 'pin') {
        if (typeof raw.value !== 'boolean') throw new Error(`${what} pin requires a boolean value`)
        return [{ kind: 'seat', chat_id: chatId, list_v: listV, settings_version: count(raw, 'settings_version', what), is_pinned: raw.value }]
      }
      if (raw.kind === 'mute') return [{ kind: 'seat', chat_id: chatId, list_v: listV, settings_version: count(raw, 'settings_version', what), notification_level: text(raw, 'value', what) }]
      if (raw.kind === 'activity') {
        if (raw.value !== null && typeof raw.value !== 'string') throw new Error(`${what} activity requires a time or null`)
        const revision = typeof raw.version === 'number' && Number.isSafeInteger(raw.version) ? String(raw.version)
          : typeof raw.version === 'string' && /^(0|[1-9]\d*)$/.test(raw.version) ? raw.version : null
        if (revision === null) throw new Error(`${what} activity requires its revision`)
        return [{ kind: 'seat', chat_id: chatId, list_v: listV, activity: { at: raw.value, revision } }]
      }
      throw new Error(`${what} has an unknown kind: ${String(raw.kind)}`)
    }
    case 'list': {
      // joined: the row is new to me, its value or read (@@@two-reads-new-group); the others say it left my list
      // (@@@list-kinds).
      const kind = text(raw, 'kind', what)
      const listV = listVersion(raw, what)
      if (kind === 'joined') {
        const carried = carriedRow(raw, chatId, listV, what)
        if (carried === null) throw new Error(`${what} joined carries neither a row nor read`)
        return [carried === 'read' ? { kind: 'reread', chat_ids: [chatId], list_v: listV } : carried]
      }
      const leaves = Object.hasOwn(LEAVES_MY_LIST, kind) ? LEAVES_MY_LIST[kind] : undefined
      if (!leaves) throw new Error(`${what} has an unknown kind: ${kind}`)
      return [{ kind: 'gone', chat_id: chatId, ...leaves, list_v: listV }]
    }
    case 'row': {
      // R5–R7: my whole row; none and no read: my_list lists it no more, as a read finding nothing (my seat with it).
      const listV = listVersion(raw, what)
      const carried = carriedRow(raw, chatId, listV, what)
      if (carried === null) return [{ kind: 'gone', chat_id: chatId, archived: false, seat: 'gone', list_v: listV }]
      return [carried === 'read' ? { kind: 'reread', chat_ids: [chatId], list_v: listV, ...(raw.seq === undefined ? {} : { seq: count(raw, 'seq', what) }) } : carried]
    }
    default:
      throw new Error(`unknown user channel event: ${event}`)
  }
}

type ListChannels = {
  /** Subscribe the head channels of exactly these groups. */
  groups: (groupIds: readonly string[]) => void
  stop: () => void
}

/** The conversations a refused event names, as far as it can be read (a head's group always); none: the whole list. */
function refusedIds(payload: unknown, groupId: string | null): string[] | null {
  const raw = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {}
  const ids = [groupId ?? raw.chat_id, raw.topic_id].filter((id): id is string => typeof id === 'string' && !!id)
  return ids.length ? [...new Set(ids)] : null
}

/**
 * Subscribe `user:<me>` now and the head channels `groups` names. `apply` gets each event's lines.
 * @@@refused-event — an event outside the contract is said loudly and is not dropped: what it was about is no longer
 * known to be current. The conversations it names are read again (`reread` with `refused`); one naming none readable,
 * the whole list (`readAll`).
 */
export function attachListChannels<Handle>(
  viewerId: string,
  topics: TopicPort<Handle>,
  apply: (events: LineEvent[], arrivals: PushedArrival[]) => void,
  readAll: (why: string) => void,
): ListChannels {
  const handles = new Map<string, Handle[]>()
  const deliver = (read: () => LineEvent[], arrival: () => PushedArrival | null, topic: string, event: string, refused: () => string[] | null) => {
    let events: LineEvent[]
    let arrived: PushedArrival | null
    try { events = read(); arrived = arrival() } catch (error) {
      // A payload outside the contract is a defect on one side of it: say so loudly.
      log.error({ topic, event, error: String(error) }, 'list channel event rejected')
      const ids = refused()
      if (ids) apply([{ kind: 'reread', chat_ids: ids, refused: true }], [])
      else readAll('refused')
      return
    }
    if (events.length > 0 || arrived) apply(events, arrived ? [arrived] : [])
  }
  const open = (topic: string, names: readonly string[], onEvent: (event: string, payload: unknown) => void) => {
    // A channel standing reads nothing: the rows come from the whole read (@@@back-read).
    handles.set(topic, names.map(name => topics.subscribe(topic, name, payload => onEvent(name, payload), { onSubscribed: () => undefined })))
  }
  const close = (topic: string) => {
    for (const handle of handles.get(topic) ?? []) topics.unsubscribe(handle)
    handles.delete(topic)
  }
  const userTopic = userChannel(viewerId)
  open(userTopic, USER_EVENTS, (event, payload) => deliver(() => readUserChannelEvent(event, payload, viewerId),
    () => readMessageArrival('user', event, payload, viewerId), userTopic, event, () => refusedIds(payload, null)))
  return {
    groups(groupIds) {
      const wanted = new Set(groupIds.map(headChannel))
      for (const topic of [...handles.keys()]) if (topic !== userTopic && !wanted.has(topic)) close(topic)
      for (const groupId of groupIds) {
        const topic = headChannel(groupId)
        if (handles.has(topic)) continue
        open(topic, HEAD_EVENTS, (event, payload) => deliver(() => readHeadChannelEvent(groupId, event, payload, viewerId),
          () => readMessageArrival('head', event, payload, viewerId), topic, event, () => refusedIds(payload, groupId)))
      }
    },
    stop() { for (const topic of [...handles.keys()]) close(topic) },
  }
}
