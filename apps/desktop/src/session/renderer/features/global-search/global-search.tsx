import { IdentityPlaceholder } from '@/components/IdentityPlaceholder'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { GrowingList } from '@gugu/session-ui/react/growing-list'
import { observer } from 'mobx-react-lite'
import { SectionLabel } from '@/components/ui/SectionLabel'
import { AwaitingNetwork } from '@/components/connection/LinkDown'
import { AtSign, Clock, FileText, History, Image, Link, Star, StarFilled, type IconComponent, Users, X } from '@/lib/icons'
import { IconButton } from '@/components/ui/IconButton'
import { useSetMessageStar } from '@/components/chat/useMessageStarActions'
import { useTranslation } from 'react-i18next'
import { FileMark } from '@gugu/session-ui/file-mark'
import { useChatSummaries } from '@/lib/chatSummariesBridge'
import { followLink } from '@/lib/guguLinks'
import { UI_EVENTS } from '@/lib/uiEvents'
import { messageForUser } from '@/lib/userFacingError'
import { askSessionReveal } from '@/hooks/useSourceMessageReveal'
import { askFlashWords } from '@/lib/sourceMessageReveal'
import { storedMessageLink } from '@gugu/core/shared/ui/guguLink'
import { messageQuoteLink } from '@gugu/core/shared/ui/messageQuote'
import { useSessionMessages } from '@renderer/localization/use-session-messages'
import { cn } from '@renderer/utils/utils'
import { Unknown } from '@/components/ui/Unknown'
import { EVERYWHERE, forgetSearches, recentSearches, rememberSearch, updateSearchSession, useSearchSession, type SearchChip, type SearchFacet, type SearchKind } from './search-session'
import { firstMessageOn, inFacet, instant, SEARCH_LIMIT, useGlobalSearch, type SearchHit, type SearchView } from './use-global-search'
import { scopeTokenAt, useScopeCandidates, type ScopeCandidate } from './search-token-candidates'
import { ChatFace, FIELD_INPUT_CLASS, Highlighted, PANEL_CLASS, PanelHints, PersonFace, ResultRow, SearchFieldRow, useRevealSelected } from './search-panel-parts'
import { sessionAgentBindings } from '../sessions/stores/session-agent-bindings'
import { pickSections } from '@/lib/pick/pickSections'
import { readIdentityDirectoryBridge } from '@/lib/identityDirectoryBridge'
import { useNamedItems, type FoundItem } from '../command-palette/palette-chats'
import { isImeComposing } from '@/lib/ime'
import { AVATAR_PX } from '@/components/Avatar'

const pendingRows = (
  <div data-testid="global-search-pending">
    {[0, 1, 2].map((row) => (
      <div key={row} className="flex w-full items-start gap-[var(--row-gap)] px-2 py-2">
        <Unknown className="mt-1 h-5 w-5 shrink-0 rounded-full" />
        <span className="min-w-0 flex-1 text-sm leading-5"><Unknown className="w-3/4" /><span className="mt-1 block text-xs"><Unknown className="w-24" /></span></span>
      </div>
    ))}
  </div>
)

const PendingResults = ({ awaitsCloud }: { awaitsCloud: boolean }) => (awaitsCloud ? <AwaitingNetwork>{pendingRows}</AwaitingNetwork> : pendingRows)

/** A hit wears its sender's face at the size every finder row wears (ResultRow): a file its mark, the system a placeholder. */
const ResultAvatar = observer(function ResultAvatar({ hit, name }: { hit: SearchHit; name: string }) {
  const system = hit.kind === 'message' && hit.sender === null
  const file = hit.kind === 'message' && hit.file
  const senderId = hit.kind === 'message' ? (system || file ? '' : hit.senderId ?? '')
    : hit.role === 'assistant' ? sessionAgentBindings.bindingFor(hit.taskId)?.agentUserId ?? '' : ''
  if (system) return <IdentityPlaceholder size={AVATAR_PX.sm} />
  if (senderId) return <PersonFace userId={senderId} name={name} />
  return (
    <span className="grid shrink-0 place-items-center rounded-full bg-foreground/[0.07] font-medium text-foreground/55" style={{ width: AVATAR_PX.sm, height: AVATAR_PX.sm }}>
      {file ? <FileMark name={hit.fileName ?? ''} size={18} /> : Array.from(name)[0]}
    </span>
  )
})

/**
 * A starred hit: its row, and the star as its own button beside it (a button holds no button). A click on the star never
 * opens the hit, and the star takes no focus (not even on a press, so typing goes on in the field): the keyboard (arrows
 * and Enter) only moves and opens. It sits over the row's trailing slot, which keeps the sender's name clear of it. In a
 * starred-only search a hit unstarred here is dimmed (@@@search-star-held), all but its star: the one thing on the row still
 * to click (it stars again) keeps its colour, not a disabled look.
 */
function StarredHit({ starred, dimmed, onToggle, children }: { starred: boolean; dimmed: boolean; onToggle: () => void; children: ReactNode }) {
  const { t } = useTranslation('messaging')
  const label = t(starred ? 'message.actions.unstar' : 'message.actions.star')
  return (
    <div className="relative">
      <div className={cn(dimmed && 'opacity-45')}>{children}</div>
      <IconButton size="sm" tabIndex={-1} data-testid="global-search-star" data-starred={starred || undefined} aria-label={label} title={label}
        className="gg-search-star" onMouseDown={(event) => event.preventDefault()} onClick={(event) => { event.stopPropagation(); onToggle() }}>
        {starred ? <StarFilled aria-hidden /> : <Star aria-hidden />}
      </IconButton>
    </div>
  )
}

const NAMED_LIMIT = 5
const CAPPED_COUNT_LABEL = `${SEARCH_LIMIT}+`
/** A hit is a two-line ResultRow (title + subtitle), measured once mounted. */
const HIT_ROW_ESTIMATE = 58
/** A chat's heading is a SectionLabel (.gg-section-label, 28px). */
const SECTION_LABEL_PX = 28

function formatWhen(iso: string): string {
  const date = new Date(instant(iso))
  const now = new Date()
  return new Intl.DateTimeFormat(undefined, date.toDateString() === now.toDateString() ? { hour: '2-digit', minute: '2-digit' }
    : date.getFullYear() === now.getFullYear() ? { month: 'short', day: 'numeric' } : { year: 'numeric', month: 'short', day: 'numeric' }).format(date)
}

/** Chat hits open their conversation. Ctrl/Cmd adds session hits beside the current pane. */
function openHit(hit: SearchHit, words = '', beside = false): void {
  if (hit.kind === 'message') { askFlashWords(hit.messageId, words); followLink(storedMessageLink(hit.chatId, hit.messageId)); return }
  askSessionReveal(hit.taskId, messageQuoteLink({ kind: 'session', sessionId: hit.taskId, itemId: hit.itemId }))
  followLink({ kind: 'session', sessionId: hit.taskId, projectId: hit.projectId, ...(beside ? { beside: true as const } : {}) })
  window.dispatchEvent(new CustomEvent(UI_EVENTS.chatAsked))
}

function useMatchingNames({ query, unresolved, scopes }: ReturnType<typeof useGlobalSearch>) {
  const enabled = query && !unresolved && (!scopes.length ||
    (scopes.length === 1 && scopes[0].kind === 'in' && scopes[0].contentOnly === true))
  const named = useNamedItems(!!enabled)
  const matches = enabled ? pickSections([
    { id: 'chats', items: named.conversations.filter(chat => !chat.sameAs), show: NAMED_LIMIT },
    { id: 'people', items: named.people, show: NAMED_LIMIT },
  ], query).flatMap(section => section.rows.map(row => row.item)) : []
  // Fetch missing identities before filtering by tab, even if their avatar is not mounted.
  const identities = readIdentityDirectoryBridge()?.getSnapshot()
  const unknown = matches.flatMap(row => row.sameAs && !identities?.[row.sameAs] ? [row.sameAs] : []).join()
  useEffect(() => { if (unknown) readIdentityDirectoryBridge()?.ensure(unknown.split(',')) }, [unknown])
  return matches
}

/** No words: the filters alone ran on the server and found nothing. */
const filtersFoundNothing = (scopes: readonly SearchChip[]) =>
  scopes.some((chip) => chip.kind === 'type' && chip.type === 'starred') ? 'globalSearch.noStarred' : 'globalSearch.noneForFilters'

const searchPanelScope = (chatId: string | null) => chatId ? 'conversation' : 'everywhere'
const scopedSearchIcon = (chatId: string | null, rootIcon: IconComponent, scopedIcon: IconComponent) => chatId ? scopedIcon : rootIcon

/**
 * @@@search-star-held — a star changed in the panel holds this answer as it stands (rows, counts, order) until the words,
 * filters or tab change (`key`) or the panel closes: the search reads again at once, and a starred-only search would drop
 * the row under the pointer. The row stays, its star hollow, and clicking it again puts the star back.
 */
function useStarHold(live: SearchView, key: string) {
  const [held, setHeld] = useState<{ key: string; view: SearchView; starred: ReadonlyMap<string, boolean> } | null>(null)
  // Another search ends the hold: coming back to these words reads them afresh, ❌ the held rows again.
  if (held !== null && held.key !== key) setHeld(null)
  const hold = held?.key === key ? held : null
  const view = hold?.view ?? live
  const setStar = useSetMessageStar()
  const toggleStar = (hit: Extract<SearchHit, { kind: 'message' }>, on: boolean) => {
    // The answer this hold keeps: the one on screen.
    setHeld((prev) => {
      const base = prev?.key === key ? prev : { key, view, starred: new Map<string, boolean>() }
      return { ...base, starred: new Map(base.starred).set(hit.id, on) }
    })
    // A failed change puts the star back only on the hold it was made on; a hold that has ended stays ended.
    void setStar({ chat_id: hit.chatId, seq: hit.seq, id: hit.messageId }, on).then((done) => {
      if (!done) setHeld((prev) => prev?.key === key && prev.view === view ? { ...prev, starred: new Map(prev.starred).set(hit.id, !on) } : prev)
    })
  }
  /** A starred hit shows its star; one unstarred here keeps a hollow star. */
  const hitStar = (hit: SearchHit) => {
    if (hit.kind !== 'message') return null
    const starred = hold?.starred.get(hit.id) ?? hit.starred
    return starred || hold?.starred.has(hit.id) ? { hit, starred } : null
  }
  return { view, hitStar, toggleStar }
}

/** Search chats and local sessions. Opening a result yields focus to it instead of returning focus to the opener. */
export function GlobalSearch({ sessions, onClose, onOpen, rootLinkIcon = Link, rootRecentIcon = History }: {
  sessions: boolean
  onClose: () => void
  onOpen: () => void
  rootLinkIcon?: IconComponent
  rootRecentIcon?: IconComponent
}) {
  const { translate } = useSessionMessages()
  const { text, chips, facet, selectedId } = useSearchSession()
  const summaries = useChatSummaries()
  const { view, hitStar, toggleStar } = useStarHold(useGlobalSearch(text, chips, facet, sessions), JSON.stringify([text, chips, facet]))
  const starredOnly = chips.some((chip) => chip.kind === 'type' && chip.type === 'starred')
  const [composition, setComposition] = useState<string | null>(null)
  const [list, setList] = useState<HTMLDivElement | null>(null)
  const facets: readonly SearchFacet[] = sessions ? ['all', 'message', 'task', 'file'] : ['all', 'message', 'file']

  const chatName = (chatId: string) => summaries.get(chatId)?.alias || summaries.get(chatId)?.name || translate('globalSearch.unknownChat')
  const chipLabel = (chip: SearchChip) => chip.kind === 'in' ? chatName(chip.chatId) : chip.kind === 'in-task' ? chip.title : chip.kind === 'type' ? translate(`globalSearch.kind.${chip.type}`) : chip.name
  const groupHits = () => {
    const groups = new Map<string, { key: string; label: string; session: boolean; scope: SearchChip; hits: SearchHit[] }>()
    for (const hit of view.hits ?? []) {
      let group = groups.get(hit.group)
      if (!group) {
        group = hit.kind === 'task'
          ? { key: hit.group, label: hit.title, session: true, scope: { kind: 'in-task', taskId: hit.taskId, title: hit.title }, hits: [] }
          : { key: hit.group, label: chatName(hit.chatId), session: false, scope: { kind: 'in', chatId: hit.chatId }, hits: [] }
        groups.set(hit.group, group)
      }
      group.hits.push(hit)
    }
    return [...groups.values()]
  }
  const groups = groupHits()
  const ordered = groups.flatMap((group) => group.hits)
  // @@@growing-list — Hide the group headings inside a scope.
  const lines = groups.flatMap(group => [
    ...(view.scopes.some(chip => chip.kind === 'in' || chip.kind === 'in-task') ? [] : [{ kind: 'scope' as const, group }]),
    ...group.hits.map(hit => ({ kind: 'hit' as const, hit })),
  ])
  const allNames = useMatchingNames(view)
  const names = allNames.filter(row => inFacet(facet, row.agent ? 'task' : 'message', false))
  const resultIds = [...names.map(row => row.id), ...ordered.map(hit => hit.id)]
  const selected = resultIds.find(id => id === selectedId) ?? resultIds[0]
  const inChat = chips.find((chip) => chip.kind === 'in')?.chatId ?? null
  const token = composition === null ? scopeTokenAt(text) : null
  const candidates = useScopeCandidates(token, inChat)
  const picking = !!token
  const [candidateAt, setCandidateAt] = useState(0)
  useEffect(() => { setCandidateAt(0) }, [token?.key, token?.partial])
  const pickScope = (candidate: ScopeCandidate) => {
    const kept = chips.filter((chip) => chip.kind !== candidate.chip.kind)
    updateSearchSession({ text: text.slice(0, token?.start ?? text.length).replace(/\s+$/, ''), chips: [...kept, candidate.chip], selectedId: null })
    inputRef.current?.focus()
  }
  const hasQuery = !picking && (!!text.trim() || chips.some((chip) => chip.kind === 'from' || chip.kind === 'type'))
  const inputRef = useRef<HTMLInputElement>(null)
  const [dateNote, setDateNote] = useState<string | null>(null)

  useRevealSelected(list, selected)

  const open = (hit: SearchHit, beside = false) => {
    if (hit.kind === 'message') updateSearchSession({ selectedId: hit.id })
    if (view.query) rememberSearch(recentScope, view.query)
    onOpen(); openHit(hit, view.query, beside)
  }
  const openName = (row: FoundItem, beside = false) => {
    rememberSearch(recentScope, view.query)
    onOpen()
    row.open(beside)
  }
  const addKind = (type: SearchKind) => { if (!chips.some((chip) => chip.kind === 'type' && chip.type === type)) setChips([...chips, { kind: 'type', type }]) }
  const jumpToDay = async (day: string) => {
    if (!inChat || !day) return
    const messageId = await firstMessageOn(inChat, day)
    if (!messageId) { setDateNote(translate('globalSearch.noMessageFrom', { date: day })); return }
    onOpen(); followLink(storedMessageLink(inChat, messageId))
  }
  const quick: { key: string; icon: ReactNode; label: string; run: (target: HTMLElement) => void; scoped?: boolean }[] = [
    { key: 'member', icon: <Users size={16} />, label: translate('globalSearch.quick.member'), scoped: true,
      run: () => { updateSearchSession({ text: 'from:', selectedId: null }); inputRef.current?.focus() } },
    { key: 'date', icon: <Clock size={16} />, label: translate('globalSearch.quick.date'), scoped: true,
      run: (target) => target.parentElement?.querySelector<HTMLInputElement>('input[type=date]')?.showPicker() },
    ...([['media', Image], ['file', FileText], ['link', scopedSearchIcon(inChat, rootLinkIcon, Link)], ['mention', AtSign], ['starred', Star]] as const)
      .map(([key, Icon]) => ({ key, icon: <Icon size={16} />, label: translate(`globalSearch.kind.${key}`), run: () => addKind(key) })),
  ]
  const recentScope = inChat ?? EVERYWHERE
  const RecentIcon = scopedSearchIcon(inChat, rootRecentIcon, History)
  const [, setForgotten] = useState(0)
  const move = (direction: 1 | -1) => {
    if (!selected) return
    const at = resultIds.indexOf(selected)
    updateSearchSession({ selectedId: resultIds[Math.min(resultIds.length - 1, Math.max(0, at + direction))]! })
  }
  const setChips = (next: SearchChip[]) => updateSearchSession({ chips: next, selectedId: null })
  const countLabel = (count: number) => (view.capped && count >= SEARCH_LIMIT ? CAPPED_COUNT_LABEL : String(count))

  const handleScopeKey = (event: Pick<KeyboardEvent, 'key' | 'preventDefault'>) => {
    if (!picking || !candidates.length || !['ArrowDown', 'ArrowUp', 'Enter'].includes(event.key)) return false
    event.preventDefault()
    if (event.key === 'Enter') pickScope(candidates[Math.min(candidateAt, candidates.length - 1)]!)
    else setCandidateAt(at => Math.min(candidates.length - 1, Math.max(0, at + (event.key === 'ArrowDown' ? 1 : -1))))
    return true
  }
  const searchStatus = () => {
    const sessionIndex = hasQuery && (facet === 'all' || facet === 'task') ? view.sessionIndex : undefined
    return <>
      {picking && (
        <div data-testid="global-search-scope-candidates" className="pt-1">
          <SectionLabel>{translate(token.key === 'from' ? 'globalSearch.pickFrom' : 'globalSearch.pickIn')}</SectionLabel>
          {candidates.length ? candidates.map((candidate, index) => {
            const chat = candidate.chatId ? summaries.get(candidate.chatId) : undefined
            const id = candidate.chatId ?? candidate.userId
            return <ResultRow key={candidate.id} id={id} testId="global-search-name"
              face={candidate.chatId && chat?.kind !== 'dm' ? <ChatFace chatId={candidate.chatId} name={candidate.name} topic={chat?.kind === 'topic'} /> : <PersonFace userId={candidate.userId} name={candidate.name} />}
              title={<Highlighted text={candidate.name} query={token.partial} />} selected={index === Math.min(candidateAt, candidates.length - 1)}
              onSelect={() => setCandidateAt(index)} onOpen={() => pickScope(candidate)} />
          }) : <div className="px-3 py-6 text-center text-sm text-foreground/45">{translate('globalSearch.unresolved', { text: `${token.key}:${token.partial}` })}</div>}
        </div>
      )}
      {view.error && <div role="alert" className="px-3 py-3 text-sm text-[var(--em-foreground-destructive)]">{messageForUser(view.error)}</div>}
      {sessionIndex?.state === 'preparing' && <div role="status" className="px-3 py-3 text-sm text-foreground/50">{sessionIndex.total
        ? translate('globalSearch.indexingTasksProgress', { percent: Math.floor(100 * (sessionIndex.done ?? 0) / sessionIndex.total) })
        : translate('globalSearch.indexingTasks')}</div>}
      {sessionIndex?.state === 'failed' && <div role="alert" className="px-3 py-3 text-sm text-[var(--em-foreground-destructive)]">{translate('globalSearch.indexingTasksFailed')}</div>}
    </>
  }
  const searchLanding = () => {
    if (hasQuery || picking) return null
    const recent = recentSearches(recentScope)
    return <>
      {/* The phone page lists the types one per row, every label on one line. */}
      {!sessions && <SectionLabel className="px-3 pt-4">{translate('globalSearch.byType')}</SectionLabel>}
      <div className="gg-global-search-types grid grid-cols-[repeat(auto-fit,minmax(max(8em,calc((100%_-_0.5rem)/3)),1fr))] gap-1 border-t border-foreground/[0.08] px-1 pt-2 text-[length:var(--font-body)] max-sm:flex max-sm:flex-col max-sm:gap-0 max-sm:border-t-0 max-sm:pt-0" data-testid="global-search-quick">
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
      {dateNote && <div role="status" className="px-3 pt-2 text-sm text-foreground/50">{dateNote}</div>}
      {recent.length > 0 && (
        <div className="gg-global-search-recent px-1 pt-3" data-testid="global-search-recent">
          <div className="flex items-center justify-between px-3 pb-1 text-xs text-foreground/40">
            <span>{translate(inChat ? 'globalSearch.recentHere' : 'globalSearch.recent')}</span>
            <button type="button" data-testid="global-search-recent-clear" className="gg-global-search-recent-clear -my-2 -mr-2 min-h-9 px-2 hover:text-foreground/70 max-sm:min-h-11"
              onClick={() => { forgetSearches(recentScope); setForgotten((count) => count + 1) }}>{translate('globalSearch.clearRecent')}</button>
          </div>
          {recent.map((words) => (
            <button type="button" key={words} onClick={() => updateSearchSession({ text: words, selectedId: null })}
              className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm text-foreground/75 hover:bg-foreground/[0.06] max-sm:min-h-11">
              <RecentIcon size={14} className="text-foreground/40" />{words}
            </button>
          ))}
        </div>
      )}
      <div className="px-3 pb-4 pt-3 text-[length:var(--font-body)] leading-6 text-foreground/50 max-sm:hidden">
          <div>{translate(sessions ? 'globalSearch.introWhat' : 'globalSearch.introWhatChats')}</div>
          <div>{translate('globalSearch.introScope')} <code className="rounded bg-foreground/[0.06] px-1 font-mono text-xs text-foreground/70">in:</code> <code className="rounded bg-foreground/[0.06] px-1 font-mono text-xs text-foreground/70">from:</code></div>
      </div>
    </>
  }
  const searchResults = () => {
    const showNames = !picking && names.length > 0
    const hasResultsQuery = hasQuery && !view.unresolved && !view.error
    return <>
      {hasQuery && view.unresolved && <div className="px-3 py-8 text-center text-sm text-foreground/45">{translate('globalSearch.unresolved', { text: view.unresolved })}</div>}
      {showNames && (
        <div data-testid="global-search-names">
          <SectionLabel>{translate('globalSearch.names')}</SectionLabel>
          {names.map((row) => <ResultRow key={row.id} id={row.id} testId="global-search-name" face={row.face()} title={<Highlighted text={row.name} query={view.query} />} accessory={row.badge}
            selected={selected === row.id} onSelect={() => { if (selected !== row.id) updateSearchSession({ selectedId: row.id }) }} onOpen={(beside) => openName(row, beside)} />)}
        </div>
      )}
      {hasResultsQuery && view.hits === null && <PendingResults awaitsCloud={view.awaitsCloud} />}
      {hasResultsQuery && !view.loading && view.hits !== null && resultIds.length === 0 && (
        <div className="flex flex-col items-center gap-2 px-3 py-10 text-center text-sm text-foreground/45">
          <span>{view.query ? translate('globalSearch.emptyFor', { text: view.query }) : translate(filtersFoundNothing(view.scopes))}</span>
          {view.query && (facet !== 'all' || chips.length > 0) && (
            <button type="button" className="text-[length:var(--font-body)] text-foreground/70 underline-offset-4 hover:underline"
              onClick={() => updateSearchSession({ facet: 'all', chips: [], selectedId: null })}>{translate('globalSearch.widen')}</button>
          )}
        </div>
      )}
      {showNames && ordered.length > 0 && <SectionLabel>{translate('globalSearch.content')}</SectionLabel>}
    </>
  }
  // No line when the other conversations have nothing (❌ "0 more").
  const elsewhere = (() => hasQuery && chips.some(chip => chip.kind === 'in') && view.elsewhere?.count ? view.elsewhere : null)()
  return (
    <div className={PANEL_CLASS} data-testid="global-search" data-global-search-scope={searchPanelScope(inChat)}>
      <SearchFieldRow cancel={<button type="button" data-search-close="" onClick={onClose} className="-mr-2 min-h-11 shrink-0 px-2 text-[length:var(--font-title)] text-foreground sm:hidden">{translate('globalSearch.cancel')}</button>}>
        {chips.map((chip, index) => (
          <span key={`${chip.kind}:${index}`} className="flex h-6 min-w-0 max-w-40 items-center gap-1 rounded-md bg-foreground/[0.06] pl-2 pr-1 text-xs text-foreground/75">
            <span className="truncate">{chipLabel(chip)}</span>
            <button type="button" aria-label={translate('globalSearch.removeChip')} onClick={() => setChips(chips.filter((_, at) => at !== index))}
              className="grid h-5 w-5 place-items-center rounded text-foreground/40 hover:bg-foreground/10 hover:text-foreground"><X className="h-3 w-3" /></button>
          </span>
        ))}
        <input ref={inputRef} autoFocus enterKeyHint="search" value={composition ?? text} data-search-query="" data-testid="global-search-input" aria-label={translate('globalSearch.placeholderNames')}
          placeholder={translate(chips.length ? 'globalSearch.placeholderScoped' : 'globalSearch.placeholderNames')}
          className={FIELD_INPUT_CLASS}
          onCompositionStart={(event) => setComposition(event.currentTarget.value)}
          onCompositionEnd={(event) => { setComposition(null); updateSearchSession({ text: event.currentTarget.value, selectedId: null }) }}
          onChange={(event) => { if (composition === null) updateSearchSession({ text: event.target.value, selectedId: null }); else setComposition(event.target.value) }}
          onKeyDown={(event) => {
            if (composition !== null || isImeComposing(event)) return
            if (handleScopeKey(event)) return
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); move(event.key === 'ArrowDown' ? 1 : -1) }
            else if (event.key === 'Enter') {
              event.preventDefault()
              const name = names.find(row => row.id === selected)
              const hit = ordered.find(row => row.id === selected)
              const beside = event.metaKey || event.ctrlKey
              if (name) openName(name, beside)
              else if (hit) open(hit, beside)
            }
            else if (event.key === 'Backspace' && !event.currentTarget.value && chips.length) { event.preventDefault(); setChips(chips.slice(0, -1)) }
          }} />
      </SearchFieldRow>

      {hasQuery && (
        <div className="relative flex h-9 shrink-0 items-end gap-5 overflow-x-auto border-b border-foreground/[0.08] px-4 [scrollbar-width:none]" role="tablist" onKeyDown={(event) => {
          if (isImeComposing(event)) return
          const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
          const at = tabs.findIndex((tab) => tab === event.target)
          if (at < 0) return
          const next = event.key === 'ArrowRight' ? (at + 1) % tabs.length
            : event.key === 'ArrowLeft' ? (at - 1 + tabs.length) % tabs.length
            : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : -1
          if (next < 0) return
          event.preventDefault()
          tabs[next]?.focus()
          updateSearchSession({ facet: facets[next]!, selectedId: null })
        }}>
          {facets.map((value) => {
            const on = facet === value
            const count = view.counts ? view.counts[value] + allNames.filter(row => inFacet(value, row.agent ? 'task' : 'message', false)).length : null
            return (
              <button type="button" role="tab" aria-selected={on} key={value} tabIndex={on ? 0 : -1}
                onClick={() => updateSearchSession({ facet: value, selectedId: null })}
                className={cn('relative flex h-full shrink-0 items-center gap-2 text-[length:var(--font-body)] transition-colors',
                  on ? 'text-foreground after:absolute after:inset-x-0 after:-bottom-px after:h-[2px] after:rounded-full after:bg-foreground' : 'text-foreground/50 hover:text-foreground/80')}>
                {translate(`globalSearch.facet.${value}`)}
                {/* Reserve the 100+ slot even if the count is unknown or zero: the hidden cap label sets its width. */}
                <span data-count-cap={CAPPED_COUNT_LABEL} className="grid shrink-0 tabular-nums text-foreground/35 before:invisible before:col-start-1 before:row-start-1 before:content-[attr(data-count-cap)]">
                  <span className="col-start-1 row-start-1">{count === null ? <Unknown className="w-full" /> : count ? countLabel(count) : null}</span>
                </span>
              </button>
            )
          })}
          {view.loading && <span aria-hidden className="absolute inset-x-0 -bottom-px h-px overflow-hidden"><span className="block h-full w-1/3 animate-[gs-scan_1s_ease-in-out_infinite] bg-[var(--primary)]" /></span>}
        </div>
      )}

      {/* The previous words' results while these words' are on their way: kept in place and dimmed after 150 ms (.gg-stale, the unknown slot's rule), ❌ emptied per keystroke. */}
      <div ref={setList} data-growing-list="" data-stale={view.stale || undefined} aria-busy={view.stale || undefined}
        className={cn('flex-1 overflow-y-auto px-2', hasQuery && 'min-h-48 pb-2', view.stale && 'gg-stale')} role="listbox" aria-label={translate('globalSearch.results')}>
        {searchStatus()}
        {searchLanding()}
        {searchResults()}
        <GrowingList scroller={list} count={picking ? 0 : lines.length}
          getKey={(index) => { const line = lines[index]!; return line.kind === 'hit' ? line.hit.id : `scope:${line.group.key}` }}
          estimateSize={(index) => { const line = lines[index]!; return line.kind === 'hit' ? HIT_ROW_ESTIMATE : SECTION_LABEL_PX }}
          renderLine={(index) => {
            const line = lines[index]!
            if (line.kind === 'scope') {
              const { group } = line
              return (
                <SectionLabel data-search-scope="" interactive title={translate('globalSearch.scopeTo')} onClick={() => setChips([...chips, group.scope])}
                  trailing={group.session ? <span className="shrink-0 text-foreground/35">{translate('globalSearch.task')}</span> : undefined}>
                  {group.label}
                </SectionLabel>
              )
            }
            const { hit } = line
            const isSelected = hit.id === selected
            const sender = hit.kind === 'message' ? hit.sender ?? translate('globalSearch.system') : translate(hit.role === 'assistant' || hit.activity ? 'globalSearch.agent' : 'globalSearch.you')
            const star = hitStar(hit)
            const row = (
              <ResultRow id={hit.id} testId="global-search-hit" face={<ResultAvatar hit={hit} name={sender} />}
                title={<Highlighted text={hit.text} query={view.query} />} meta={formatWhen(hit.at)} subtitle={sender}
                trailing={star ? <span aria-hidden className="block w-3.5" /> : undefined}
                selected={isSelected} onSelect={() => { if (!isSelected) updateSearchSession({ selectedId: hit.id }) }} onOpen={(beside) => open(hit, beside)} />
            )
            if (!star) return row
            return (
              <StarredHit starred={star.starred} dimmed={starredOnly && !star.starred} onToggle={() => toggleStar(star.hit, !star.starred)}>{row}</StarredHit>
            )
          }}
        />
      </div>

      {elsewhere && (
        <button type="button" data-testid="global-search-elsewhere" onClick={() => setChips(chips.filter((chip) => chip.kind !== 'in'))}
          className="flex shrink-0 items-center border-t border-foreground/[0.08] px-4 py-2 text-left text-[length:var(--font-body)] text-foreground/60 hover:text-foreground">
          {translate('globalSearch.elsewhere', { count: elsewhere.capped ? `${elsewhere.count}+` : String(elsewhere.count) })}
        </button>
      )}

      <PanelHints hints={[{ keys: ['ArrowUp', 'ArrowDown'], label: translate('globalSearch.hintSelect') }, { keys: ['Tab'], label: translate('globalSearch.hintFilter') }]}
        end={{ keys: ['Escape'], label: translate('globalSearch.hintClose') }} />
    </div>
  )
}
