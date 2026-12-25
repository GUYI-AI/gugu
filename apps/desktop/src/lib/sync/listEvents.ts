import { hiddenSenders } from '../hiddenSenders'
/**
 * @@@list-events - what each event of my list's channels writes into the table. `user:<me>` carries my seats, my list and
 * my direct conversations; `chat:<group>:head` carries a group's public messages, its topics' and their names.
 *
 * An event outside the contract throws: the caller says so loudly and writes `doubtOf` it, so that what it was about is
 * read again instead of being kept as if nothing had happened.
 */
import type { Change } from './cells'
import type { OutReason, SeatFacts } from '@gugu/core/shared/chat-list/conversation'
import { readRosterSeats, type RosterSeat } from './rosterSeats'
import { count, decimal, optionalText, readChatFacts, readListRow, readPreview, record, text } from '@gugu/core/shared/chat-list/wire'

/**
 * One event's writes. `people`: the direct peer a carried row draws (identity rows, as the answer's people). `roster`: a
 * group's roster event, said as its conversation's channel says one (@@@roster-delta): with the seats that changed, if any.
 */
export type ListEvent = { changes: Change[]; people: readonly unknown[]; roster?: { v: number; seats?: RosterSeat[] } }
const only = (...changes: Change[]): ListEvent => ({ changes, people: [] })

export const rosterKey = (chatId: string): string => `roster:${chatId}`

/** Why a conversation left my list, as the server says it. What that means for its stored messages is access.ts's. */
const OUT_REASONS: readonly string[] = ['left', 'removed', 'archived', 'closed', 'offline'] satisfies OutReason[]

/** @@@safety: a message from someone this person blocked calls nobody here. */
function calling<C>(preview: Record<string, unknown> | null, call: C): C | null {
  const sender = preview?.sender_user_id
  return typeof sender === 'string' && hiddenSenders().has(sender) ? null : call
}

/** Whom a head's message calls: `*` for everyone, or user ids. */
function callsMe(calls: unknown, viewerId: string, what: string): boolean {
  if (!Array.isArray(calls) || calls.some(id => typeof id !== 'string')) throw new Error(`${what} requires calls`)
  return calls.includes('*') || calls.includes(viewerId)
}

export function readHeadEvent(groupId: string, event: string, payload: unknown, viewerId: string): ListEvent {
  const what = `head channel ${event}`
  const raw = record(payload, what)
  if (raw.chat_id !== groupId) throw new Error(`${what} names another group`)
  // A roster has its own number. Only a roster somebody has looked at is read again.
  if (event === 'roster') return { changes: [], people: [], roster: { v: count(raw, 'v', what), ...(raw.seats === undefined ? {} : { seats: readRosterSeats(raw.seats, what) }) } }
  const head_seq = count(raw, 'head_seq', what)
  const id = optionalText(raw, 'topic_id') ?? groupId
  const head: Change = { kind: 'head', group: groupId, head_seq }
  if (event === 'head') {
    const preview = readPreview(raw.preview, `${what} preview`)
    return only(head, { kind: 'message', id, message: {
      id: text(raw, 'message_id', what), seq: count(raw, 'seq', what), head_seq, mine: raw.sender_user_id === viewerId,
      call: calling(preview, callsMe(raw.calls, viewerId, what) ? 'explicit' as const : null), whisper: false, send_group_id: optionalText(preview, 'send_group_id'), preview,
    } })
  }
  if (event !== 'row') throw new Error(`unknown head channel event: ${event}`)
  // With no value: a message was deleted or recalled (`seq`), or the row was too large to send.
  if (raw.line === undefined) return only(head, { kind: 'doubt', id, head_seq })
  const line = record(raw.line, `${what} line`)
  if (line.id !== id) throw new Error(`${what} line names another conversation`)
  return only(head, { kind: 'chat', id, head_seq, chat: readChatFacts(line, `${what} line ${id}`) })
}

/** `row` and `list joined`: my whole row; `read: true` when it was left out; neither when I have no row now. */
function carriedRow(raw: Record<string, unknown>, id: string, list_v: string, what: string): ListEvent {
  if (raw.row === undefined) {
    return only(raw.read === true ? { kind: 'sought', ids: [id], list_v } : { kind: 'out', id, list_v, reason: 'unlisted' })
  }
  const row = readListRow(raw.row, what)
  if (row.id !== id || row.list_v !== list_v) throw new Error(`${what} carries another row`)
  if (raw.people !== undefined && !Array.isArray(raw.people)) throw new Error(`${what} people is malformed`)
  return { changes: [{ kind: 'row', row }], people: (raw.people as unknown[] | undefined) ?? [] }
}

/** My seat, from any of my devices. */
function seatChange(raw: Record<string, unknown>, what: string): Partial<SeatFacts> {
  const { value } = raw
  switch (raw.kind) {
    case 'read': return { read: { seq: count(raw, 'value', what), version: count(raw, 'version', what) } }
    case 'pin':
      if (typeof value !== 'boolean') throw new Error(`${what} pin requires a boolean value`)
      return { is_pinned: value, settings_version: count(raw, 'settings_version', what) }
    case 'mute':
      if (value !== 'all' && value !== 'important' && value !== 'none') throw new Error(`${what} mute has an unknown value: ${String(value)}`)
      return { notification_level: value, settings_version: count(raw, 'settings_version', what) }
    case 'activity':
      // jsonb_build_object sends this bigint as a number.
      return { activity: { at: optionalText(raw, 'value'), revision: typeof raw.version === 'number' ? String(count(raw, 'version', what)) : decimal(raw, 'version', what) } }
    default: throw new Error(`${what} has an unknown kind: ${String(raw.kind)}`)
  }
}

/** A message announced on my own channel by its facts, without its row. */
function announced(kind: 'message' | 'quiet', raw: Record<string, unknown>, id: string, mine: boolean, what: string): Change {
  const preview = readPreview(raw.preview, `${what} preview`)
  return { kind, id, message: {
    id: text(raw, 'message_id', what), seq: count(raw, 'seq', what), head_seq: null, call: null, whisper: false, mine,
    send_group_id: optionalText(preview, 'send_group_id'), preview,
  } }
}

export function readUserEvent(event: string, payload: unknown, viewerId: string): ListEvent {
  const what = `user channel ${event}`
  const raw = record(payload, what)
  const id = text(raw, 'chat_id', what)
  switch (event) {
    case 'call': {
      // A direct conversation's message from the other side, or a whisper to me anywhere.
      const row = record(raw.row, `${what} row`), reason = text(raw, 'reason', what)
      if (!['named', 'reply', 'everyone', 'peer'].includes(reason)) throw new Error(`${what} has an unknown reason: ${reason}`)
      const preview = readPreview(raw.preview, `${what} preview`)
      return only({ kind: 'message', id, message: {
        id: text(row, 'id', what), seq: count(row, 'seq', what), head_seq: null, mine: false, call: calling(preview, reason === 'peer' ? 'peer' as const : 'explicit' as const),
        whisper: row.is_whisper === true, send_group_id: optionalText(row, 'send_group_id'), preview,
      } })
    }
    // A whisper I sent changes nothing in the list; any other `sent` is my agent's message for me.
    case 'sent': return raw.row !== undefined ? only() : only(announced('quiet', raw, id, true, what))
    case 'head': return only(announced('message', raw, id, raw.sender_user_id === viewerId, what))
    case 'self': return only({ kind: 'seat', id, list_v: decimal(raw, 'list_v', what), seat: seatChange(raw, what) })
    case 'list': {
      const reason = text(raw, 'kind', what), list_v = decimal(raw, 'list_v', what)
      if (reason === 'joined') {
        if (raw.row === undefined && raw.read !== true) throw new Error(`${what} joined carries neither a row nor read`)
        return carriedRow(raw, id, list_v, what)
      }
      if (!OUT_REASONS.includes(reason)) throw new Error(`${what} has an unknown kind: ${reason}`)
      return only({ kind: 'out', id, list_v, reason: reason as OutReason })
    }
    case 'row': return carriedRow(raw, id, decimal(raw, 'list_v', what), what)
    default: throw new Error(`unknown user channel event: ${event}`)
  }
}

/** What a refused event was about, as far as it can be read; null when it names nothing (my whole list is in doubt). */
export function doubtOf(payload: unknown, groupId: string | null): Change | null {
  const raw = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {}
  const ids = [groupId ?? raw.chat_id, raw.topic_id].filter((id): id is string => typeof id === 'string' && !!id)
  return ids.length ? { kind: 'sought', ids: [...new Set(ids)] } : null
}
