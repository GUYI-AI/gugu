import type { LiveCall } from './liveCalls'

/**
 * @@@call-stop-cursor — the unread calls of one opening of a conversation, for the 「↑ New messages」 pill. The set is
 * the calls that have not been in view yet: the ones from the first call the list named when it opened, and the ones that
 * land while it stays open. A call leaves the set when it comes into view (seeCallStops), however it got there: on screen
 * when it opened, scrolled to, or jumped to (passCallStop). The pill shows the set's size; each press goes to the first
 * left (currentCallStop); an empty set has no pill. Only the first call is known at the opening: the server gives the ones after it a batch at a time
 * (readNextCalls), and until it has said there are no more, the list's count stands for the ones not asked yet. Nothing
 * is written back: the opening's read already cleared the list's calls.
 */
export type CallStopCursor = {
  chatId: string
  /** The same object for the whole opening: a press still current when calls join or leave. */
  opening: object
  /** The known calls not in view yet, ascending. */
  seqs: readonly number[]
  /** The sends (sender:send_group_id) already a stop: the other files of one send are not another. */
  albums: ReadonlySet<string>
  /** The opening's first call: a call at or after it is in the set until seen. */
  from: number | null
  /** Calls seen past what the server answered: not taken again when it gives them. */
  seen: ReadonlySet<number>
  /** The server's calls are known up to here; `more`: it may hold some after. */
  asked: number
  more: boolean
  /** The set's size as the list counted it at the opening, less those seen, plus those landed. */
  left: number
}

export function startCallStops(chatId: string, firstCall: number | null, calls = 0): CallStopCursor {
  return { chatId, opening: {}, seqs: firstCall === null ? [] : [firstCall], albums: new Set(), from: firstCall,
    seen: new Set(), asked: firstCall ?? 0, more: firstCall !== null, left: firstCall === null ? 0 : Math.max(calls, 1) }
}

/** The server's next batch after `cursor.asked`; fewer than `batch` means it holds no more. */
export function withServerCalls(cursor: CallStopCursor, seqs: readonly number[], batch: number): CallStopCursor {
  const known = new Set(cursor.seqs)
  const added = seqs.filter(seq => !known.has(seq) && !cursor.seen.has(seq))
  return { ...cursor, seqs: added.length ? [...cursor.seqs, ...added].sort((a, b) => a - b) : cursor.seqs,
    asked: seqs.length ? seqs[seqs.length - 1]! : cursor.asked, more: seqs.length === batch }
}

export function withLiveCalls(cursor: CallStopCursor, calls: readonly LiveCall[]): CallStopCursor {
  let seqs: number[] | null = null
  let albums: Set<string> | null = null
  for (const call of calls) {
    if (call.chatId !== cursor.chatId || (seqs ?? cursor.seqs).includes(call.seq) || cursor.seen.has(call.seq)
      || (call.album && (albums ?? cursor.albums).has(call.album))) continue
    seqs ??= [...cursor.seqs]
    seqs.push(call.seq)
    if (call.album) (albums ??= new Set(cursor.albums)).add(call.album)
  }
  if (!seqs) return cursor
  return { ...cursor, seqs: seqs.sort((a, b) => a - b), albums: albums ?? cursor.albums,
    left: cursor.left + seqs.length - cursor.seqs.length }
}

/** The calls at `seqs` came into view (or were found gone): they leave the set. A seq not in it changes nothing. */
export function seeCallStops(cursor: CallStopCursor, seqs: readonly number[]): CallStopCursor {
  let next: CallStopCursor | null = null
  for (const seq of seqs) {
    const here: CallStopCursor = next ?? cursor
    if (here.seqs.includes(seq)) {
      next = { ...here, seqs: here.seqs.filter(stop => stop !== seq), left: Math.max(here.left - 1, 0) }
    } else if (inUnknownPart(here, seq)) {
      next = { ...here, seen: new Set(here.seen).add(seq), left: Math.max(here.left - 1, 0) }
    }
  }
  return next ?? cursor
}

/** The set's size: the known calls not seen, or while the server may hold more, what the list's count leaves. */
export function remainingCallStops(cursor: CallStopCursor | null): number {
  if (!cursor) return 0
  return cursor.more ? Math.max(cursor.seqs.length, cursor.left) : cursor.seqs.length
}

export function currentCallStop(cursor: CallStopCursor | null): number | undefined {
  return cursor ? cursor.seqs[0] : undefined
}

/** The press has to ask the server first: nothing known is ahead, or what is ahead lies past what the server answered. */
export function needsServerCalls(cursor: CallStopCursor): boolean {
  if (!cursor.more) return false
  const stop = cursor.seqs[0]
  return stop === undefined || stop > cursor.asked
}

/** A press reached the stop at `seq` (or found it gone): it leaves the set like one seen. */
export function passCallStop(cursor: CallStopCursor, seq: number): CallStopCursor {
  return seeCallStops(cursor, [seq])
}

/** A seen call the server has not given yet. */
function inUnknownPart(cursor: CallStopCursor, seq: number): boolean {
  return cursor.more && cursor.from !== null && seq > cursor.asked && !cursor.seen.has(seq)
}
