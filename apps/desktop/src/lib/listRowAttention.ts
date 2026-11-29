import type { ChatMessagePosition } from '@gugu/core/shared/types/chat'
import type { LineValue } from './chatProjectionAlgebra'

/**
 * @@@replayable-attention — a list row's unread between two reads (delivery contract §2, design lead 11-29).
 *
 * A read (list_rows / sync_snapshot attention) gives the three fields as of the conversation's latest_seq at that
 * moment, and both marks start there (chatProjection lineValue). Channel events after it only add: a public message
 * that is not mine makes the row unread, a message that calls me adds one call. Each kind of event is counted up to a seq of its own — news (head) and calls (call, and a
 * head event for @all) arrive on different channels for the same message, so one shared mark would drop the second.
 * An event at or below its mark was already counted (it arrived twice, or the read already includes it) and is
 * dropped. Two events of one kind arriving out of order lose the smaller one; the next read puts it back.
 */
export type AttentionEvent =
  /** A public message in this conversation (head): mine never makes it unread; @all calls everyone but its sender. */
  | { kind: 'news'; order: number; seq: number; message_id: string; mine: boolean; to_all: boolean }
  /** A message that calls me (user: call). */
  | { kind: 'call'; order: number; seq: number; message_id: string }

function addCall(state: LineValue, at: ChatMessagePosition): LineValue {
  if (at.seq <= state.call_seq) return state
  return { ...state, calls: state.calls + 1, first_call: state.first_call ?? at, call_seq: at.seq }
}

/** The row after one channel event; it is then as of the event's channel number (`order`, @@@list-order). */
export function applyAttention(state: LineValue, event: AttentionEvent): LineValue {
  const at = { message_id: event.message_id, seq: event.seq }
  let next = state
  if (event.kind === 'call') next = addCall(state, at)
  else {
    if (event.seq > state.news_seq) next = { ...state, news_seq: event.seq, first_unread: state.first_unread ?? (event.mine ? null : at) }
    if (event.to_all && !event.mine) next = addCall(next, at)
  }
  return next === state && event.order <= state.order ? state : { ...next, order: Math.max(state.order, event.order), origin: 'event' }
}
