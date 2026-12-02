/**
 * List updates arrive on the private user channel. A live router supplies group heads there.
 * When the backend has no live router the client subscribes to each listed group's head channel.
 *
 * What each event means for a line:
 * - head channel `head`: a public message in the group or one of its topics (`topic_id`): news, with the preview,
 *   as of its `head_seq`. `row`: re-read that line. Both first check the group's head_seq for a gap.
 * - `user:` `call`: a message calling me, with the preview (a direct conversation takes it; a group's comes from its
 *   head). Every call is also news (listRowAttention). `head` (no head_seq): a direct conversation's new message that does not call me. `sent`: my agent's message
 *   for me; a whisper I sent changes no list row. `self`: my seat from any device (read, pin, mute, hidden, activity). `list`, `row`:
 *   re-read that line.
 * Once a channel is subscribed (first time and after every reconnect) the rows it covers are read once (contract §5.2).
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
  | { kind: 'read'; chat_id: string; last_read_seq: number; version: number }
  /**
   * My seat changed (from any of my devices): pin or mute at the seat's `version`; hidden (its time, null when shown
   * again) and my activity in a native conversation (at its own revision) carry no seat version.
   */
  | { kind: 'seat'; chat_id: string; version: number | null; is_pinned?: boolean; notification_level?: string
    conversation_hidden_at?: string | null; activity?: { at: string | null; revision: string } }
  /** An event numbered `head_seq` on this group's head channel; one past the last seen re-reads the group's lines. */
  | { kind: 'head_gap'; group_id: string; head_seq: number }
  /** Re-read these lines; `seq`: what changed is that one message (deleted or recalled), so a row past it may skip. */
  | { kind: 'reread'; chat_ids: readonly string[]; seq?: number; topic_of?: string }
  /** Re-read a group's line and its topics' (its head channel was subscribed again). */
  | { kind: 'reread_group'; group_id: string }

export type TopicPort<Handle> = {
  subscribe: (topic: string, event: string, onEvent: (payload: unknown) => void, options: { onSubscribed: () => void }) => Handle
  renewListListener?: (signal: AbortSignal) => Promise<string | null>
  unsubscribe: (handle: Handle) => void
}

const HEAD_EVENTS = ['head', 'row'] as const
const CALL_REASONS = new Set(['named', 'reply', 'everyone', 'peer'])
const USER_EVENTS = ['call', 'sent', 'head', 'self', 'list', 'row', 'group_head', 'group_row'] as const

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
export function readMessageArrival(channel: 'head' | 'user', event: string, payload: unknown, viewerId: string): MessageArrival | null {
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
    thread: typeof row?.thread_root_id === 'string' && !!row.thread_root_id,
    calls: event === 'call' || (channel === 'head' && callsMe(raw.calls, viewerId, what)) }
}

/** One event of `chat:<group>:head`. */
export function readHeadChannelEvent(groupId: string, event: string, payload: unknown, viewerId: string): LineEvent[] {
  const what = `head channel ${event}`
  const raw = record(payload, what)
  if (raw.chat_id !== groupId) throw new Error(`${what} names another group`)
  const headSeq = count(raw, 'head_seq', what)
  const chatId = typeof raw.topic_id === 'string' && raw.topic_id ? raw.topic_id : groupId
  const gap: LineEvent = { kind: 'head_gap', group_id: groupId, head_seq: headSeq }
  const topicOf = chatId !== groupId ? { topic_of: groupId } : {}
  if (event === 'row') return [gap, { kind: 'reread', chat_ids: [chatId], ...(raw.seq === undefined ? {} : { seq: count(raw, 'seq', what) }), ...topicOf }]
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
    case 'self':
      if (raw.kind === 'read') return [{ kind: 'read', chat_id: chatId, last_read_seq: count(raw, 'value', what), version: count(raw, 'version', what) }]
      if (raw.kind === 'pin') {
        if (typeof raw.value !== 'boolean') throw new Error(`${what} pin requires a boolean value`)
        return [{ kind: 'seat', chat_id: chatId, version: count(raw, 'version', what), is_pinned: raw.value }]
      }
      if (raw.kind === 'mute') return [{ kind: 'seat', chat_id: chatId, version: count(raw, 'version', what), notification_level: text(raw, 'value', what) }]
      if (raw.kind === 'hidden') {
        if (raw.value !== null && typeof raw.value !== 'string') throw new Error(`${what} hidden requires a time or null`)
        return [{ kind: 'seat', chat_id: chatId, version: null, conversation_hidden_at: raw.value }]
      }
      if (raw.kind === 'activity') {
        if (raw.value !== null && typeof raw.value !== 'string') throw new Error(`${what} activity requires a time or null`)
        const revision = typeof raw.version === 'number' && Number.isSafeInteger(raw.version) ? String(raw.version)
          : typeof raw.version === 'string' && /^(0|[1-9]\d*)$/.test(raw.version) ? raw.version : null
        if (revision === null) throw new Error(`${what} activity requires its revision`)
        return [{ kind: 'seat', chat_id: chatId, version: null, activity: { at: raw.value, revision } }]
      }
      throw new Error(`${what} has an unknown kind: ${String(raw.kind)}`)
    case 'list':
      return [{ kind: 'reread', chat_ids: [chatId] }]
    case 'row':
      return [{ kind: 'reread', chat_ids: [chatId], ...(raw.seq === undefined ? {} : { seq: count(raw, 'seq', what) }) }]
    default:
      throw new Error(`unknown user channel event: ${event}`)
  }
}

export type ListChannels = {
  /** Set the groups covered by the legacy per-group transport. */
  groups: (groupIds: readonly string[]) => void
  stop: () => void
}

/**
 * Join the personal channel before negotiating delivery. On a successful lease or reconnect,
 * refresh the affected rows so a gap between the previous session and this join is covered.
 */
export function attachListChannels<Handle>(
  viewerId: string,
  topics: TopicPort<Handle>,
  apply: (events: LineEvent[], arrivals: MessageArrival[]) => void,
  directChats: () => readonly string[],
  allChats: () => readonly string[] = directChats,
): ListChannels {
  const handles = new Map<string, Handle[]>()
  const deliver = (read: () => LineEvent[], arrival: () => MessageArrival | null, topic: string, event: string) => {
    let events: LineEvent[]
    let arrived: MessageArrival | null
    try { events = read(); arrived = arrival() } catch (error) {
      // A payload outside the contract is a defect on one side of it: say so loudly.
      log.error({ topic, event, error: String(error) }, 'list channel event rejected')
      return
    }
    if (events.length > 0 || arrived) apply(events, arrived ? [arrived] : [])
  }
  const open = (topic: string, names: readonly string[], onEvent: (event: string, payload: unknown) => void, onJoined: () => void) => {
    handles.set(topic, names.map((name, index) => topics.subscribe(topic, name, payload => onEvent(name, payload), {
      // One bus per topic: every listener hears the subscription; the first one re-reads.
      onSubscribed: index === 0 ? onJoined : () => undefined,
    })))
  }
  const close = (topic: string) => {
    for (const handle of handles.get(topic) ?? []) topics.unsubscribe(handle)
    handles.delete(topic)
  }
  const userTopic = userChannel(viewerId)
  const lifetime = new AbortController()
  let groups: readonly string[] = []
  let mode: 'pending' | 'personal' | 'groups' = topics.renewListListener ? 'pending' : 'groups'
  let generation: string | null = null
  let pendingRenewal = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  const syncGroups = () => {
    const wanted = new Set(mode === 'groups' ? groups.map(headChannel) : [])
    for (const topic of [...handles.keys()]) if (topic !== userTopic && !wanted.has(topic)) close(topic)
    if (mode !== 'groups') return
    for (const groupId of groups) {
      const topic = headChannel(groupId)
      if (!handles.has(topic)) open(topic, HEAD_EVENTS, (event, payload) => deliver(
        () => readHeadChannelEvent(groupId, event, payload, viewerId),
        () => readMessageArrival('head', event, payload, viewerId), topic, event),
      () => apply([{ kind: 'reread_group', group_id: groupId }], []))
    }
  }
  const renew = async (joined: boolean) => {
    if (!topics.renewListListener) {
      if (joined) apply([{ kind: 'reread', chat_ids: directChats() }], [])
      return
    }
    clearTimeout(timer)
    const serial = ++pendingRenewal
    const current = () => serial === pendingRenewal && !lifetime.signal.aborted
    let next: string | null
    try { next = await topics.renewListListener(lifetime.signal) } catch (error) {
      if (!current()) return
      log.error({ error: String(error) }, 'list listener renewal failed')
      mode = 'groups'
      syncGroups()
      timer = setTimeout(() => { void renew(true) }, 5000)
      return
    }
    if (!current()) return
    const nextMode = next === null ? 'groups' : 'personal'
    const recover = joined || next !== generation || mode !== nextMode
    generation = next
    mode = nextMode
    syncGroups()
    if (recover) apply([{ kind: 'reread', chat_ids: next === null ? directChats() : allChats() }], [])
    timer = setTimeout(() => { void renew(false) }, 40000)
  }
  open(userTopic, USER_EVENTS, (event, payload) => {
    if (event === 'group_head' || event === 'group_row') {
      if (mode === 'groups') return
      const name = event === 'group_head' ? 'head' : 'row'
      deliver(() => {
        const group = text(record(payload, event), 'chat_id', event)
        return readHeadChannelEvent(group, name, payload, viewerId)
      }, () => readMessageArrival('head', name, payload, viewerId), userTopic, event)
    } else deliver(() => readUserChannelEvent(event, payload, viewerId),
      () => readMessageArrival('user', event, payload, viewerId), userTopic, event)
  }, () => { void renew(true) })
  return {
    groups(ids) { groups = ids; syncGroups() },
    stop() { lifetime.abort(); clearTimeout(timer); for (const topic of [...handles.keys()]) close(topic) },
  }
}
