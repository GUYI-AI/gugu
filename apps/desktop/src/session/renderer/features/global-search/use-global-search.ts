import { activityPreviewLabel } from '@gugu/session-chat-ui/activity-preview'
import { chatActor } from '@renderer/lib/chat/actor-identity'
import { chatDisplayName } from '@renderer/lib/chat/chat-name'
import { readChatSummary, resolveChatId } from '@/lib/chatSummariesBridge'
import { translateSessionMessage } from '../../localization/locale-store'
import { readSignal, refreshFailure, replica, useReplica, valueOf, type Reading } from '@/lib/replica'
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { useChatSummaries } from '@/lib/chatSummariesBridge'
import { readIdentityDirectoryBridge } from '@/lib/identityDirectoryBridge'
import { chatDb } from '@/lib/supabase'
import { rpc } from '@renderer/lib/ipc'
import { excerpt, type SessionTurnHit, type SessionTurnIndexStatus } from '@shared/core/search'
import { parseAttachmentContent } from '@gugu/core/shared/ui/attachmentModels'
import { readSelfIdentityBridge } from '@/lib/selfIdentityBridge'
import { renderMentionTokens } from '@renderer/lib/chat/render-mention-tokens'
import { rankPaletteMatches } from '../command-palette/palette-rank'
import type { SearchChip, SearchFacet, SearchKind } from './search-session'
import { useNetworkOnline } from '@/hooks/useNetworkOnline'
import { composerCardLine } from '@/lib/composerCardCopy'
import { markdownPlainText } from '@/lib/markdownPlainText'

/** One page per source: the counts beside the filters are these rows, shown as "100+" when a source returns a full page. */
export const SEARCH_LIMIT = 100

type MessageRow = { id: string; chat_id: string; sender_user_id: string | null; sender_name: string; content_type: string; content: string | null; created_at: string; file_item_id: string | null }

export type SearchHit =
  | { kind: 'message'; id: string; group: string; chatId: string; messageId: string; senderId: string | null; sender: string | null; text: string; at: string; file: boolean; fileName: string | null }
  | { kind: 'task'; id: string; group: string; taskId: string; projectId: string; title: string; itemId: string; role: 'user' | 'assistant'; text: string; at: string; activity?: boolean }

export interface SearchView {
  /** What is searched for once in: / from: are taken out of the typed text. */
  query: string
  /** The chips plus whatever the typed in: / from: resolved to. */
  scopes: SearchChip[]
  /** A typed in: / from: that matches nothing. */
  unresolved: string | null
  /** null: a source the search asks has not answered yet (❌ an empty list or a 0 in the meantime). */
  hits: SearchHit[] | null
  counts: Record<SearchFacet, number> | null
  capped: boolean
  /** With an in: chip: how many hits the same words have in every other conversation (null: not counted yet). */
  elsewhere: { count: number; capped: boolean } | null
  loading: boolean
  error: Error | null
  sessionIndex?: SessionTurnIndexStatus
  /** Hits and counts are the previous words' while these words' are on their way. */
  stale: boolean
}

const messageSearch = replica({
  name: 'messageSearch',
  scope: 'account',
  read: async (_owner, query: string, chatId: string | null, _clears: string): Promise<MessageRow[]> => {
    // Words typed on leave this search unshown: its request stops, and the database stops running it.
    const { data, error } = await chatDb.rpc('message_search_as', { p_chat_id: chatId, p_query: query, p_limit: SEARCH_LIMIT }).abortSignal(readSignal())
    if (error) throw new Error(error.message)
    return data as MessageRow[]
  },
  fresh: 5_000,
  keep: 30_000,
})

const sessionTurnSearch = replica({
  name: 'taskTurnSearch',
  scope: 'account',
  // This computer's own index: answers offline.
  networkMode: 'always',
  read: async (_owner, query: string, _clears: string): Promise<{ hits: SessionTurnHit[]; index: SessionTurnIndexStatus }> => {
    const [index, hits] = await Promise.all([
      rpc.search.taskTurnIndexStatus(),
      rpc.search.taskTurns({ query, limit: SEARCH_LIMIT }),
    ])
    return { index, hits }
  },
  fresh: 5_000,
  keep: 30_000,
  refreshEvery: (value) => value?.index.state === 'preparing' ? 2_000 : false,
})

/** Which quick-filter kinds a message is: a picture or video, any other file, a link, or one that @-mentions `me`. */
export function messageKinds(row: Pick<MessageRow, 'content_type' | 'content' | 'file_item_id'>, me: string | null): Set<SearchKind> {
  const kinds = new Set<SearchKind>()
  const content = row.content ?? ''
  if (row.content_type === 'attachment' || row.file_item_id !== null) {
    const attachment = parseAttachmentContent(content)
    kinds.add(attachment?.kind === 'image' || /\.(mp4|mov|m4v|webm|mkv)$/i.test(attachment?.fileName ?? '') ? 'media' : 'file')
  } else if (/https?:\/\/\S/i.test(content)) kinds.add('link')
  if (me && content.includes(`user:${me}`)) kinds.add('mention')
  return kinds
}

/** The first main-timeline message (not a system notice, as search leaves them out) of `chatId` sent on or after the local day `day` (YYYY-MM-DD); null when none. */
export async function firstMessageOn(chatId: string, day: string): Promise<string | null> {
  const from = new Date(`${day}T00:00:00`)
  if (Number.isNaN(from.getTime())) throw new Error(`Not a date: ${day}`)
  const { data, error } = await chatDb.from('messages_view').select('id').eq('chat_id', chatId).is('deleted_at', null).is('thread_root_id', null)
    .neq('content_type', 'system').gte('created_at', from.toISOString()).order('seq', { ascending: true }).limit(1)
  if (error) throw new Error(error.message)
  return (data as { id: string }[] | null)?.[0]?.id ?? null
}

/** Milliseconds of a hit's time: cloud messages are ISO; local task turns are SQLite CURRENT_TIMESTAMP (UTC, no zone). */
export const instant = (at: string) => Date.parse(/[TZ+]/.test(at.slice(10)) ? at : `${at.replace(' ', 'T')}Z`)

/** Who is signed in, as the task workspace learns it (the same bridge its chats read): for the @me filter. */
export function useSelfId(): string | null {
  const bridge = readSelfIdentityBridge()
  return useSyncExternalStore((listener) => bridge?.subscribe(listener) ?? (() => {}), () => bridge?.getSnapshot()?.userId ?? null)
}

export function useIdentities() {
  const bridge = readIdentityDirectoryBridge()
  const [snapshot, setSnapshot] = useState(() => bridge?.getSnapshot() ?? null)
  useEffect(() => bridge?.subscribe(() => setSnapshot(bridge.getSnapshot())), [bridge])
  return snapshot ?? {}
}

/**
 * The global search panel's data: chat messages from the cloud (chat.message_search_as, every conversation or one) and
 * what was said in local tasks (search.taskTurns, only where this device has tasks). Both come newest first, so the
 * merged list is newest first too; there is no other order.
 */
export function useGlobalSearch(text: string, chips: readonly SearchChip[], facet: SearchFacet, sessions: boolean): SearchView {
  const summaries = useChatSummaries()
  const identities = useIdentities()
  const me = useSelfId()
  const online = useNetworkOnline()
  const search = resolveSearchText(text, chips, summaries, identities)
  const sources = useSearchSources(search, summaries, sessions, online)
  const matches = collectSearchMatches(search, sources, me)
  return searchView(search, sources, matches, facet)
}

function resolveSearchText(
  text: string,
  chips: readonly SearchChip[],
  summaries: ReturnType<typeof useChatSummaries>,
  identities: ReturnType<typeof useIdentities>,
) {
  const scopes: SearchChip[] = [...chips]
  let unresolved: string | null = null
  const words: string[] = []
  for (const word of text.trim().split(/\s+/).filter(Boolean)) {
    // A bare `from:` / `in:` is a scope still being picked (the panel lists the candidates): not words to search for.
    if (/^(in|from):$/i.test(word)) continue
    const [, key, value] = /^(in|from):(.+)$/i.exec(word) ?? []
    if (key?.toLowerCase() === 'in') {
      const chat = rankPaletteMatches([...summaries], value!, ([, summary]) => [summary.name, summary.alias])[0]
      if (chat) scopes.push({ kind: 'in', chatId: chat[0] })
      else unresolved = word
    } else if (key?.toLowerCase() === 'from') {
      const person = rankPaletteMatches(Object.entries(identities), value!, ([, identity]) => [identity.display_name])[0]
      if (person) scopes.push({ kind: 'from', userId: person[0], name: person[1].display_name })
      else unresolved = word
    } else words.push(word)
  }
  const query = words.join(' ')
  const inChat = scopes.find((chip) => chip.kind === 'in')
  const inSession = scopes.find((chip) => chip.kind === 'in-task')
  const from = scopes.find((chip) => chip.kind === 'from')
  const kinds = scopes.flatMap((chip) => chip.kind === 'type' ? [chip.type] : [])
  // A quick filter (a sender or a kind of message) is a search on its own: no words means every message, newest first.
  const runnable = (!!query || !!from || kinds.length > 0) && !unresolved
  return { query, scopes, unresolved, inChat, inSession, from, kinds, runnable }
}

type SearchRequest = ReturnType<typeof resolveSearchText>

function useSearchSources(
  { query, inChat, inSession, from, kinds, runnable }: SearchRequest,
  summaries: ReturnType<typeof useChatSummaries>,
  sessions: boolean,
  online: boolean,
) {
  const boundaries = useMemo(() => [...summaries].flatMap(([id, chat]) => chat.historyClearedAt
    ? [[id, chat.historyClearedAt] as const] : []).sort(([left], [right]) => left.localeCompare(right)), [summaries])
  // Part of every search's arguments: a clear (here, another window, another device) is a new search, ❌ the cached
  // answer or one already on its way. Hiding a chat keeps the same history and the same search.
  const clears = JSON.stringify(boundaries)

  const messagesApply = runnable && !inSession
  // Task turns answer words alone (no sender, no kind of message). An in: chip leaves them out of the list, but they
  // are still read: dropping the chip lists them, so the line counting what the chip hides counts them too.
  const turnsAnswer = runnable && !!query && sessions && !from && kinds.length === 0
  const turnsApply = turnsAnswer && !inChat
  const messages = useReplica(messageSearch, messagesApply ? [query, inChat ? inChat.chatId : null, clears] : null, { keepPrevious: true })
  // The same words everywhere, for the line that says how many more the in: chip is hiding (the unscoped search).
  const everywhere = useReplica(messageSearch, messagesApply && query && inChat ? [query, null, clears] : null, { keepPrevious: true })
  const turns = useReplica(sessionTurnSearch, turnsAnswer ? [query, clears] : null, { keepPrevious: true })
  return { messages, everywhere, turns, messagesApply, turnsApply, turnsAnswer, unasked: messageSearchUnavailable(messagesApply, query, clears, online, messages) }
}

function messageSearchUnavailable(messagesApply: boolean, query: string, clears: string, online: boolean, messages: Reading<MessageRow[]>) {
  // Messages that cannot be asked now are said (❌ placeholders for ever): no account to search for, or the cloud offline.
  return !messagesApply ? null : messageSearch.key(query, null, clears) === null ? 'globalSearch.signedOut' as const
    : !online && messages.state === 'unknown' ? 'globalSearch.offline' as const : null
}

type SearchSources = ReturnType<typeof useSearchSources>

function collectSearchMatches({ query, from, kinds, inSession }: SearchRequest, { messages, turns, messagesApply, turnsApply }: SearchSources, me: string | null) {
  const shownRow = (row: MessageRow) => row.content_type !== 'system' && (!from || row.sender_user_id === from.userId)
    && (kinds.length === 0 || kinds.every((kind) => messageKinds(row, me).has(kind)))
  const applied = [...(messagesApply ? [messages] : []), ...(turnsApply ? [turns] : [])]
  const pending = applied.some((reading) => reading.state === 'unknown')
  // A reading held from the previous words while these words' are on their way (`keepPrevious`).
  const stale = applied.some((reading) => reading.state === 'value' && reading.previous)
  const messageRows = (messagesApply ? valueOf(messages) : undefined) ?? []
  const turnHits = (turnsApply ? valueOf(turns)?.hits : undefined) ?? []
  const messageHits = messageRows.filter(shownRow).map((row) => toMessageHit(row, query))
  const sessionHits = turnHits
    .filter((hit) => !inSession || hit.sessionId === inSession.taskId)
    .map((hit) => toSessionHit(hit, me))
  // `instant` 是正则 + Date.parse:放进比较器里等于每次排序都付 O(n log n) 遍解析的费用。
  const all = [...messageHits, ...sessionHits]
    .map((hit) => ({ hit, at: instant(hit.at) }))
    .sort((a, b) => b.at - a.at)
    .map((entry) => entry.hit)
  const counts: Record<SearchFacet, number> = {
    all: all.length,
    message: messageHits.length,
    task: sessionHits.length,
    file: countFileHits(messageHits),
  }
  return { all, counts, pending, stale, shownRow, capped: hasFullPage(messageRows, turnHits) }
}

function countFileHits(hits: SearchHit[]): number {
  return hits.filter((hit) => hit.kind === 'message' && hit.file).length
}

function toMessageHit(row: MessageRow, query: string): SearchHit {
  const fileName = parseAttachmentContent(row.content)?.fileName ?? null
  return { kind: 'message', id: `m:${row.id}`, group: row.chat_id, chatId: row.chat_id, messageId: row.id, senderId: row.sender_user_id,
    sender: row.sender_user_id === null ? null : row.sender_name,
    text: excerpt(fileName ?? markdownPlainText(renderMentionTokens(composerCardLine(row.content ?? ''))), query), at: row.created_at, file: row.file_item_id !== null, fileName }
}

function toSessionHit(hit: SessionTurnHit, me: string | null): SearchHit {
  const activity = activityPreviewLabel(hit.activity, { actor: chatActor, viewerId: me ?? undefined, chatName: chatDisplayName,
    chatKind: id => readChatSummary(resolveChatId(id) ?? id)?.kind ?? null, translate: translateSessionMessage })
  return { kind: 'task', id: `t:${hit.sessionId}:${hit.itemId}`, group: `task:${hit.sessionId}`, taskId: hit.sessionId, projectId: hit.projectId,
    title: hit.title, itemId: hit.itemId, role: hit.role, text: activity ?? hit.excerpt, activity: activity !== null, at: hit.at }
}

function hasFullPage(messages: readonly MessageRow[], turns: readonly SessionTurnHit[]): boolean {
  return messages.length >= SEARCH_LIMIT || turns.length >= SEARCH_LIMIT
}

function matchesFacet(facet: SearchFacet, kind: SearchHit['kind'], file: boolean): boolean {
  return facet === 'all' || (facet === 'task' ? kind === 'task' : kind === 'message' && (facet === 'message' || file))
}

function currentAnswer<V>(reading: Reading<V>) {
  return reading.state === 'value' && !reading.previous ? reading.value : null
}

function hiddenSearchMatches(
  { runnable, query, inChat, inSession }: SearchRequest,
  { messagesApply, everywhere, turnsAnswer, turns }: SearchSources,
  shownRow: (row: MessageRow) => boolean,
  facet: SearchFacet,
): SearchView['elsewhere'] {
  // What the in: chip hides is what dropping it adds, in the facet that stays: the other conversations' messages and the
  // task turns. Counted from these words' own answers only (❌ the previous words' while these are on their way).
  const everywhereRows = messagesApply ? currentAnswer(everywhere) : []
  const everywhereTurns = turnsAnswer && matchesFacet(facet, 'task', false) ? currentAnswer(turns)?.hits ?? null : []
  if (!everywhereRows || !everywhereTurns) return null
  const hidden = [
    ...everywhereRows.filter((row) => row.chat_id !== inChat?.chatId && shownRow(row) && matchesFacet(facet, 'message', row.file_item_id !== null)),
    ...everywhereTurns.filter((hit) => !inSession || hit.sessionId === inSession.taskId),
  ]
  return runnable && query && inChat ? { count: hidden.length, capped: hasFullPage(everywhereRows, everywhereTurns) } : null
}

function searchFailure({ unasked, messagesApply, messages, everywhere, turnsApply, turns }: SearchSources): Error | null {
  return unasked ? new Error(translateSessionMessage(unasked)) : (messagesApply ? refreshFailure(messages) : null) ?? refreshFailure(everywhere) ?? (turnsApply ? refreshFailure(turns) : null)
}

function visibleHits({ runnable }: SearchRequest, all: SearchHit[], known: boolean, facet: SearchFacet): SearchView['hits'] {
  const shown = facet === 'all' ? all : all.filter((hit) => matchesFacet(facet, hit.kind, hit.kind === 'message' && hit.file))
  return !runnable ? [] : known ? shown : null
}

function searchView(
  search: SearchRequest,
  sources: SearchSources,
  { all, counts, pending, stale, shownRow, capped }: ReturnType<typeof collectSearchMatches>,
  facet: SearchFacet,
): SearchView {
  const { runnable, query, scopes, unresolved } = search
  const { turnsApply, turns } = sources
  // Only results with rows are held: an empty one held would say 「nothing found」 for words not searched yet.
  const known = !runnable || (!pending && !(stale && all.length === 0))
  return {
    query, scopes, unresolved,
    hits: visibleHits(search, all, known, facet),
    counts: !runnable ? { all: 0, message: 0, task: 0, file: 0 } : known ? counts : null,
    capped,
    elsewhere: hiddenSearchMatches(search, sources, shownRow, facet),
    loading: runnable && (pending || stale),
    error: searchFailure(sources),
    sessionIndex: turnsApply && turns.state === 'value' ? turns.value.index : undefined,
    stale: runnable && known && stale,
  }
}
