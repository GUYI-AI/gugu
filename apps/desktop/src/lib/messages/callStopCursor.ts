import type { ChatItem, MessageItem } from '@gugu/core/shared/types/chat'
import { callAlbum, callsMe, type LiveCall } from './liveCalls'

/**
 * @@@call-stop-cursor — the calls the 「↑ New messages」 pill steps through in one opening of a conversation: the first
 * call the list named when it opened, the ones the server gives after it a batch at a time (readNextCalls), and the
 * ones that land while it stays open, in seq order. `next` is the stop the pill goes to; each press moves past it. Nothing is written back: the opening's read
 * already cleared the list's calls.
 */
export type CallStopCursor = {
  chatId: string
  /** The same object for the whole opening: a press still current when calls join or stops pass. */
  opening: object
  seqs: readonly number[]
  /** The sends (sender:send_group_id) already a stop: the other files of one send are not another. */
  albums: ReadonlySet<string>
  next: number
  /** The server's calls are known up to here; `more`: it may hold some after. */
  asked: number
  more: boolean
  /** The list's count for this opening's first call, including any refresh before the opening read clears it. */
  calls: number
  /** Stops seen on screen before the cursor reached them: out of `seqs`, and never a stop again. */
  seen: ReadonlySet<number>
  /** This opening's first call, as it opened: a later count belongs to it only if it starts here. */
  first: number | null
  /** The `through` of the opening's own count. A call past it is in a later count or not depending on the order the list's
   * channels delivered it (listRowAttention drops the smaller of two out-of-order events). */
  opened: number
  /** `calls` counts the calls up to this seq, the tail of the snapshot it came from: only those passed or seen take one off. */
  through: number
}

export function startCallStops(chatId: string, firstCall: number | null, calls = 0, through = Number.POSITIVE_INFINITY): CallStopCursor {
  return { chatId, opening: {}, seqs: firstCall === null ? [] : [firstCall], albums: new Set(), next: 0,
    asked: firstCall ?? 0, more: firstCall !== null, calls, seen: new Set(), first: firstCall, through, opened: through }
}

/** The server's next batch after `cursor.asked`; fewer than `batch` means it holds no more. */
export function withServerCalls(cursor: CallStopCursor, seqs: readonly number[], batch: number): CallStopCursor {
  const known = new Set(cursor.seqs)
  const added = seqs.filter(seq => !known.has(seq) && !cursor.seen.has(seq))
  return { ...cursor, seqs: added.length ? [...cursor.seqs, ...added].sort((a, b) => a - b) : cursor.seqs,
    asked: seqs.length ? seqs[seqs.length - 1]! : cursor.asked, more: seqs.length === batch }
}

/**
 * The last seq a list row's `calls` covers: its public tail, or a later call that reached only me (a whisper in a group
 * moves the calls and `latest_call`, never the group's tail).
 */
export function callsThrough(chat: Pick<ChatItem, 'next_message_seq' | 'latest_call'>): number {
  return Math.max(chat.next_message_seq - 1, chat.latest_call?.seq ?? 0)
}

/** A later count for the same opening (same first call), from a snapshot reaching `through`: it may only grow the count. */
export function retainOpeningCount(cursor: CallStopCursor, count: number, through: number): CallStopCursor {
  return cursor.more && count > cursor.calls ? { ...cursor, calls: count, through } : cursor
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
  return { ...cursor, seqs: seqs.sort((a, b) => a - b), albums: albums ?? cursor.albums }
}

/**
 * The stops still ahead: those known, or while the server may hold more, the list's count less the calls it counted that
 * were passed or seen. A call past the count's snapshot was never in it, and a possible next page is not a call.
 */
export function remainingCallStops(cursor: CallStopCursor | null): number {
  if (!cursor) return 0
  const known = cursor.seqs.length - cursor.next
  if (!cursor.more) return known
  const counted = (seq: number) => seq <= cursor.through
  const taken = cursor.seqs.slice(0, cursor.next).filter(counted).length + [...cursor.seen].filter(counted).length
  return Math.max(known, cursor.calls - taken)
}

/** Between pages use the next actual call in the loaded window, not the ordinary message after the last stop.
 * Its position is provisional: a press still asks for the page in case an earlier stop lies outside the window. */
export function currentCallStop(cursor: CallStopCursor | null, messages: readonly MessageItem[] = [], viewer?: string | null): number | undefined {
  const known = cursor?.seqs[cursor.next]
  if (!cursor || !viewer || !needsServerCalls(cursor) || !remainingCallStops(cursor)) return known
  let passedAlbum: string | undefined
  for (const row of messages) {
    if (row.chat_id !== cursor.chatId) continue
    if (row.seq === cursor.asked) passedAlbum = callAlbum(row)
    if (row.seq > cursor.asked && (known === undefined || row.seq < known) && callsMe(row, viewer) && !cursor.seen.has(row.seq)
      && (!passedAlbum || callAlbum(row) !== passedAlbum)) return row.seq
  }
  return known
}

/**
 * Every call ahead that the reader may see before a press reaches it: the known stops from the cursor on and, while the
 * server may hold more, the loaded calls past what it answered (a send of files once). Seen, each leaves the count.
 */
export function callStopsAhead(cursor: CallStopCursor | null, messages: readonly MessageItem[], viewer?: string | null): number[] {
  if (!cursor) return []
  const ahead = new Set(cursor.seqs.slice(cursor.next))
  if (!viewer || !cursor.more) return [...ahead]
  const albums = new Set(cursor.albums)
  for (const row of messages) {
    if (row.chat_id !== cursor.chatId) continue
    const album = callAlbum(row)
    if (album && (row.seq === cursor.asked || cursor.seen.has(row.seq))) albums.add(album)
    if (row.seq <= cursor.asked || cursor.seen.has(row.seq) || !callsMe(row, viewer) || (album && albums.has(album))) continue
    if (album) albums.add(album)
    ahead.add(row.seq)
  }
  return [...ahead].sort((a, b) => a - b)
}

/**
 * The count leans on a call past the opening's own snapshot (seen or passed): whether a later count held it is not known,
 * so subtracting it may take off an older call still ahead. While the server may hold more, it says which remain.
 */
export function countNeedsServer(cursor: CallStopCursor): boolean {
  return cursor.more && [...cursor.seen, ...cursor.seqs.slice(0, cursor.next)].some(seq => seq > cursor.opened)
}

/** The press has to ask the server first: nothing known is ahead, or what is ahead lies past what the server answered. */
export function needsServerCalls(cursor: CallStopCursor): boolean {
  if (!cursor.more) return false
  const stop = cursor.seqs[cursor.next]
  return stop === undefined || stop > cursor.asked
}

/** Past the stop at `seq` (reached, or no longer there); a cursor already past it stays as it is. */
export function passCallStop(cursor: CallStopCursor, seq: number): CallStopCursor {
  const at = cursor.seqs.indexOf(seq)
  return at < cursor.next ? cursor : { ...cursor, next: at + 1 }
}

/**
 * The stop at `seq` was seen on screen (@@@row-placement) before a press reached it: it is no longer a stop. A provisional
 * stop the server has not answered for yet is remembered too, so its batch does not bring it back.
 */
export function seeCallStop(cursor: CallStopCursor, seq: number): CallStopCursor {
  const at = cursor.seqs.indexOf(seq)
  if ((at >= 0 && at < cursor.next) || cursor.seen.has(seq)) return cursor
  return { ...cursor, seqs: at < 0 ? cursor.seqs : cursor.seqs.filter(stop => stop !== seq), seen: new Set(cursor.seen).add(seq) }
}
