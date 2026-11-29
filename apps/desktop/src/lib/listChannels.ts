/**
 * @@@list-channels — the channels that keep my list rows current (delivery contract v0.9 §3): my own `user:<me>` and
 * the head channel `chat:<group>:v<n>:head` of every group in my list. This module reads their payloads into list-line
 * events and keeps the subscriptions; the projection applies the events (chatProjection `applyChannel`).
 *
 * What each event means for a line:
 * - head channel `head`: a public message in the group or one of its topics (`topic_id`): news, with the preview,
 *   as of its `head_seq`. `row`: re-read that line. Both first check the group's head_seq for a gap.
 * - `user:` `call`: a message calling me, with the preview (a direct conversation takes it; a group's comes from its
 *   head). Every call is also news (listRowAttention). `head` (no head_seq): a direct conversation's new message that does not call me. `sent`: my agent's message
 *   for me; a whisper I sent changes no list row. `self` read: my read position from any device. `list`, `row`:
 *   re-read that line.
 * After a channel is subscribed (first time and after every reconnect) the lines it covers are re-read (contract §5.2).
 * A shared channel's name carries its version (chatChannelNames): `moved` or a read with a larger `channel_v` moves
 * the subscription to the new name; the old one is left.
 */
import { headChannel, userChannel } from './chatChannelNames'
import { rendererLogger } from './log'

const log = rendererLogger('chat/list-channels')

type Preview = Record<string, unknown>

export type LineEvent =
  /** A public message in this conversation: `order` is the channel number it is as of (head_seq, or the seq). */
  | { kind: 'news'; chat_id: string; order: number; seq: number; message_id: string; mine: boolean; to_all: boolean; preview: Preview }
  /** A message that calls me; `explicit` unless its reason is peer (any message of a direct conversation's other side). */
  | { kind: 'call'; chat_id: string; seq: number; message_id: string; explicit: boolean; preview: Preview }
  /** My agent's message for me (not a whisper). A group's head channel carries it too; a direct conversation only this. */
  | { kind: 'sent'; chat_id: string; seq: number; message_id: string; preview: Preview | null }
  /** My read position in this conversation. */
  | { kind: 'read'; chat_id: string; last_read_seq: number }
  /** An event numbered `head_seq` on this group's head channel; one past the last seen re-reads the group's lines. */
  | { kind: 'head_gap'; group_id: string; head_seq: number }
  | { kind: 'reread'; chat_ids: readonly string[] }
  /** Re-read a group's line and its topics' (its head channel was subscribed again, or refused me). */
  | { kind: 'reread_group'; group_id: string }
  /** The conversation's shared channels moved to version `v` (someone lost the right to read it). */
  | { kind: 'moved'; chat_id: string; v: number }

export type TopicPort<Handle> = {
  subscribe: (topic: string, event: string, onEvent: (payload: unknown) => void,
    options: { onSubscribed: () => void; onError: () => void }) => Handle
  unsubscribe: (handle: Handle) => void
}

const HEAD_EVENTS = ['head', 'row', 'moved'] as const
const CALL_REASONS = new Set(['named', 'reply', 'everyone', 'peer'])
const USER_EVENTS = ['call', 'sent', 'head', 'self', 'list', 'row', 'moved'] as const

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

/** One event of a group's head channel (`chat:<group>:v<n>:head`). */
export function readHeadChannelEvent(groupId: string, event: string, payload: unknown, viewerId: string): LineEvent[] {
  const what = `head channel ${event}`
  const raw = record(payload, what)
  if (raw.chat_id !== groupId) throw new Error(`${what} names another group`)
  // The last event of an old version: it carries no head_seq.
  if (event === 'moved') return [{ kind: 'moved', chat_id: groupId, v: count(raw, 'v', what) }]
  const headSeq = count(raw, 'head_seq', what)
  const chatId = typeof raw.topic_id === 'string' && raw.topic_id ? raw.topic_id : groupId
  const gap: LineEvent = { kind: 'head_gap', group_id: groupId, head_seq: headSeq }
  if (event === 'row') return [gap, { kind: 'reread', chat_ids: [chatId] }]
  if (event !== 'head') throw new Error(`unknown head channel event: ${event}`)
  return [gap, {
    kind: 'news', chat_id: chatId, order: headSeq, seq: count(raw, 'seq', what), message_id: text(raw, 'message_id', what),
    mine: raw.sender_user_id === viewerId, to_all: raw.to_all === true, preview: record(raw.preview, `${what} preview`),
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
        mine: raw.sender_user_id === viewerId, to_all: false, preview: record(raw.preview, `${what} preview`) }]
    }
    case 'sent': {
      const row = record(raw.row, `${what} row`)
      if (row.is_whisper === true) return []
      return [{ kind: 'sent', chat_id: chatId, seq: count(row, 'seq', what), message_id: text(row, 'id', what),
        preview: raw.preview === undefined ? null : record(raw.preview, `${what} preview`) }]
    }
    case 'self':
      if (raw.kind === 'read') return [{ kind: 'read', chat_id: chatId, last_read_seq: count(raw, 'value', what) }]
      // A conversation shown again (a new message after a deletion) may have been cleared meanwhile: read it whole.
      if (raw.kind === 'hidden' && raw.value === false) return [{ kind: 'reread', chat_ids: [chatId] }]
      // Pin, mute and hiding are my seat's state, which the account stream still carries.
      return []
    case 'list':
    case 'row':
      return [{ kind: 'reread', chat_ids: [chatId] }]
    case 'moved':
      return [{ kind: 'moved', chat_id: chatId, v: count(raw, 'v', what) }]
    default:
      throw new Error(`unknown user channel event: ${event}`)
  }
}

export type ListChannels = {
  /** Subscribe the head channels of exactly these groups, each at its channel version. */
  groups: (groups: ReadonlyArray<{ id: string; v: number }>) => void
  stop: () => void
}

/**
 * Subscribe `user:<me>` now and the head channels `groups` names. `apply` gets each event's lines, and after every
 * (re)subscription a re-read of the lines that channel covers: all of them for `user:`, the group's for a head.
 */
export function attachListChannels<Handle>(
  viewerId: string,
  topics: TopicPort<Handle>,
  apply: (events: LineEvent[]) => void,
  allChats: () => readonly string[],
): ListChannels {
  const handles = new Map<string, Handle[]>()
  const deliver = (read: () => LineEvent[], topic: string, event: string) => {
    let events: LineEvent[]
    try { events = read() } catch (error) {
      // A payload outside the contract is a defect on one side of it: say so loudly.
      log.error({ topic, event, error: String(error) }, 'list channel event rejected')
      return
    }
    if (events.length > 0) apply(events)
  }
  const open = (topic: string, names: readonly string[], onEvent: (event: string, payload: unknown) => void, covered: () => LineEvent) => {
    handles.set(topic, names.map((name, index) => topics.subscribe(topic, name, payload => onEvent(name, payload), {
      // One bus per topic: every listener hears the subscription; the first one re-reads.
      onSubscribed: index === 0 ? () => apply([covered()]) : () => undefined,
      // Refused (no longer a member, or a version that moved on) or failed: the read says which, and the next
      // publication subscribes the version it gives or drops the group.
      onError: index === 0 ? () => apply([covered()]) : () => undefined,
    })))
  }
  const close = (topic: string) => {
    for (const handle of handles.get(topic) ?? []) topics.unsubscribe(handle)
    handles.delete(topic)
  }
  const userTopic = userChannel(viewerId)
  open(userTopic, USER_EVENTS, (event, payload) => deliver(() => readUserChannelEvent(event, payload, viewerId), userTopic, event),
    () => ({ kind: 'reread', chat_ids: allChats() }))
  return {
    groups(groups) {
      const wanted = new Set(groups.map(({ id, v }) => headChannel(id, v)))
      for (const topic of [...handles.keys()]) if (topic !== userTopic && !wanted.has(topic)) close(topic)
      for (const { id: groupId, v } of groups) {
        const topic = headChannel(groupId, v)
        if (handles.has(topic)) continue
        open(topic, HEAD_EVENTS, (event, payload) => deliver(() => readHeadChannelEvent(groupId, event, payload, viewerId), topic, event),
          () => ({ kind: 'reread_group', group_id: groupId }))
      }
    },
    stop() { for (const topic of [...handles.keys()]) close(topic) },
  }
}
