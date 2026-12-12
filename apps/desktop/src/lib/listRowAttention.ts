import type { ChatCallPosition, ChatMessagePosition } from '@gugu/core/shared/types/chat'
import type { LineValue } from './chatProjectionAlgebra'

/** How many unread calls `first_call.seqs` names at most (gugu-supabase #642); `calls` keeps the full count. */
export const CALL_STOPS_MAX = 99

/** The @ button's stops in a row: its `seqs`, or the first call alone when the row has none (an older backend or cache). */
export function callStops(firstCall: ChatCallPosition | null | undefined): readonly number[] {
  return firstCall ? firstCall.seqs ?? [firstCall.seq] : []
}

/**
 * @@@replayable-attention — a list row's unread between two reads (delivery contract §2, design lead 11-29).
 *
 * A read (list_rows / sync_snapshot attention) gives the three fields as of the conversation's latest_seq at that
 * moment, and the row's mark (`seen_seq`) starts there (chatProjection lineValue). Every message then reaches each
 * person as exactly one event — a group's or topic's head, which says whom it calls; in a direct conversation a call
 * (the other side's messages, a whisper to me) or a head (mine, or one that calls no one) — so one mark counts each
 * message once. A message that is not mine makes the row unread; one that calls me adds a call. A call by `peer` (each
 * message of a direct conversation's other side) counts but never becomes first_call. An explicit call after the first one
 * is added to first_call.seqs (kept ascending, at most CALL_STOPS_MAX), so the @ button reaches it too.
 *
 * An event at or below the mark was already counted (it arrived twice, or the read already includes it) and is
 * dropped. Two events arriving out of order lose the smaller one; the next read puts it back.
 */
export type AttentionEvent = {
  order: number; seq: number; message_id: string; mine: boolean
  /** Whether it calls me: `explicit` (named, a reply, everyone) or `peer`; null when it does not. */
  call: 'explicit' | 'peer' | null
}

/** The row after one channel event; it is then as of the event's channel number (`order`, @@@list-order). */
export function applyAttention(state: LineValue, event: AttentionEvent): LineValue {
  if (event.seq <= state.seen_seq) {
    return event.order <= state.order ? state : { ...state, order: event.order, origin: 'event' }
  }
  const at = { message_id: event.message_id, seq: event.seq }
  const called = event.call !== null && !event.mine
  return {
    ...state,
    seen_seq: event.seq,
    first_unread: state.first_unread ?? (event.mine ? null : at),
    calls: called ? state.calls + 1 : state.calls,
    first_call: called && event.call === 'explicit' ? withCallStop(state.first_call, at) : state.first_call,
    order: Math.max(state.order, event.order),
    origin: 'event',
  }
}

/** first_call after one more explicit call `at`: the first call stays first; `at` joins its stops in order, up to the cap. */
function withCallStop(first: ChatCallPosition | null, at: ChatMessagePosition): ChatCallPosition {
  if (!first) return { ...at, seqs: [at.seq] }
  const seqs = callStops(first)
  if (seqs.includes(at.seq) || seqs.length >= CALL_STOPS_MAX) return first
  return { ...first, seqs: [...seqs, at.seq].sort((a, b) => a - b) }
}
