import type { ChatItem, MessageItem } from '@gugu/core/shared/types/chat'
import { callAlbum, callsMe, type LiveCall } from './liveCalls'

/**
 * @@@call-stop-cursor — the calls the 「↑ New messages」 pill steps through in one opening of a conversation, in seq order:
 * the server's calls from the first one the list named when it opened (openingCalls, one answer per opening), and the
 * ones that land while it stays open. A call seen on screen or reached by a press is taken and never a stop again. The
 * pill counts only this: no count the list keeps is ever subtracted from, so no number is drawn the server has not given
 * (the list's red number counts unread calls, the pill the calls of this opening not yet on screen: two quantities).
 * Nothing is written back: the opening's read already cleared the list's calls.
 */
export type CallStopCursor = {
  chatId: string
  /** The same object for the whole opening: a press still current when calls join or stops are taken. */
  opening: object
  /** This opening's first call, null for none (or dismissed), and the conversation's tail as it opened (callsThrough):
   * together they name the server's answer for this opening. */
  first: number | null
  tail: number
  /** Calls that landed on the open conversation since it opened. */
  live: readonly number[]
  /** The sends (sender:send_group_id) already a live stop: the other files of one send are not another. */
  albums: ReadonlySet<string>
  /** Calls seen on screen or reached by a press. */
  taken: ReadonlySet<number>
}

export function startCallStops(chatId: string, first: number | null, tail = 0): CallStopCursor {
  return { chatId, opening: {}, first, tail, live: [], albums: new Set(), taken: new Set() }
}

/**
 * The last seq a list row's calls cover: its public tail, or a later call that reached only me (a whisper in a group
 * moves the calls and `latest_call`, never the group's tail).
 */
export function callsThrough(chat: Pick<ChatItem, 'next_message_seq' | 'latest_call'>): number {
  return Math.max(chat.next_message_seq - 1, chat.latest_call?.seq ?? 0)
}

export function withLiveCalls(cursor: CallStopCursor, calls: readonly LiveCall[]): CallStopCursor {
  let live: number[] | null = null
  let albums: Set<string> | null = null
  for (const call of calls) {
    if (call.chatId !== cursor.chatId || (live ?? cursor.live).includes(call.seq) || cursor.taken.has(call.seq)
      || (call.album && (albums ?? cursor.albums).has(call.album))) continue
    ;(live ??= [...cursor.live]).push(call.seq)
    if (call.album) (albums ??= new Set(cursor.albums)).add(call.album)
  }
  return live ? { ...cursor, live, albums: albums ?? cursor.albums } : cursor
}

/** The stops left, in seq order; null while the server has not answered for this opening's calls. */
export function callStops(cursor: CallStopCursor | null, answer: readonly number[] | undefined): number[] | null {
  if (!cursor) return []
  if (cursor.first !== null && !answer) return null
  return [...new Set([...answer ?? [], ...cursor.live])].filter(seq => !cursor.taken.has(seq)).sort((a, b) => a - b)
}

/**
 * Every call the reader may see before a press reaches it: the stops and, until the server answers, the loaded calls from
 * the first one on (a send of files once), so a call seen while the answer is on its way is not counted when it lands.
 */
export function callStopsAhead(cursor: CallStopCursor | null, answer: readonly number[] | undefined, messages: readonly MessageItem[], viewer?: string | null): number[] {
  const stops = callStops(cursor, answer)
  if (!cursor || stops) return stops ?? []
  const ahead = new Set(cursor.live.filter(seq => !cursor.taken.has(seq)))
  const albums = new Set<string>()
  for (const row of messages) {
    if (!viewer || row.chat_id !== cursor.chatId || row.seq < cursor.first! || !callsMe(row, viewer)) continue
    const album = callAlbum(row)
    if (album && albums.has(album)) continue
    if (album) albums.add(album)
    if (!cursor.taken.has(row.seq)) ahead.add(row.seq)
  }
  return [...ahead].sort((a, b) => a - b)
}

/** The call at `seq` was seen on screen (@@@row-placement) or reached by a press: it is no longer a stop. */
export function takeCallStop(cursor: CallStopCursor, seq: number): CallStopCursor {
  return cursor.taken.has(seq) ? cursor : { ...cursor, taken: new Set(cursor.taken).add(seq) }
}
