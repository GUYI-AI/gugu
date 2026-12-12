import type { LiveCall } from './liveCalls'

/**
 * @@@call-stop-cursor — the @ button of one opening of a conversation: the calls captured from the list's
 * first_call.seqs when it opened, then the ones that land while it stays open, in seq order. `next` is the stop the
 * button goes to; each press moves past it. Nothing is written back: the opening's read already cleared the list's calls.
 */
export type CallStopCursor = {
  chatId: string
  /** The same object for the whole opening: a press still current when calls join or stops pass. */
  opening: object
  seqs: readonly number[]
  /** The sends (sender:send_group_id) already a stop: the other files of one send are not another. */
  albums: ReadonlySet<string>
  next: number
}

export function startCallStops(chatId: string, seqs: readonly number[]): CallStopCursor {
  return { chatId, opening: {}, seqs: [...new Set(seqs)].sort((a, b) => a - b), albums: new Set(), next: 0 }
}

export function withLiveCalls(cursor: CallStopCursor, calls: readonly LiveCall[]): CallStopCursor {
  let seqs: number[] | null = null
  let albums: Set<string> | null = null
  for (const call of calls) {
    if (call.chatId !== cursor.chatId || (seqs ?? cursor.seqs).includes(call.seq)
      || (call.album && (albums ?? cursor.albums).has(call.album))) continue
    seqs ??= [...cursor.seqs]
    seqs.push(call.seq)
    if (call.album) (albums ??= new Set(cursor.albums)).add(call.album)
  }
  if (!seqs) return cursor
  return { ...cursor, seqs: seqs.sort((a, b) => a - b), albums: albums ?? cursor.albums }
}

export function remainingCallStops(cursor: CallStopCursor | null): number {
  return cursor ? cursor.seqs.length - cursor.next : 0
}

export function currentCallStop(cursor: CallStopCursor | null): number | undefined {
  return cursor ? cursor.seqs[cursor.next] : undefined
}

/** Past the stop at `seq` (reached, or no longer there); a cursor already past it stays as it is. */
export function passCallStop(cursor: CallStopCursor, seq: number): CallStopCursor {
  const at = cursor.seqs.indexOf(seq)
  return at < cursor.next ? cursor : { ...cursor, next: at + 1 }
}
