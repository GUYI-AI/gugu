import { activityPreviewLabel } from '@gugu/session-chat-ui/activity-preview'
import { chatActor } from '@renderer/lib/chat/actor-identity'
import { chatDisplayName } from '@renderer/lib/chat/chat-name'
import { readChatSummary, resolveChatId, useChatSummaries, useContactAliasMap } from '@/lib/chatSummariesBridge'
import { translateSessionMessage } from '../../localization/locale-store'
import { refreshFailure, retryOf, replica, replicaAccount, useReplica, valueOf, type Reading, type Replica } from '@/lib/replica'
import { useEffect, useState, useSyncExternalStore } from 'react'
import { readIdentityDirectoryBridge } from '@/lib/identityDirectoryBridge'
import { subscribeMessageGone } from '@/lib/messageGone'
import { visibleMessageRows } from '@/lib/messageIngest'
import { chatDb } from '@/lib/supabase'
import { rpc } from '@renderer/lib/ipc'
import { excerpt, type SessionTurnHit, type SessionTurnIndexStatus } from '@shared/core/search'
import { parseAttachmentContent } from '@gugu/core/shared/ui/attachmentModels'
import { parseVoiceAttachmentContent } from '@gugu/core/shared/ui/voiceAttachmentModels'
import { readSelfIdentityBridge } from '@/lib/selfIdentityBridge'
import { renderMentionTokens } from '@renderer/lib/chat/render-mention-tokens'
import { rankPickMatches } from '@/lib/pick/rankMatches'
import { relevance, type RankFacts } from './search-rank'
import type { SearchChip, SearchFacet } from './search-session'
import { composerCardLine } from '@/lib/composerCardCopy'
import { markdownPlainText } from '@/lib/markdownPlainText'
import { subscribeStarChange, watchMessageStars } from '@/lib/messages/messageStar'

/** One page per source: the counts beside the filters are these rows, shown as "100+" when a source returns a full page. */
export const SEARCH_LIMIT = 100

type MessageRow = { id: string; chat_id: string; sender_user_id: string | null; sender_name: string; content_type: string; content: string | null; created_at: string; file_item_id: string | null; seq: number; starred: boolean
  /** The message calls the reader (an @, @all or a reply to them): the database's rule, the one the @me filter uses. */
  mentions_reader: boolean }

export type SearchHit =
  | { kind: 'message'; id: string; group: string; chatId: string; messageId: string; senderId: string | null; sender: string | null; text: string; at: string; file: boolean; fileName: string | null
      /** Where the message sits in its chat (what a star is set by), and whether the reader has starred it. */
      seq: number; starred: boolean }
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
  /** The cloud has not answered for these words. */
  awaitsCloud: boolean
  error: Error | null
  retry?: () => Promise<void>
  sessionIndex?: SessionTurnIndexStatus
  /** Hits and counts are the previous words' while these words' are on their way. */
  stale: boolean
}

const messageSearch = replica({
  name: 'messageSearch',
  scope: 'account',
  networkRead: async ({ postgrest }, owner, query: string, chatId: string | null, from: string | null, starred: boolean, kinds: readonly string[]): Promise<MessageRow[]> => {
    // Words typed on leave this search unshown: its request stops, and the database stops running it.
    // Every filter is the database's (sender, stars, kinds), so a filter finds older messages than the newest page.
    const { data, error } = await postgrest(chatDb.rpc('message_search_as', { p_chat_id: chatId, p_query: query, p_limit: SEARCH_LIMIT,
      p_from: from ? [from] : null, p_starred: starred, p_kinds: kinds.length ? kinds : null }))
    if (error) throw new Error(error.message)
    return visibleMessageRows(owner, data as MessageRow[])
  },
  fresh: 5_000,
  keep: 30_000,
  toldBy: 'events',
  watch: watchMessageStars(() => { void messageSearch.refresh() }),
})

// A star set or removed changes what a search for stars finds, and every row's starred.
subscribeStarChange(() => { void messageSearch.refresh() })

// A cached search can be opened again before its next read. Remove the hidden hit from that answer as soon as the device commits the hide.
subscribeMessageGone((_chatId, _seq, local) => {
  if (!local || replicaAccount().id !== local.accountId) return
  for (const { args, reading } of messageSearch.entries()) {
    if (reading.state === 'value' && reading.value.some(row => row.id === local.messageId)) {
      messageSearch.set(args, reading.value.filter(row => row.id !== local.messageId))
    }
  }
})

const sessionTurnSearch = replica({
  name: 'taskTurnSearch',
  scope: 'account',
  // This computer's own index: answers offline.
  networkMode: 'always',
  read: async (_owner, query: string): Promise<{ hits: SessionTurnHit[]; index: SessionTurnIndexStatus }> => {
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

/** The first main-timeline message (not a system notice, as search leaves them out) of `chatId` sent on or after the local day `day` (YYYY-MM-DD); null when none. */
export async function firstMessageOn(chatId: string, day: string): Promise<string | null> {
  const from = new Date(`${day}T00:00:00`)
  if (Number.isNaN(from.getTime())) throw new Error(`Not a date: ${day}`)
  const accountId = replicaAccount().id
  if (!accountId) throw new Error('Date search requires an account')
  let after = 0
  for (;;) {
    const { data, error } = await chatDb.from('messages_view').select('id,chat_id,seq').eq('chat_id', chatId)
      .is('deleted_at', null).not('deleted_for_user_ids', 'cs', JSON.stringify([accountId])).is('thread_root_id', null)
      .neq('content_type', 'system').gte('created_at', from.toISOString()).gt('seq', after).order('seq', { ascending: true }).limit(SEARCH_LIMIT)
    if (error) throw new Error(error.message)
    const rows = (data ?? []) as { id: string; chat_id: string; seq: number }[]
    const [first] = await visibleMessageRows(accountId, rows)
    if (first || rows.length < SEARCH_LIMIT) return first?.id ?? null
    after = rows[rows.length - 1]!.seq
  }
}

/** Milliseconds of a hit's time: cloud messages are ISO; local task turns are SQLite CURRENT_TIMESTAMP (UTC, no zone). */
export const instant = (at: string) => Date.parse(/[TZ+]/.test(at.slice(10)) ? at : `${at.replace(' ', 'T')}Z`)

/** Who is signed in, as the task workspace learns it (the same bridge its chats read). */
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

function resolveSearchText(text: string, chips: readonly SearchChip[],
  summaries: ReturnType<typeof useChatSummaries>, identities: ReturnType<typeof useIdentities>,
  aliases: ReturnType<typeof useContactAliasMap>) {
  const scopes: SearchChip[] = [...chips]
  let unresolved: string | null = null
  const words: string[] = []
  for (const word of text.trim().split(/\s+/).filter(Boolean)) {
    // A bare `from:` / `in:` is a scope still being picked (the panel lists the candidates): not words to search for.
    const scope = /^(in|from):(.*)$/i.exec(word)
    if (!scope) { words.push(word); continue }
    const [, key, value] = scope
    if (!value) continue
    if (key.toLowerCase() === 'in') {
      const chat = rankPickMatches([...summaries], value, ([, summary]) => [summary.name, summary.alias]).at(0)
      if (chat) scopes.push({ kind: 'in', chatId: chat[0] })
      else unresolved = word
    } else {
      const person = rankPickMatches(Object.entries(identities), value, ([id, identity]) => [identity.display_name, aliases[id]]).at(0)
      if (person) scopes.push({ kind: 'from', userId: person[0], name: person[1].display_name })
      else unresolved = word
    }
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

/** What a message says, as a person reads it: a file's name, a voice message's words, or the text without its markup. */
const messageText = (row: MessageRow, fileName: string | null) => fileName ?? parseVoiceAttachmentContent(row.content)?.transcript
  ?? markdownPlainText(renderMentionTokens(composerCardLine(row.content ?? '')))

function toMessageHit(row: MessageRow, query: string): Extract<SearchHit, { kind: 'message' }> {
  const fileName = parseAttachmentContent(row.content)?.fileName ?? null
  return { kind: 'message', id: `m:${row.id}`, group: row.chat_id, chatId: row.chat_id, messageId: row.id, senderId: row.sender_user_id,
    sender: row.sender_user_id === null ? null : row.sender_name,
    text: excerpt(messageText(row, fileName), query), at: row.created_at, file: row.file_item_id !== null, fileName,
    seq: row.seq, starred: row.starred }
}

function toSessionHit(hit: SessionTurnHit, me: string | null): SearchHit {
  const activity = activityPreviewLabel(hit.activity, { actor: chatActor, viewerId: me ?? undefined, chatName: chatDisplayName,
    chatKind: id => readChatSummary(resolveChatId(id) ?? id)?.kind ?? null, translate: translateSessionMessage })
  return { kind: 'task', id: `t:${hit.sessionId}:${hit.itemId}`, group: `task:${hit.sessionId}`, taskId: hit.sessionId, projectId: hit.projectId,
    title: hit.title, itemId: hit.itemId, role: hit.role, text: activity ?? hit.excerpt, activity: activity !== null, at: hit.at }
}

/** Which tab shows a result: every tab is All filtered by kind, for hits and names alike. */
export const inFacet = (facet: SearchFacet, kind: SearchHit['kind'], file: boolean) =>
  facet === 'all' || (facet === 'task' ? kind === 'task' : kind === 'message' && (facet === 'message' || file))
const answered = <V>(reading: Reading<V>) => reading.state === 'value' && !reading.previous ? reading.value : null

/** Keep results while typing only after this source answered in this scope. A second keystroke
 * before the first scoped answer must not revive the last global result as a placeholder. */
function useSearchReading<A extends unknown[], V>(model: Replica<A, V>, args: A | null, scope: string): Reading<V> {
  const [answeredIn, setAnsweredIn] = useState<string | null>(null)
  const reading = useReplica(model, args, { keepPrevious: answeredIn === scope })
  if (reading.state === 'value' && !reading.previous && answeredIn !== scope) setAnsweredIn(scope)
  return reading
}

/** Merge the cloud messages and this device's indexed session turns: by relevance when searching everywhere, else newest first. */
export function useGlobalSearch(text: string, chips: readonly SearchChip[], facet: SearchFacet, sessions: boolean): SearchView {
  const summaries = useChatSummaries()
  const identities = useIdentities()
  const me = useSelfId()
  const aliases = useContactAliasMap()
  const { query, scopes, unresolved, inChat, inSession, from, kinds, runnable } = resolveSearchText(text, chips, summaries, identities, aliases)
  const messagesApply = runnable && !inSession
  const turnsAnswer = runnable && !!query && sessions && !from && kinds.length === 0
  const turnsApply = turnsAnswer && !inChat
  const scope = JSON.stringify([replicaAccount().id, scopes])
  const fromId = from?.userId ?? null, starred = kinds.includes('starred')
  const kindsAsked = kinds.filter((kind) => kind !== 'starred').sort()
  const messages = useSearchReading(messageSearch, messagesApply ? [query, inChat?.chatId ?? null, fromId, starred, kindsAsked] : null, scope)
  // Read outside in: as well so removing the chip can report what it will add.
  const everywhere = useReplica(messageSearch, messagesApply && query && inChat ? [query, null, fromId, starred, kindsAsked] : null)
  // Read indexed turns even inside a chat so removing the in: chip can report the newly visible turns.
  const turns = useSearchReading(sessionTurnSearch, turnsAnswer ? [query] : null, scope)
  const shownRow = (row: MessageRow) => row.content_type !== 'system'
  const shownTurn = (hit: SessionTurnHit) => !inSession || hit.sessionId === inSession.taskId
  const hiddenHits = () => {
    if (!runnable || !query || !inChat) return null
    const rows = messagesApply ? answered(everywhere) : []
    const hits = turnsAnswer && inFacet(facet, 'task', false) ? answered(turns)?.hits ?? null : []
    if (!rows || !hits) return null
    return {
      count: rows.filter(row => row.chat_id !== inChat.chatId && shownRow(row) && inFacet(facet, 'message', row.file_item_id !== null)).length
        + hits.filter(shownTurn).length,
      capped: Math.max(rows.length, hits.length) >= SEARCH_LIMIT,
    }
  }
  const failure = () => {
    if (messagesApply && messageSearch.key(query, null, null, false, []) === null) {
      return { error: new Error(translateSessionMessage('globalSearch.signedOut')) }
    }
    const failed = [messagesApply && messages, everywhere, turnsApply && turns].find(reading => reading && refreshFailure(reading))
    return failed ? { error: refreshFailure(failed), retry: retryOf(failed) } : { error: null }
  }
  const visible = () => {
    const applied = [messagesApply && messages, turnsApply && turns].filter(reading => reading !== false)
    const pending = applied.some(reading => reading.state === 'unknown')
    const previous = applied.some(reading => reading.state === 'value' && reading.previous)
    const rows = (messagesApply ? valueOf(messages) : undefined) ?? []
    const turnHits = (turnsApply ? valueOf(turns)?.hits : undefined) ?? []
    // Searching everywhere goes by relevance; inside one conversation or task, or with no words, newest first.
    const ranked = !!query && !inChat && !inSession
    const now = Date.now()
    const close = (chatId: string) => { const summary = summaries.get(chatId); return summary?.kind === 'dm' || summary?.pinned === true }
    const score = (facts: RankFacts) => ranked ? relevance(facts, query, now) : 0
    // Parse each timestamp once. Calling instant in the sort comparator would parse O(n log n) timestamps.
    const messageEntries = rows.filter(shownRow).map(row => {
      const hit = toMessageHit(row, query), at = instant(hit.at)
      return { hit, at, score: score({ text: messageText(row, hit.fileName), at, mentionsMe: row.mentions_reader, close: close(row.chat_id) }) }
    })
    const sessionEntries = turnHits.filter(shownTurn).map(turn => {
      const hit = toSessionHit(turn, me), at = instant(hit.at)
      return { hit, at, score: score({ text: turn.excerpt, at, mentionsMe: false, close: false }) }
    })
    const messageHits = messageEntries.map(entry => entry.hit)
    const sessionHits = sessionEntries.map(entry => entry.hit)
    const all = [...messageEntries, ...sessionEntries].sort((a, b) => b.score - a.score || b.at - a.at).map(entry => entry.hit)
    // Hold only nonempty previous results while these words are unanswered.
    // Keep only results that have rows. Reusing an empty result would say nothing found for a query that has not run yet.
    const known = !runnable || (!pending && !(previous && all.length === 0))
    return {
      counts: known ? { all: all.length, message: messageHits.length, task: sessionHits.length, file: messageHits.filter(hit => hit.file).length } : null,
      hits: known || all.length ? all.filter(hit => inFacet(facet, hit.kind, hit.kind === 'message' && hit.file)) : null,
      capped: Math.max(rows.length, turnHits.length) >= SEARCH_LIMIT,
      loading: runnable && (pending || previous),
      stale: runnable && known && previous,
    }
  }
  return { query, scopes, unresolved, ...visible(), elsewhere: hiddenHits(), ...failure(), awaitsCloud: messagesApply && messages.state === 'unknown',
    sessionIndex: turnsApply && turns.state === 'value' ? turns.value.index : undefined }
}
