import type { ImMessageBatch, ImMessageRange } from '../session/shared/core/im-messages'
import { chatDb } from './supabase'
import { messageFromChannelRow, type ChannelMessage } from './channelMessageRow'
import {
  channelMessageWrite, conversationAttached, readConversationEvent, requireConversationCount as count, requireConversationRecord as record,
  ROOM_KINDS, type NumberedEvent, type RoomVersions,
} from './conversationChannel'
import { ingestMessages, readMessageCoverage } from './messageIngest'
import { askPeople, peopleFromRows, type Identity, type PeopleAsk } from './displayIdentity'
import { openedImRepository } from './imRepository'
import { messageWindow, messageWindowGeneration, messageWindowStamp } from './messageWindows'

/**
 * @@@conversation-reads — the three reads of an open conversation (delivery contract §5): open_chat when it opens,
 * events_since when its numbers have a gap, changed_in when a stored range is older than the number it holds. Each
 * answer is in the channel's own row shape, and lands in the store with the event number it is as of (@@@range-ev).
 */

/** open_chat takes at most this many ranges (its own limit). */
const OPEN_RANGES = 50
/** Maximum number of new main-stream messages in the opening answer. */
const OPEN_LATEST = 30

function rows(value: unknown, what: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`${what} is not a list`)
  return value
}

/** `joins`: where each member joined (seq at or below it is from before), for those the server knows it of. */
export type OpenedConversation = { ev: number; latestSeq: number; viewV: number; room: RoomVersions; reads: Record<string, number>; joins?: Record<string, number> }

/** What open_chat answered, as the store writes it: every row it gave, the ranges it confirmed, the tail it read. */
export function openedBatch(chatId: string, viewerId: string, answer: unknown, sent: readonly ImMessageRange[]):
  { batch: ImMessageBatch; opened: OpenedConversation; people: Identity[] } {
  const what = `open_chat answer of ${chatId}`
  const raw = record(answer, what)
  const ev = count(raw, 'ev', what)
  const latestSeq = count(raw, 'latest_seq', what)
  const viewV = count(raw, 'view_v', what)
  const changed = rows(raw.changed, `${what} changed`).map(row => messageFromChannelRow(row, viewerId))
  const latest = raw.latest === null ? null : rows(raw.latest, `${what} latest`).map(row => messageFromChannelRow(row, viewerId))
  for (const message of [...changed, ...latest ?? []]) if (message.chat_id !== chatId) throw new Error(`${what} has another conversation's row`)
  const room = roomVersions(raw.room, what)
  const reads: Record<string, number> = {}, joins: Record<string, number> = {}
  for (const item of rows(raw.reads, `${what} reads`)) {
    const read = record(item, `${what} read`)
    if (typeof read.user_id !== 'string' || !read.user_id) throw new Error(`${what} read requires user_id`)
    reads[read.user_id] = count(read, 'last_read_seq', `${what} read of ${read.user_id}`)
    joins[read.user_id] = count(read, 'joined_seq', `${what} read of ${read.user_id}`)
  }
  const tail = openedTail(chatId, sent, latest, latestSeq, ev, raw.latest_after === undefined ? 0 : count(raw, 'latest_after', what))
  return {
    batch: { writes: [{ type: 'chatAccess', access: { chatId, viewV } }, ...[...changed, ...latest ?? []].map(channelMessageWrite)],
      verified: sent.map(range => ({ ...range, ev })), ranges: tail },
    opened: { ev, latestSeq, viewV, room, reads, joins },
    // Everyone the rows draw (senders, replied-to authors, addressees): their identity cells (@@@identity-cell).
    people: peopleFromRows(rows(raw.people, `${what} people`)),
  }
}

// A short page covers only the interval the server read. Never fill an earlier hole
// when a chat extends an existing range, even if all new rows were hidden from this reader.
function openedTail(chatId: string, sent: readonly ImMessageRange[], latest: ChannelMessage[] | null,
  latestSeq: number, ev: number, after: number): ImMessageRange[] {
  if (after && (!latest || after >= latestSeq || !sent.some(r => r.chatId === chatId && !r.threadRootId && r.toSeq === after)
    || latest.some(row => row.seq <= after || row.seq > latestSeq))) throw new Error('open_chat returned an invalid tail boundary')
  if (!latest || !latestSeq) return []
  const fromSeq = latest.length < OPEN_LATEST ? after + 1 : Math.min(...latest.filter(row => row.message).map(row => row.seq), latestSeq)
  return [{ chatId, threadRootId: null, fromSeq, toSeq: latestSeq, ev }]
}

/**
 * Open a conversation: one request carrying what is stored, so the answer is only what changed since. It carries my
 * view of the conversation too (@@@view-v): if that view changed since the rows were stored (I hid messages for myself),
 * the server answers the conversation as if opened for the first time, and that one answer replaces the stored rows
 * (their drop and the new rows in one write), so the list never shows them emptied, nor hidden rows a second read long.
 * No stored view version means no range can be confirmed. Ask directly for the replacement page instead of
 * sending those ranges first and discarding the answer (the server always answers a numeric view version).
 */
export async function openConversation(viewerId: string, chatId: string): Promise<OpenedConversation> {
  const early = opening
  const match = early?.matches(viewerId, chatId)
  if (match) opening = undefined
  const answer = match ? await early.answer : await askFromStore(viewerId, chatId, readMessageCoverage(viewerId, chatId))
  return land(viewerId, answer)
}

type OpenAnswer = ReturnType<typeof openedBatch> & { sent: PeopleAsk }

async function askFromStore(viewerId: string, chatId: string, coverage: ReturnType<typeof readMessageCoverage>) {
  const { ranges, viewV } = await coverage
  return askOpen(viewerId, chatId, viewV === null ? [] : ranges, viewV)
}

// Only an in-flight read, never a second store. A press can be a scroll or a long press: it reads local
// coverage only. Click capture starts the request before React lays out the old tail. Only the conversation
// reader can take the answer and publish it; a click abandoned before then leaves no data behind.
let opening: { matches: (viewer: string, id: string) => boolean; answer: Promise<OpenAnswer> } | undefined

export function prepareUnreadOpen(viewerId: string, chatId: string): (() => void) | undefined {
  if (conversationAttached(viewerId, chatId) || opening?.matches(viewerId, chatId)) return
  const generation = messageWindowGeneration(viewerId)
  const stamp = messageWindowStamp(viewerId, chatId)
  const matches = (viewer: string, id: string) => viewer === viewerId && id === chatId &&
    generation === messageWindowGeneration(viewer) && stamp === messageWindowStamp(viewer, id)
  const coverage = readMessageCoverage(viewerId, chatId)
  // Rejections stay on the original promise for the reader. A cancelled gesture has no reader.
  void coverage.catch(() => undefined)
  return () => {
    if (!matches(viewerId, chatId) || conversationAttached(viewerId, chatId) || opening?.matches(viewerId, chatId)) return
    const answer = askFromStore(viewerId, chatId, coverage)
    opening = { matches, answer }
    const release = () => { if (opening?.answer === answer) opening = undefined }
    void answer.then(release, release)
  }
}

function hasOpeningPage(viewerId: string, tail: ImMessageRange): boolean {
  if (tail.fromSeq === 1) return true
  const messages = messageWindow(viewerId, tail.chatId) ?? []
  return messages.filter(row => row.seq >= tail.fromSeq && row.seq <= tail.toSeq).length >= OPEN_LATEST
}

async function askOpen(viewerId: string, chatId: string, ranges: readonly ImMessageRange[], viewV: number | null): Promise<OpenAnswer> {
  const stored = [...ranges].sort((a, b) => b.toSeq - a.toSeq).slice(0, OPEN_RANGES)
  const tail = stored.find(range => !range.threadRootId)
  // Only a complete page (or the entire history) can be extended. A sparse range
  // from a jump or a thread alone must still fetch the newest page.
  const extend = viewV !== null && tail && hasOpeningPage(viewerId, tail)
  const sent = askPeople()
  const { data, error } = await chatDb.rpc('open_chat', { p_chat_id: chatId, p_tail_seq: tail?.toSeq ?? 0,
    p_ranges: stored.map(range => ({ from_seq: range.fromSeq, to_seq: range.toSeq, ev: range.ev,
      ...(extend && range === tail ? { extend_tail: true } : {}) })), p_view_v: viewV })
  if (error) throw new Error(error.message)
  const answer = openedBatch(chatId, viewerId, data, stored)
  // Answered from nothing: the stored ranges were not read, so it confirms none of them.
  return { ...viewV !== null && answer.opened.viewV !== viewV ? openedBatch(chatId, viewerId, data, []) : answer, sent }
}

async function land(viewerId: string, { batch, opened, people, sent }: OpenAnswer): Promise<OpenedConversation> {
  // The people first, so the rows paint with their names (a first open no longer waits for a second read).
  if (people.length) await (await openedImRepository(viewerId)).putIdentities(people, sent)
  await ingestMessages(viewerId, batch)
  return opened
}

function roomVersions(value: unknown, what: string): RoomVersions {
  const raw = record(value, `${what} room`)
  return Object.fromEntries(ROOM_KINDS.map(kind => [kind, count(record(raw[kind], `${what} room ${kind}`), 'v', `${what} room ${kind}`)])) as RoomVersions
}

type EventsSince = { events: NumberedEvent[]; truncated: boolean; room?: RoomVersions }

/** events_since's answer in the channel's shapes; `room`, the versions now, where the server says them. */
export function readEventsSince(chatId: string, viewerId: string, answer: unknown): EventsSince {
  const raw = record(answer, 'events_since answer')
  if (typeof raw.truncated !== 'boolean') throw new Error('events_since answer requires truncated')
  const events = rows(raw.events, 'events_since events').map(item => {
    const event = record(item, 'events_since event')
    const read = readConversationEvent(chatId, String(event.event), event, viewerId)
    if (read.kind !== 'message' && read.kind !== 'hidden') throw new Error('events_since gives only numbered events')
    return read
  })
  return { events, truncated: raw.truncated, ...(raw.room === undefined ? {} : { room: roomVersions(raw.room, 'events_since answer') }) }
}

export async function conversationEventsSince(viewerId: string, chatId: string, ev: number): Promise<EventsSince> {
  const { data, error } = await chatDb.rpc('events_since', { p_chat_id: chatId, p_ev: ev })
  if (error) throw new Error(error.message)
  return readEventsSince(chatId, viewerId, data)
}

/** A stored range older than the number the conversation holds: what changed in it since, then it is as of `ev`. */
export async function refreshStoredRange(viewerId: string, range: ImMessageRange, ev: number): Promise<void> {
  const { data, error } = await chatDb.rpc('changed_in', { p_chat_id: range.chatId, p_from_seq: range.fromSeq, p_to_seq: range.toSeq, p_since_ev: range.ev })
  if (error) throw new Error(error.message)
  const changed = rows(data, 'changed_in answer').map(row => messageFromChannelRow(row, viewerId))
  await ingestMessages(viewerId, { writes: changed.map(channelMessageWrite), verified: [{ ...range, ev }] })
}
