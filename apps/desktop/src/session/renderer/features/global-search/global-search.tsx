import { IdentityPlaceholder } from '@/components/IdentityPlaceholder'
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import { GrowingList, type GrowingListWindow } from '@gugu/session-ui/react/growing-list'
import { observer } from 'mobx-react-lite'
import { Avatar } from '@/components/Avatar'
import { SectionLabel } from '@/components/ui/SectionLabel'
import { useAvatarIdentity } from '@/lib/avatarIdentity'
import { AtSign, Clock, FileText, History, Image, Link, Users, X } from '@/lib/icons'
import { FileMark } from '@gugu/session-ui/file-mark'
import { useChatSummaries } from '@/lib/chatSummariesBridge'
import { followLink } from '@/lib/guguLinks'
import { UI_EVENTS } from '@/lib/uiEvents'
import { messageForUser } from '@/lib/userFacingError'
import { askSessionReveal } from '@/hooks/useSourceMessageReveal'
import { askFlashWords } from '@/lib/sourceMessageReveal'
import { conversationLink } from '@gugu/core/shared/ui/guguLink'
import { messageQuoteLink } from '@gugu/core/shared/ui/messageQuote'
import { Shortcut } from '@renderer/lib/ui/shortcut'
import { useSessionMessages, type SessionTranslate } from '@renderer/localization/use-session-messages'
import { cn } from '@renderer/utils/utils'
import { Unknown } from '@/components/ui/Unknown'
import { EVERYWHERE, forgetSearches, recentSearches, rememberSearch, updateSearchSession, useSearchSession, type SearchChip, type SearchFacet, type SearchKind } from './search-session'
import { firstMessageOn, instant, SEARCH_LIMIT, useGlobalSearch, type SearchHit, type SearchView } from './use-global-search'
import { scopeTokenAt, useScopeCandidates, type ScopeCandidate } from './search-token-candidates'
import { CANDIDATE_FACE_PX, ChatFace, FIELD_INPUT_CLASS, Highlighted, PANEL_CLASS, PanelHints, PersonFace, ResultRow, SearchFieldRow } from './search-panel-parts'
import { sessionAgentBindings } from '../sessions/stores/session-agent-bindings'
import { openConversation, openIdentity, useNameMatches } from '../command-palette/palette-chats'
import { isImeComposing } from '@/lib/ime'

const ResultAvatar = observer(function ResultAvatar({ hit, name }: { hit: SearchHit; name: string }) {
  const system = hit.kind === 'message' && hit.sender === null
  const file = hit.kind === 'message' && hit.file
  const senderId = hit.kind === 'message' ? (system || file ? '' : hit.senderId ?? '')
    : hit.role === 'assistant' ? sessionAgentBindings.bindingFor(hit.taskId)?.agentUserId ?? '' : ''
  const identity = useAvatarIdentity(senderId)
  return system ? <IdentityPlaceholder className="mt-1" /> : (
    <span className="mt-1 grid h-5 w-5 shrink-0 place-items-center rounded-full bg-foreground/[0.07] text-[length:var(--font-caption)] font-medium text-foreground/55">
      {file ? <FileMark name={hit.kind === 'message' ? hit.fileName ?? '' : ''} size={12} /> : senderId
        ? <Avatar name={identity?.display_name ?? name} avatarUrl={identity?.avatar} seed={senderId} size={20} isAgent={identity?.type === 'agent'} />
        : Array.from(name)[0]}
    </span>
  )
})

// @@@search-line-height - where the lines not mounted yet go (every mounted line is measured). A scope line is 34 px; a hit is
// 58 px with one line of text and 78 px with two (line-clamp-2). Whether the text wraps is guessed from its width at 14 px
// (a wide CJK character ≈ 14 px, any other ≈ 7) against the text column: the list minus its padding and the row's (2 × 8 each),
// the avatar (20) and the gap (10).
const SCOPE_LINE_HEIGHT = 34
function hitHeight(text: string, list: HTMLElement | null): number {
  let width = 0
  for (const char of text) width += char.codePointAt(0)! >= 0x2e80 ? 14 : 7
  return list && width > list.clientWidth - 62 ? 78 : 58
}

const NAMED_LIMIT = 5

function formatWhen(iso: string): string {
  const date = new Date(instant(iso))
  const now = new Date()
  return new Intl.DateTimeFormat(undefined, date.toDateString() === now.toDateString() ? { hour: '2-digit', minute: '2-digit' }
    : date.getFullYear() === now.getFullYear() ? { month: 'short', day: 'numeric' } : { year: 'numeric', month: 'short', day: 'numeric' }).format(date)
}

/**
 * Go to where a hit was said: a chat message through its conversation link, a task turn through the task's reveal;
 * `beside` (a Ctrl/Cmd pick) puts a task beside what the screen view shows (a message opens in its conversation).
 */
function openHit(hit: SearchHit, words = '', beside = false): void {
  if (hit.kind === 'message') { askFlashWords(hit.messageId, words); followLink(conversationLink(hit.chatId, hit.messageId)); return }
  askSessionReveal(hit.taskId, messageQuoteLink({ kind: 'session', sessionId: hit.taskId, itemId: hit.itemId }))
  followLink({ kind: 'session', sessionId: hit.taskId, projectId: hit.projectId, ...(beside ? { beside: true as const } : {}) })
  window.dispatchEvent(new CustomEvent(UI_EVENTS.chatAsked))
}


type SearchGroup = { key: string; label: string; session: boolean; scope: SearchChip; hits: SearchHit[] }
type SearchLine = { kind: 'scope'; group: SearchGroup } | { kind: 'hit'; hit: SearchHit }
type SearchNameRow = ReturnType<typeof searchNameRows>[number]
type SearchSelection = ReturnType<typeof searchSelection>
type ScopeToken = NonNullable<ReturnType<typeof scopeTokenAt>>
type ChatSummaries = ReturnType<typeof useChatSummaries>
type QuickFilter = { key: string; icon: ReactNode; label: string; run: (target: HTMLElement) => void; scoped?: boolean }

function searchChipLabel(chip: SearchChip, chatName: (chatId: string) => string, translate: SessionTranslate): string {
  return chip.kind === 'in' ? chatName(chip.chatId) : chip.kind === 'in-task' ? chip.title : chip.kind === 'type' ? translate(`globalSearch.kind.${chip.type}`) : chip.name
}

function groupSearchResults(view: SearchView, chatName: (chatId: string) => string) {
  const groups: SearchGroup[] = []
  if (view.hits) for (const hit of view.hits) {
    let group = groups.find((existing) => existing.key === hit.group)
    if (!group) {
      group = hit.kind === 'task'
        ? { key: hit.group, label: hit.title, session: true, scope: { kind: 'in-task', taskId: hit.taskId, title: hit.title }, hits: [] }
        : { key: hit.group, label: chatName(hit.chatId), session: false, scope: { kind: 'in', chatId: hit.chatId }, hits: [] }
      groups.push(group)
    }
    group.hits.push(hit)
  }
  const ordered = groups.flatMap((group) => group.hits)
  const scoped = view.scopes.some((chip) => chip.kind === 'in' || chip.kind === 'in-task')
  // @@@growing-list: the results mount around the visible part of the panel; a group's scope line heads its hits.
  const lines: SearchLine[] = groups.flatMap((group) => [...(scoped ? [] : [{ kind: 'scope' as const, group }]), ...group.hits.map((hit) => ({ kind: 'hit' as const, hit }))])
  return { ordered, lines }
}

function searchesNames(view: SearchView, facet: SearchFacet): boolean {
  const sidebarScope = view.scopes.length === 1 && view.scopes[0]?.kind === 'in' && view.scopes[0].contentOnly === true
  return !!view.query && !view.unresolved && facet === 'all' && (!view.scopes.length || sidebarScope)
}

function searchNameRows(named: ReturnType<typeof useNameMatches>) {
  return [
    ...named.chats.map(([id, chat]) => ({ id, name: chat.alias || chat.name || '', face: <ChatFace chatId={id} name={chat.alias || chat.name || ''} topic={chat.kind === 'topic'} />, open: (beside: boolean) => openConversation(id, beside) })),
    ...named.people.map(person => ({ id: person.id, name: person.name, face: <PersonFace userId={person.id} name={person.name} />, open: (beside: boolean) => openIdentity(person.id, beside) })),
  ]
}

function searchSelection(nameRows: SearchNameRow[], ordered: SearchHit[], selectedId: string | null) {
  const resultIds = [...nameRows.map(row => row.id), ...ordered.map(hit => hit.id)]
  const selected = selectedId && resultIds.includes(selectedId) ? selectedId : resultIds[0]
  return { selected, resultIds }
}

function useSelectedSearchLine(list: HTMLDivElement | null, selectedId: string | null, selected: SearchSelection['selected'], lines: SearchLine[], lineWindowRef: RefObject<GrowingListWindow | null>) {
  const selectedLine = lines.findIndex((line) => line.kind === 'hit' && line.hit.id === selected)
  useEffect(() => {
    if (selectedLine >= 0) lineWindowRef.current?.scrollToIndex(selectedLine, { align: 'auto' })
    else if (selectedId) list?.querySelector('[data-testid=global-search-name][aria-selected=true]')?.scrollIntoView?.({ block: 'nearest' })
  }, [list, selectedId, selectedLine])
}

function hasSearchQuery(picking: boolean, text: string, chips: readonly SearchChip[]): boolean {
  return !picking && (!!text.trim() || chips.some((chip) => chip.kind === 'from' || chip.kind === 'type'))
}

function quickSearchFilters(translate: SessionTranslate, inputRef: RefObject<HTMLInputElement | null>, addKind: (type: SearchKind) => void): QuickFilter[] {
  return [
    { key: 'member', icon: <Users size={16} />, label: translate('globalSearch.quick.member'), scoped: true,
      run: () => { updateSearchSession({ text: 'from:', selectedId: null }); inputRef.current?.focus() } },
    { key: 'date', icon: <Clock size={16} />, label: translate('globalSearch.quick.date'), scoped: true,
      run: (target) => target.parentElement?.querySelector<HTMLInputElement>('input[type=date]')?.showPicker() },
    { key: 'media', icon: <Image size={16} />, label: translate('globalSearch.kind.media'), run: () => addKind('media') },
    { key: 'file', icon: <FileText size={16} />, label: translate('globalSearch.kind.file'), run: () => addKind('file') },
    { key: 'link', icon: <Link size={16} />, label: translate('globalSearch.kind.link'), run: () => addKind('link') },
    { key: 'mention', icon: <AtSign size={16} />, label: translate('globalSearch.kind.mention'), run: () => addKind('mention') },
  ]
}

function searchOpenActions(view: SearchView, recentScope: string, onOpen: () => void) {
  const open = (hit: SearchHit, beside = false) => {
    if (hit.kind === 'message') updateSearchSession({ selectedId: hit.id })
    if (view.query) rememberSearch(recentScope, view.query)
    onOpen(); openHit(hit, view.query, beside)
  }
  const openName = (row: SearchNameRow, beside = false) => {
    rememberSearch(recentScope, view.query)
    onOpen()
    row.open(beside)
  }
  return { open, openName }
}

function searchNavigation(selected: SearchSelection['selected'], resultIds: string[], facets: readonly SearchFacet[], facet: SearchFacet) {
  const move = (direction: 1 | -1) => {
    if (!selected) return
    const at = resultIds.indexOf(selected)
    updateSearchSession({ selectedId: resultIds[Math.min(resultIds.length - 1, Math.max(0, at + direction))]! })
  }
  const cycleFacet = (direction: 1 | -1) =>
    updateSearchSession({ facet: facets[(facets.indexOf(facet) + direction + facets.length) % facets.length]!, selectedId: null })
  return { move, cycleFacet }
}

type SearchKeyboardActions = {
  composition: string | null
  picking: boolean
  candidates: ScopeCandidate[]
  candidateAt: number
  pickScope: (candidate: ScopeCandidate) => void
  setCandidateAt: (update: (at: number) => number) => void
  move: (direction: 1 | -1) => void
  cycleFacet: (direction: 1 | -1) => void
  nameRows: SearchNameRow[]
  ordered: SearchHit[]
  selected: SearchSelection['selected']
  openName: (row: SearchNameRow, beside: boolean) => void
  open: (hit: SearchHit, beside: boolean) => void
  chips: readonly SearchChip[]
  setChips: (next: SearchChip[]) => void
}

function handleScopePickerKey(event: KeyboardEvent<HTMLInputElement>, { picking, candidates, candidateAt, pickScope, setCandidateAt }: SearchKeyboardActions): boolean {
  if (picking && candidates.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Enter')) {
    event.preventDefault()
    if (event.key === 'Enter') pickScope(candidates[Math.min(candidateAt, candidates.length - 1)]!)
    else setCandidateAt((at) => Math.min(candidates.length - 1, Math.max(0, at + (event.key === 'ArrowDown' ? 1 : -1))))
    return true
  }
  return false
}

function handleSearchInputKey(event: KeyboardEvent<HTMLInputElement>, actions: SearchKeyboardActions): void {
  const { composition, move, cycleFacet, nameRows, ordered, selected, openName, open, chips, setChips } = actions
  if (composition !== null || isImeComposing(event)) return
  if (handleScopePickerKey(event, actions)) return
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); move(event.key === 'ArrowDown' ? 1 : -1) }
  else if (event.key === 'Enter') {
    event.preventDefault()
    const name = nameRows.find(row => row.id === selected)
    const hit = ordered.find(row => row.id === selected)
    const beside = event.metaKey || event.ctrlKey
    if (name) openName(name, beside)
    else if (hit) open(hit, beside)
  }
  else if (event.key === 'Tab') { event.preventDefault(); cycleFacet(event.shiftKey ? -1 : 1) }
  else if (event.key === 'Backspace' && !event.currentTarget.value && chips.length) { event.preventDefault(); setChips(chips.slice(0, -1)) }
}

function renderSearchFacets(hasQuery: boolean, facets: readonly SearchFacet[], facet: SearchFacet, view: SearchView, nameCount: number, translate: SessionTranslate) {
  const countLabel = (count: number) => (view.capped && count >= SEARCH_LIMIT ? `${SEARCH_LIMIT}+` : String(count))
  return hasQuery && (
    <div className="relative flex h-9 shrink-0 items-end gap-5 overflow-x-auto border-b border-foreground/[0.08] px-4 [scrollbar-width:none]" role="tablist">
      {facets.map((value) => {
        const on = facet === value
        const count = view.counts ? view.counts[value] + (value === 'all' ? nameCount : 0) : null
        return (
          <button type="button" role="tab" aria-selected={on} key={value} tabIndex={-1}
            onClick={() => updateSearchSession({ facet: value, selectedId: null })}
            className={cn('relative flex h-full shrink-0 items-center gap-2 text-[length:var(--font-body)] transition-colors',
              on ? 'text-foreground after:absolute after:inset-x-0 after:-bottom-px after:h-[2px] after:rounded-full after:bg-foreground' : 'text-foreground/50 hover:text-foreground/80')}>
            {translate(`globalSearch.facet.${value}`)}
            {/* The largest count is 100+: unknown, zero and digits occupy the same slot. Zero stays blank (❌ "0": a source
                that failed answers no rows, and that is not "none found"; the failure is said below). */}
            <span className="inline-block w-[4ch] shrink-0 tabular-nums text-foreground/35">
              {count === null ? <Unknown className="w-full" /> : count ? countLabel(count) : null}
            </span>
          </button>
        )
      })}
      {view.loading && <span aria-hidden className="absolute inset-x-0 -bottom-px h-px overflow-hidden"><span className="block h-full w-1/3 animate-[gs-scan_1s_ease-in-out_infinite] bg-[var(--accent)]" /></span>}
    </div>
  )
}

function renderScopeCandidates(token: ScopeToken | null, candidates: ScopeCandidate[], candidateAt: number, summaries: ChatSummaries, setCandidateAt: (index: number) => void, pickScope: (candidate: ScopeCandidate) => void, translate: SessionTranslate) {
  return !!token && (
    <div data-testid="global-search-scope-candidates" className="pt-1">
      <SectionLabel>{translate(token.key === 'from' ? 'globalSearch.pickFrom' : 'globalSearch.pickIn')}</SectionLabel>
      {candidates.length ? candidates.map((candidate, index) => {
        const chat = candidate.chatId ? summaries.get(candidate.chatId) : undefined
        const id = candidate.chatId ?? candidate.userId
        return <ResultRow key={candidate.id} id={id} testId="global-search-name"
          face={candidate.chatId && chat?.kind !== 'dm' ? <ChatFace chatId={candidate.chatId} name={candidate.name} topic={chat?.kind === 'topic'} size={CANDIDATE_FACE_PX} /> : <PersonFace userId={candidate.userId} name={candidate.name} size={CANDIDATE_FACE_PX} />}
          title={<Highlighted text={candidate.name} query={token.partial} />} selected={index === Math.min(candidateAt, candidates.length - 1)}
          onSelect={() => setCandidateAt(index)} onOpen={() => pickScope(candidate)} />
      }) : <div className="px-3 py-6 text-center text-sm text-foreground/45">{translate('globalSearch.unresolved', { text: `${token.key}:${token.partial}` })}</div>}
    </div>
  )
}

function renderIndexProgress(hasQuery: boolean, view: SearchView, facet: SearchFacet, translate: SessionTranslate) {
  return hasQuery && view.sessionIndex?.state === 'preparing' && (facet === 'all' || facet === 'task') && (
    <div role="status" className="px-3 py-3 text-sm text-foreground/50">{view.sessionIndex.total
      ? translate('globalSearch.indexingTasksProgress', { percent: Math.floor(100 * (view.sessionIndex.done ?? 0) / view.sessionIndex.total) })
      : translate('globalSearch.indexingTasks')}</div>
  )
}

function renderIndexFailure(hasQuery: boolean, view: SearchView, facet: SearchFacet, translate: SessionTranslate) {
  return hasQuery && view.sessionIndex?.state === 'failed' && (facet === 'all' || facet === 'task') && (
    <div role="alert" className="px-3 py-3 text-sm text-[var(--em-foreground-destructive)]">{translate('globalSearch.indexingTasksFailed')}</div>
  )
}

function renderQuickSearch(show: boolean, sessions: boolean, inChat: string | null, quick: QuickFilter[], setDateNote: (note: string | null) => void, jumpToDay: (day: string) => Promise<void>, translate: SessionTranslate) {
  return show && (
    <>
    {/* The phone page lists the types one per row, every label on one line. */}
    {!sessions && <SectionLabel className="px-3 pt-4">{translate('globalSearch.byType')}</SectionLabel>}
    <div className="grid grid-cols-[repeat(auto-fit,minmax(max(8em,calc((100%_-_0.5rem)/3)),1fr))] gap-1 border-t border-foreground/[0.08] px-1 pt-2 text-[length:var(--font-body)] max-sm:flex max-sm:flex-col max-sm:gap-0 max-sm:border-t-0 max-sm:pt-0" data-testid="global-search-quick">
      {quick.filter((item) => !item.scoped || inChat).map((item) => (
        <span key={item.key} className="relative">
          <button type="button" data-quick={item.key} onClick={(event) => item.run(event.currentTarget)}
            className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[length:var(--font-body)] text-foreground/75 hover:bg-foreground/[0.06] max-sm:min-h-14 max-sm:gap-4 max-sm:text-[length:var(--font-title)] max-sm:text-foreground">
            <span className="text-foreground/45 max-sm:grid max-sm:size-8 max-sm:shrink-0 max-sm:place-items-center max-sm:rounded-[10px] max-sm:bg-foreground/[0.06] max-sm:text-foreground max-sm:[&>svg]:size-5">{item.icon}</span>{item.label}
          </button>
          {item.key === 'date' && <input type="date" aria-label={item.label} tabIndex={-1} className="pointer-events-none absolute inset-0 opacity-0"
            onChange={(event) => { setDateNote(null); jumpToDay(event.currentTarget.value).catch((error: unknown) => setDateNote(messageForUser(error))) }} />}
        </span>
      ))}
    </div>
    </>
  )
}

function renderRecentSearches(show: boolean, recent: readonly string[], inChat: string | null, recentScope: string, setForgotten: (update: (count: number) => number) => void, translate: SessionTranslate) {
  return show && recent.length > 0 && (
    <div className="px-1 pt-3" data-testid="global-search-recent">
      <div className="flex items-center justify-between px-3 pb-1 text-xs text-foreground/40">
        <span>{translate(inChat ? 'globalSearch.recentHere' : 'globalSearch.recent')}</span>
        <button type="button" data-testid="global-search-recent-clear" className="-my-2 -mr-2 min-h-9 px-2 hover:text-foreground/70 max-sm:min-h-11"
          onClick={() => { forgetSearches(recentScope); setForgotten((count) => count + 1) }}>{translate('globalSearch.clearRecent')}</button>
      </div>
      {recent.map((words) => (
        <button type="button" key={words} onClick={() => updateSearchSession({ text: words, selectedId: null })}
          className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm text-foreground/75 hover:bg-foreground/[0.06] max-sm:min-h-11">
          <History size={14} className="text-foreground/40" />{words}
        </button>
      ))}
    </div>
  )
}

function renderSearchNames(picking: boolean, nameRows: SearchNameRow[], selected: SearchSelection['selected'], query: string, openName: (row: SearchNameRow, beside: boolean) => void, translate: SessionTranslate) {
  return !picking && nameRows.length > 0 && (
    <div data-testid="global-search-names">
      <SectionLabel>{translate('globalSearch.names')}</SectionLabel>
      {nameRows.map((row) => <ResultRow key={row.id} id={row.id} testId="global-search-name" face={row.face} title={<Highlighted text={row.name} query={query} />}
        selected={selected === row.id} onSelect={() => { if (selected !== row.id) updateSearchSession({ selectedId: row.id }) }} onOpen={(beside) => openName(row, beside)} />)}
    </div>
  )
}

function renderPendingSearch(hasQuery: boolean, view: SearchView) {
  return hasQuery && !view.unresolved && view.hits === null && !view.error && (
    <div data-testid="global-search-pending">
      {[0, 1, 2].map((row) => (
        <div key={row} className="flex w-full items-start gap-[var(--row-gap)] px-2 py-2">
          <Unknown className="mt-1 h-5 w-5 shrink-0 rounded-full" />
          <span className="min-w-0 flex-1 text-sm leading-5"><Unknown className="w-3/4" /><span className="mt-1 block text-xs"><Unknown className="w-24" /></span></span>
        </div>
      ))}
    </div>
  )
}

function renderEmptySearch(hasQuery: boolean, view: SearchView, hitCount: number, nameCount: number, facet: SearchFacet, chipCount: number, translate: SessionTranslate) {
  return hasQuery && !view.unresolved && !view.loading && !view.error && view.hits !== null && hitCount === 0 && nameCount === 0 && (
    <div className="flex flex-col items-center gap-2 px-3 py-10 text-center text-sm text-foreground/45">
      <span>{view.query ? translate('globalSearch.emptyFor', { text: view.query }) : translate('globalSearch.typeWords')}</span>
      {view.query && (facet !== 'all' || chipCount > 0) && (
        <button type="button" className="text-[length:var(--font-body)] text-foreground/70 underline-offset-4 hover:underline"
          onClick={() => updateSearchSession({ facet: 'all', chips: [], selectedId: null })}>{translate('globalSearch.widen')}</button>
      )}
    </div>
  )
}

function renderSearchLine(
  line: SearchLine,
  selected: SearchSelection['selected'],
  query: string,
  scopeTo: (chip: SearchChip) => void,
  open: (hit: SearchHit, beside: boolean) => void,
  translate: SessionTranslate,
) {
  if (line.kind === 'scope') {
    const { group } = line
    return (
      <button type="button" data-search-scope="" title={translate('globalSearch.scopeTo')}
        className="flex w-full items-center gap-2 px-2 pb-1 pt-3 text-left text-xs text-foreground/45 hover:text-foreground/70"
        onClick={() => scopeTo(group.scope)}>
        <span className="truncate font-medium">{group.label}</span>
        {group.session && <span className="shrink-0 text-foreground/35"> {translate('globalSearch.task')}</span>}
      </button>
    )
  }
  const { hit } = line
  const isSelected = hit.id === selected
  const sender = hit.kind === 'message' ? hit.sender ?? translate('globalSearch.system') : translate(hit.role === 'assistant' || hit.activity ? 'globalSearch.agent' : 'globalSearch.you')
  return (
    <button type="button" role="option" aria-selected={isSelected} data-selected={isSelected}
      onMouseMove={() => { if (!isSelected) updateSearchSession({ selectedId: hit.id }) }}
      onClick={(event) => open(hit, event.metaKey || event.ctrlKey)}
      className={cn('flex w-full items-start gap-[var(--row-gap)] rounded-lg px-2 py-2 text-left outline-none', isSelected && 'bg-foreground/[0.06]')}>
      <ResultAvatar hit={hit} name={sender} />
      <span className="min-w-0 flex-1">
        <span className="line-clamp-2 text-sm leading-5 text-foreground/85"><Highlighted text={hit.text} query={query} /></span>
        <span className="mt-1 flex items-center gap-2 text-xs text-foreground/40">
          <span className="truncate">{sender}</span>
          <span className="shrink-0 tabular-nums">{formatWhen(hit.at)}</span>
        </span>
      </span>
      {isSelected && <span className="mt-1 shrink-0 text-foreground/35 max-sm:hidden"><Shortcut hotkey="Enter" variant="keycaps" /></span>}
    </button>
  )
}

function renderSearchElsewhere(hasQuery: boolean, view: SearchView, chips: readonly SearchChip[], setChips: (next: SearchChip[]) => void, translate: SessionTranslate) {
  return hasQuery && view.elsewhere && chips.some((chip) => chip.kind === 'in') && (
    <button type="button" data-testid="global-search-elsewhere" onClick={() => setChips(chips.filter((chip) => chip.kind !== 'in'))}
      className="flex shrink-0 items-center border-t border-foreground/[0.08] px-4 py-2 text-left text-[length:var(--font-body)] text-foreground/60 hover:text-foreground">
      {translate('globalSearch.elsewhere', { count: view.elsewhere.capped ? `${view.elsewhere.count}+` : String(view.elsewhere.count) })}
    </button>
  )
}

function searchChatName(summaries: ChatSummaries, chatId: string, translate: SessionTranslate): string {
  return summaries.get(chatId)?.alias || summaries.get(chatId)?.name || translate('globalSearch.unknownChat')
}

function addSearchKind(type: SearchKind, chips: readonly SearchChip[], setChips: (next: SearchChip[]) => void): void {
  if (!chips.some((chip) => chip.kind === 'type' && chip.type === type)) setChips([...chips, { kind: 'type', type }])
}

// A trailing `from:` or `in:` offers candidates before its value is ready to become a chip.
function useSearchScopePicker(chips: readonly SearchChip[], composition: string | null, text: string) {
  const inChat = chips.find((chip) => chip.kind === 'in')?.chatId ?? null
  const token = composition === null ? scopeTokenAt(text) : null
  const candidates = useScopeCandidates(token, inChat)
  const [candidateAt, setCandidateAt] = useState(0)
  useEffect(() => { setCandidateAt(0) }, [token?.key, token?.partial])
  return { inChat, token, candidates, candidateAt, setCandidateAt }
}

function pickSearchScope(candidate: ScopeCandidate, token: ScopeToken | null, text: string, chips: readonly SearchChip[], inputRef: RefObject<HTMLInputElement | null>): void {
  const kept = chips.filter((chip) => chip.kind !== candidate.chip.kind)
  updateSearchSession({ text: text.slice(0, token?.start ?? text.length).replace(/\s+$/, ''), chips: [...kept, candidate.chip], selectedId: null })
  inputRef.current?.focus()
}

// 「日期」 alone goes straight to that day's first message in this conversation.
async function jumpToSearchDay(inChat: string | null, day: string, setDateNote: (note: string | null) => void, translate: SessionTranslate, onOpen: () => void): Promise<void> {
  if (!inChat || !day) return
  const messageId = await firstMessageOn(inChat, day)
  if (!messageId) { setDateNote(translate('globalSearch.noMessageFrom', { date: day })); return }
  onOpen(); followLink(conversationLink(inChat, messageId))
}

function renderSearchField(
  keyboard: SearchKeyboardActions,
  text: string,
  inputRef: RefObject<HTMLInputElement | null>,
  setComposition: (value: string | null) => void,
  chatName: (chatId: string) => string,
  translate: SessionTranslate,
  onClose: () => void,
) {
  const { chips, composition, setChips } = keyboard
  return (
    <SearchFieldRow cancel={<button type="button" data-search-close="" onClick={onClose} className="-mr-2 min-h-11 shrink-0 px-2 text-[length:var(--font-title)] text-foreground sm:hidden">{translate('globalSearch.cancel')}</button>}>
      {chips.map((chip, index) => (
        <span key={`${chip.kind}:${index}`} className="flex h-6 min-w-0 max-w-40 items-center gap-1 rounded-md bg-foreground/[0.06] pl-2 pr-1 text-xs text-foreground/75">
          <span className="truncate">{searchChipLabel(chip, chatName, translate)}</span>
          <button type="button" aria-label={translate('globalSearch.removeChip')} onClick={() => setChips(chips.filter((_, at) => at !== index))}
            className="grid h-5 w-5 place-items-center rounded text-foreground/40 hover:bg-foreground/10 hover:text-foreground"><X className="h-3 w-3" /></button>
        </span>
      ))}
      <input ref={inputRef} autoFocus enterKeyHint="search" value={composition ?? text} data-testid="global-search-input" aria-label={translate('globalSearch.placeholderNames')}
        placeholder={translate(chips.length ? 'globalSearch.placeholderScoped' : 'globalSearch.placeholderNames')}
        className={FIELD_INPUT_CLASS}
        onCompositionStart={(event) => setComposition(event.currentTarget.value)}
        onCompositionEnd={(event) => { setComposition(null); updateSearchSession({ text: event.currentTarget.value, selectedId: null }) }}
        onChange={(event) => { if (composition === null) updateSearchSession({ text: event.target.value, selectedId: null }); else setComposition(event.target.value) }}
        onKeyDown={(event) => handleSearchInputKey(event, keyboard)} />
    </SearchFieldRow>
  )
}

function renderSearchGrowingList(
  list: HTMLDivElement | null,
  picking: boolean,
  lines: SearchLine[],
  lineWindowRef: RefObject<GrowingListWindow | null>,
  selected: SearchSelection['selected'],
  query: string,
  scopeTo: (chip: SearchChip) => void,
  open: (hit: SearchHit, beside: boolean) => void,
  translate: SessionTranslate,
) {
  return (
    <GrowingList
      scroller={list}
      count={picking ? 0 : lines.length}
      getKey={(index) => { const line = lines[index]!; return line.kind === 'hit' ? line.hit.id : `scope:${line.group.key}` }}
      estimateSize={(index) => { const line = lines[index]!; return line.kind === 'hit' ? hitHeight(line.hit.text, list) : SCOPE_LINE_HEIGHT }}
      windowRef={(lineWindow) => { lineWindowRef.current = lineWindow }}
      renderLine={(index) => renderSearchLine(lines[index]!, selected, query, scopeTo, open, translate)}
    />
  )
}

/**
 * The global search panel (the desktop modal and the phone's full-screen page). One filter row, newest first, the
 * matched sentence leading each row; scope by typing in: / from:, or by a group's header. `tasks`: this device has
 * local tasks to search (the phone has none, so it has no task filter). `onOpen` closes the panel because a result was
 * opened (done, not dismissed: focus goes to the result, not back to the box that opened the panel).
 */
export function GlobalSearch({ sessions, onClose, onOpen }: { sessions: boolean; onClose: () => void; onOpen: () => void }) {
  const { translate } = useSessionMessages()
  const { text, chips, facet, selectedId } = useSearchSession()
  const summaries = useChatSummaries()
  const view = useGlobalSearch(text, chips, facet, sessions)
  const [composition, setComposition] = useState<string | null>(null)
  const [list, setList] = useState<HTMLDivElement | null>(null)
  const lineWindowRef = useRef<GrowingListWindow | null>(null)
  const facets: readonly SearchFacet[] = sessions ? ['all', 'message', 'task', 'file'] : ['all', 'message', 'file']

  const chatName = (chatId: string) => searchChatName(summaries, chatId, translate)
  const { ordered, lines } = groupSearchResults(view, chatName)
  const named = useNameMatches(view.query, NAMED_LIMIT, searchesNames(view, facet))
  const nameRows = searchNameRows(named)
  const { selected, resultIds } = searchSelection(nameRows, ordered, selectedId)
  const { inChat, token, candidates, candidateAt, setCandidateAt } = useSearchScopePicker(chips, composition, text)
  const picking = !!token
  const pickScope = (candidate: ScopeCandidate) => pickSearchScope(candidate, token, text, chips, inputRef)
  // Words, a sender or a kind of message: any of them is a search; with none the panel shows the quick filters.
  const hasQuery = hasSearchQuery(picking, text, chips)
  const idle = !hasQuery && !picking
  const inputRef = useRef<HTMLInputElement>(null)
  const [dateNote, setDateNote] = useState<string | null>(null)

  useSelectedSearchLine(list, selectedId, selected, lines, lineWindowRef)

  const addKind = (type: SearchKind) => addSearchKind(type, chips, setChips)
  const jumpToDay = (day: string) => jumpToSearchDay(inChat, day, setDateNote, translate, onOpen)
  const quick = quickSearchFilters(translate, inputRef, addKind)
  const recentScope = inChat ?? EVERYWHERE
  const { open, openName } = searchOpenActions(view, recentScope, onOpen)
  const [, setForgotten] = useState(0)
  const recent = recentSearches(recentScope)
  const { move, cycleFacet } = searchNavigation(selected, resultIds, facets, facet)
  const setChips = (next: SearchChip[]) => updateSearchSession({ chips: next, selectedId: null })

  return (
    <div className={PANEL_CLASS} data-testid="global-search">
      {renderSearchField({
        composition, picking, candidates, candidateAt, pickScope, setCandidateAt,
        move, cycleFacet, nameRows, ordered, selected, openName, open, chips, setChips,
      }, text, inputRef, setComposition, chatName, translate, onClose)}

      {renderSearchFacets(hasQuery, facets, facet, view, nameRows.length, translate)}

      {/* The previous words' results while these words' are on their way: kept in place and dimmed after 150 ms (.gg-stale, the unknown slot's rule), ❌ emptied per keystroke. */}
      <div ref={setList} data-growing-list="" data-stale={view.stale || undefined} aria-busy={view.stale || undefined}
        className={cn('flex-1 overflow-y-auto px-2', hasQuery && 'min-h-48 pb-2', view.stale && 'gg-stale')} role="listbox" aria-label={translate('globalSearch.results')}>
        {renderScopeCandidates(token, candidates, candidateAt, summaries, setCandidateAt, pickScope, translate)}
        {view.error && <div role="alert" className="px-3 py-3 text-sm text-[var(--em-foreground-destructive)]">{messageForUser(view.error)}</div>}
        {renderIndexProgress(hasQuery, view, facet, translate)}
        {renderIndexFailure(hasQuery, view, facet, translate)}
        {renderQuickSearch(idle, sessions, inChat, quick, setDateNote, jumpToDay, translate)}
        {idle && dateNote && <div role="status" className="px-3 pt-2 text-sm text-foreground/50">{dateNote}</div>}
        {renderRecentSearches(idle, recent, inChat, recentScope, setForgotten, translate)}
        {idle && (
          <div className="px-3 pb-4 pt-3 text-[length:var(--font-body)] leading-6 text-foreground/50 max-sm:hidden">
            <div>{translate(sessions ? 'globalSearch.introWhat' : 'globalSearch.introWhatChats')}</div>
            <div>{translate('globalSearch.introScope')} <code className="rounded bg-foreground/[0.06] px-1 font-mono text-xs text-foreground/70">in:</code> <code className="rounded bg-foreground/[0.06] px-1 font-mono text-xs text-foreground/70">from:</code></div>
          </div>
        )}
        {hasQuery && view.unresolved && <div className="px-3 py-8 text-center text-sm text-foreground/45">{translate('globalSearch.unresolved', { text: view.unresolved })}</div>}
        {renderSearchNames(picking, nameRows, selected, view.query, openName, translate)}
        {renderPendingSearch(hasQuery, view)}
        {renderEmptySearch(hasQuery, view, ordered.length, nameRows.length, facet, chips.length, translate)}
        {!picking && nameRows.length > 0 && ordered.length > 0 && <SectionLabel>{translate('globalSearch.content')}</SectionLabel>}
        {renderSearchGrowingList(list, picking, lines, lineWindowRef, selected, view.query, (chip) => setChips([...chips, chip]), open, translate)}
      </div>

      {renderSearchElsewhere(hasQuery, view, chips, setChips, translate)}

      <PanelHints hints={[{ keys: ['ArrowUp', 'ArrowDown'], label: translate('globalSearch.hintSelect') }, { keys: ['Tab'], label: translate('globalSearch.hintFilter') }]}
        end={{ keys: ['Escape'], label: translate('globalSearch.hintClose') }} />
    </div>
  )
}
