import { IdentityPlaceholder } from '@/components/IdentityPlaceholder'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { GrowingList } from '@gugu/session-ui/react/growing-list'
import { observer } from 'mobx-react-lite'
import { SectionLabel } from '@/components/ui/SectionLabel'
import { AwaitingNetwork } from '@/components/connection/LinkDown'
import { AtSign, Clock, FileText, History, Image, Link, MessageSquare, Star, StarFilled, Users, X } from '@/lib/icons'
import { IconButton } from '@/components/ui/IconButton'
import { useSetMessageStar } from '@/components/chat/useMessageStarActions'
import { useTranslation } from 'react-i18next'
import { FileMark } from '@gugu/session-ui/file-mark'
import { useChatSummaries, useContactAliasMap } from '@/lib/chatSummariesBridge'
import { shownAs } from '@/lib/contactDisplayName'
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
import { firstMessageOn, inFacet, instant, SEARCH_LIMIT, useGlobalSearch, useSelfId, type SearchHit, type SearchView } from './use-global-search'
import { scopeTokenAt, useScopeCandidates, type ScopeCandidate, type ScopeToken } from './search-token-candidates'
import { ChatFace, FIELD_INPUT_CLASS, FINDER_COLUMNS, Highlighted, PANEL_CLASS, PersonFace, ResultRow, SearchFieldRow, useRevealSelected } from './search-panel-parts'
import { sessionAgentBindings } from '../sessions/stores/session-agent-bindings'
import { pickSections } from '@/lib/pick/pickSections'
import { readIdentityDirectoryBridge } from '@/lib/identityDirectoryBridge'
import { useNamedItems, type FoundItem } from '../command-palette/palette-chats'
import { commandRegistry } from '@renderer/lib/commands/registry'
import { usePaletteTasks } from '../command-palette/go-to'
import { retryOf } from '@/lib/replica'
import { ReadFailedLine } from '@renderer/lib/ui/read-failed-line'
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
const ResultAvatar = observer(function ResultAvatar({ hit, name, size, me }: { hit: SearchHit; name: string; size: number; me: string }) {
  const system = hit.kind === 'message' && hit.sender === null
  const file = hit.kind === 'message' && hit.file
  const senderId = hit.kind === 'message' ? (system || file ? '' : hit.senderId ?? '')
    : hit.role === 'assistant' ? sessionAgentBindings.bindingFor(hit.taskId)?.agentUserId ?? '' : me
  if (system) return <IdentityPlaceholder size={size} />
  if (senderId) return <PersonFace userId={senderId} name={name} size={size} />
  return (
    <span className="gg-avatar-shape grid shrink-0 place-items-center bg-foreground/[0.07] font-medium text-foreground/55" style={{ width: size, height: size }}>
      {file ? <FileMark name={hit.fileName ?? ''} size={size > AVATAR_PX.sm ? 22 : 18} /> : Array.from(name)[0]}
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
const SECTION_LABEL_PX = 36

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

function useMatchingNames({ query, unresolved, scopes }: SearchView, desktop: boolean) {
  const enabled = !unresolved && !scopes.length
  const named = useNamedItems(!!query && enabled)
  const titles = usePaletteTasks(query, desktop && enabled)
  const tasks = desktop && enabled && !titles.stale ? titles.tasks : []
  const groups = named.conversations.filter(chat => !chat.sameAs)
  const matches = enabled && (query || desktop) ? pickSections<FoundItem>([
    { id: 'tasks', items: tasks, recalled: true, show: NAMED_LIMIT },
    { id: 'chats', items: query ? groups : [], show: NAMED_LIMIT },
    { id: 'people', items: query ? named.people : [], show: NAMED_LIMIT },
  ], query).flatMap(section => section.rows.map(row => row.item)) : []
  // Fetch missing identities before filtering by tab, even if their avatar is not mounted.
  const identities = readIdentityDirectoryBridge()?.getSnapshot()
  const unknown = matches.flatMap(row => row.sameAs && !identities?.[row.sameAs] ? [row.sameAs] : []).join()
  useEffect(() => { if (unknown) readIdentityDirectoryBridge()?.ensure(unknown.split(',')) }, [unknown])
  return { matches, titles, loadingTitles: desktop && enabled && !titles.failed && (!titles.sessions || titles.stale) }
}

/** No words: the filters alone ran on the server and found nothing. */
const filtersFoundNothing = (scopes: readonly SearchChip[]) =>
  scopes.some((chip) => chip.kind === 'type' && chip.type === 'starred') ? 'globalSearch.noStarred' : 'globalSearch.noneForFilters'

const searchPanelScope = (chatId: string | null) => chatId ? 'conversation' : 'everywhere'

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

/** Who is looking and how big a face is here: the phone's rows wear the larger one. */
function useViewer(phone: boolean) {
  const me = useSelfId() ?? ''
  return { me, avatarSize: phone ? AVATAR_PX.md : AVATAR_PX.sm }
}

/**
 * What the field holds. A `from:` / `in:` that is the whole box is drawn as a condition chip and the box holds only the
 * name (❌ `from:` on screen); it stays while an input method composes — the letters of a pinyin syllable are not yet the
 * name, and dropping the token would drop 「谁发的」 the moment they are typed. One written after other words is shown as
 * written.
 */
function queryBox(text: string, composition: string | null, scoped: boolean) {
  const written = scopeTokenAt(text)
  const token = composition === null || written?.start === 0 ? written : null
  const tokenChip = token?.start === 0 ? token : null
  if (tokenChip) return { token, tokenChip, shown: tokenChip.partial, prefix: `${tokenChip.key}:`, placeholderKey: 'globalSearch.placeholderName' as const }
  return { token, tokenChip, shown: text, prefix: '', placeholderKey: scoped ? 'globalSearch.placeholderScoped' as const : 'globalSearch.placeholderNames' as const }
}

/** The condition a lone `from:` / `in:` is drawn as, with its cross. */
function TokenChip({ token, onRemove }: { token: ScopeToken | null; onRemove: () => void }) {
  const { translate } = useSessionMessages()
  if (!token) return null
  return (
    <span data-token-chip="" className="flex h-6 shrink-0 items-center gap-1 rounded-md bg-foreground/[0.06] pl-2 pr-1 text-xs text-foreground/75">
      <span>{translate(token.key === 'from' ? 'globalSearch.pickFrom' : 'globalSearch.pickIn')}</span>
      <button type="button" aria-label={translate('globalSearch.removeChip')} onClick={onRemove}
        className="grid h-5 w-5 place-items-center rounded text-foreground/40 hover:bg-foreground/10 hover:text-foreground"><X className="h-3 w-3" /></button>
    </span>
  )
}

/** Nothing for these words: says so, and offers to drop what narrows the search. */
function NothingFound({ query, scopes, narrowed }: { query: string; scopes: SearchView['scopes']; narrowed: boolean }) {
  const { translate } = useSessionMessages()
  return (
    <div className="flex flex-col items-center gap-2 px-3 py-10 text-center text-sm text-foreground/45">
      <span>{query ? translate('globalSearch.emptyFor', { text: query }) : translate(filtersFoundNothing(scopes))}</span>
      {query && narrowed && (
        <button type="button" className="text-[length:var(--font-body)] text-foreground/70 underline-offset-4 hover:underline"
          onClick={() => updateSearchSession({ facet: 'all', chips: [], selectedId: null })}>{translate('globalSearch.widen')}</button>
      )}
    </div>
  )
}

/** The list's box: a little air under the field once there is something in it; a line above the names being picked. */
function listClassName({ hasQuery, picking, phone, stale }: { hasQuery: boolean; picking: boolean; phone: boolean; stale: boolean }) {
  return cn('flex-1 overflow-y-auto px-2', (hasQuery || picking) && 'pt-1', picking && !phone && 'border-t border-foreground/[0.08] pb-2',
    hasQuery && 'min-h-48 pb-2', stale && 'gg-stale')
}

const hasSearchTerms = (text: string, chips: SearchChip[], picking: boolean) =>
  !picking && (!!text.trim() || chips.some(chip => chip.kind === 'from' || chip.kind === 'type'))

/** Search chats and local sessions. Opening a result yields focus to it instead of returning focus to the opener. */
export function GlobalSearch({ sessions, phone = false, desktop = false, currentGroupId, onClose, onOpen }: {
  desktop?: boolean
  currentGroupId?: string
  sessions: boolean
  /** The host is the phone shell: this panel does not ask by itself (ui-visual-spec §2). */
  phone?: boolean
  onClose: () => void
  onOpen: () => void
}) {
  const { translate } = useSessionMessages()
  const { me, avatarSize } = useViewer(phone)
  const { text, chips, facet, selectedId } = useSearchSession()
  const summaries = useChatSummaries()
  const aliases = useContactAliasMap()
  const { view, hitStar, toggleStar } = useStarHold(useGlobalSearch(text, chips, facet, sessions), JSON.stringify([text, chips, facet]))
  const starredOnly = chips.some((chip) => chip.kind === 'type' && chip.type === 'starred')
  const [composition, setComposition] = useState<string | null>(null)
  const [list, setList] = useState<HTMLDivElement | null>(null)
  const facets: readonly SearchFacet[] = sessions ? ['all', 'message', 'task', 'file'] : ['all', 'message', 'file']

  const chatName = (chatId: string) => summaries.get(chatId)?.alias || summaries.get(chatId)?.name || translate('globalSearch.unknownChat')
  const chipLabel = (chip: SearchChip) => chip.kind === 'in' ? chatName(chip.chatId) : chip.kind === 'in-task' ? chip.title : chip.kind === 'type' ? translate(`globalSearch.kind.${chip.type}`) : shownAs(chip.name, aliases[chip.userId])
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
  const { matches: allNames, titles, loadingTitles } = useMatchingNames(view, desktop)
  const names = allNames.filter(row => inFacet(facet, row.agent ? 'task' : 'message', false))
  const resultIds = [...names.map(row => row.id), ...ordered.map(hit => hit.id)]
  const selected = resultIds.find(id => id === selectedId) ?? resultIds[0]
  const inChat = chips.find((chip) => chip.kind === 'in')?.chatId ?? null
  const { token, tokenChip, shown, prefix, placeholderKey } = queryBox(text, composition, chips.length > 0)
  const candidates = useScopeCandidates(token, inChat)
  const picking = !!token
  const [candidateAt, setCandidateAt] = useState(0)
  useEffect(() => { setCandidateAt(0) }, [token?.key, token?.partial])
  const pickScope = (candidate: ScopeCandidate) => {
    const kept = chips.filter((chip) => chip.kind !== candidate.chip.kind)
    updateSearchSession({ text: text.slice(0, token?.start ?? text.length).replace(/\s+$/, ''), chips: [...kept, candidate.chip], selectedId: null })
    inputRef.current?.focus()
  }
  const hasQuery = hasSearchTerms(text, chips, picking)
  const inputRef = useRef<HTMLInputElement>(null)
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [dateNote, setDateNote] = useState<string | null>(null)

  useRevealSelected(list, selected)

  const open = (hit: SearchHit, beside = false) => {
    if (hit.kind === 'message') updateSearchSession({ selectedId: hit.id })
    if (view.query) rememberSearch(recentScope, view.query)
    onOpen(); openHit(hit, view.query, beside)
  }
  const openName = (row: FoundItem, beside = false) => {
    if (view.query) rememberSearch(recentScope, view.query)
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
  const inScope = chips.some((chip) => chip.kind === 'in' || chip.kind === 'in-task')
  const typeToken = (key: 'from:' | 'in:') => () => { updateSearchSession({ text: key, selectedId: null }); inputRef.current?.focus() }
  const quick: { key: string; icon: ReactNode; label: string; run: (target: HTMLElement) => void; scoped?: boolean }[] = [
    { key: 'member', icon: <Users size={14} />, label: translate('globalSearch.pickFrom'), scoped: true, run: typeToken('from:') },
    { key: 'date', icon: <Clock size={14} />, label: translate('globalSearch.quick.date'), scoped: true,
      run: (target) => target.parentElement?.querySelector<HTMLInputElement>('input[type=date]')?.showPicker() },
    ...(inScope ? [] : [
      { key: 'who', icon: <Users size={14} />, label: translate('globalSearch.pickFrom'), run: typeToken('from:') },
      { key: 'where', icon: <MessageSquare size={14} />, label: translate('globalSearch.pickIn'), run: typeToken('in:') },
    ]),
    ...([['media', Image], ['file', FileText], ['link', Link], ['mention', AtSign], ['starred', Star]] as const)
      .map(([key, Icon]) => ({ key, icon: <Icon size={14} />, label: translate(`globalSearch.kind.${key}`), run: () => addKind(key) })),
  ]
  const recentScope = inChat ?? EVERYWHERE
  const [, setForgotten] = useState(0)
  const move = (direction: 1 | -1) => {
    if (!selected) return
    const at = resultIds.indexOf(selected)
    updateSearchSession({ selectedId: resultIds[Math.min(resultIds.length - 1, Math.max(0, at + direction))]! })
  }
  const setChips = (next: SearchChip[]) => updateSearchSession({ chips: next, selectedId: null })
  const countLabel = (count: number) => (view.capped && count >= SEARCH_LIMIT ? CAPPED_COUNT_LABEL : String(count))

  const changeText = (value: string) => {
    if (desktop && !chips.length && !text && value === '>' && commandRegistry.dispatch('app.commandPalette')) return
    updateSearchSession({ text: prefix + value, selectedId: null })
  }
  const handleScopeKey = (event: Pick<KeyboardEvent, 'key' | 'preventDefault'>) => {
    if (!picking || !candidates.length || !['ArrowDown', 'ArrowUp', 'Enter'].includes(event.key)) return false
    event.preventDefault()
    if (event.key === 'Enter') pickScope(candidates[Math.min(candidateAt, candidates.length - 1)]!)
    else setCandidateAt(at => Math.min(candidates.length - 1, Math.max(0, at + (event.key === 'ArrowDown' ? 1 : -1))))
    return true
  }
  const searchControls = () => {
    if (!desktop || picking) return null
    return <>
        {currentGroupId && !view.scopes.some(chip => chip.kind === 'in' || chip.kind === 'in-task') && (
          <button type="button" data-testid="global-search-current-group" title={chatName(currentGroupId)}
            className="shrink-0 rounded-lg bg-foreground/5 px-2 py-1 text-sm text-foreground/75 hover:bg-foreground/10"
            onClick={() => { setChips([...chips, { kind: 'in', chatId: currentGroupId }]); inputRef.current?.focus() }}>
            {translate('globalSearch.currentGroup')}
          </button>
        )}
        {!hasQuery && (
          <button type="button" aria-expanded={filtersOpen} data-testid="global-search-filter-toggle"
            className="h-8 shrink-0 rounded-lg px-2 text-sm text-foreground/70 hover:bg-foreground/5 aria-expanded:bg-foreground/10"
            onClick={() => setFiltersOpen(!filtersOpen)}>
            {translate('globalSearch.filters')}
          </button>
        )}
    </>
  }
  const searchStatus = () => {
    const sessionIndex = hasQuery && (facet === 'all' || facet === 'task') ? view.sessionIndex : undefined
    return <>
      {picking && (
        <div data-testid="global-search-scope-candidates" className="pt-1">
          {!tokenChip && <SectionLabel>{translate(token.key === 'from' ? 'globalSearch.pickFrom' : 'globalSearch.pickIn')}</SectionLabel>}
          {candidates.length ? candidates.map((candidate, index) => {
            const chat = candidate.chatId ? summaries.get(candidate.chatId) : undefined
            const id = candidate.chatId ?? candidate.userId
            return <ResultRow key={candidate.id} id={id} testId="global-search-name"
              face={candidate.chatId && chat?.kind !== 'dm' ? <ChatFace chatId={candidate.chatId} name={candidate.name} topic={chat?.kind === 'topic'} size={avatarSize} /> : <PersonFace userId={candidate.userId} name={candidate.name} size={avatarSize} />}
              title={<Highlighted text={candidate.name} query={token.partial} />} selected={index === Math.min(candidateAt, candidates.length - 1)}
              onSelect={() => setCandidateAt(index)} onOpen={() => pickScope(candidate)} />
          }) : <div className="px-3 py-6 text-center text-sm text-foreground/45">{translate('globalSearch.unresolved', { text: tokenChip ? token.partial : `${token.key}:${token.partial}` })}</div>}
        </div>
      )}
      {view.error && <ReadFailedLine className="px-3 py-2" message={messageForUser(view.error)} onRetry={view.retry} />}
      {desktop && titles.failed && <ReadFailedLine className="px-3 py-2" message={translate('palette.searchFailed')} onRetry={retryOf(titles.reading)} />}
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
      {(!desktop || filtersOpen) && <div className="gg-global-search-types -mx-2 flex flex-wrap gap-2 border-t border-foreground/[0.08] px-4 py-3" data-testid="global-search-quick">
        {quick.filter((item) => !item.scoped || inChat).map((item) => (
          <span key={item.key} className="relative flex">
            <button type="button" data-quick={item.key} onClick={(event) => item.run(event.currentTarget)}
              className="flex h-8 items-center gap-[6px] rounded-lg bg-foreground/5 px-[10px] text-[length:var(--font-body)] text-foreground hover:bg-foreground/[0.09]">
              <span className="grid shrink-0 place-items-center text-foreground/45">{item.icon}</span>{item.label}
            </button>
            {item.key === 'date' && <input type="date" aria-label={item.label} tabIndex={-1} className="pointer-events-none absolute inset-0 opacity-0"
              onChange={(event) => { setDateNote(null); jumpToDay(event.currentTarget.value).catch((error: unknown) => setDateNote(messageForUser(error))) }} />}
          </span>
        ))}
      </div>}
      {dateNote && <div role="status" className="px-3 pt-2 text-sm text-foreground/50">{dateNote}</div>}
      {recent.length > 0 && (
        <div className="gg-global-search-recent pb-2" data-testid="global-search-recent">
          <div className="gg-global-search-recent-label flex h-7 items-center justify-between px-2 text-[length:var(--font-caption)] font-medium text-[var(--muted-fg)]">
            <span>{translate(inChat ? 'globalSearch.recentHere' : 'globalSearch.recent')}</span>
            <button type="button" data-testid="global-search-recent-clear" className="gg-global-search-recent-clear -mr-2 min-h-9 px-2 font-normal hover:text-foreground/70 max-sm:min-h-11"
              onClick={() => { forgetSearches(recentScope); setForgotten((count) => count + 1) }}>{translate('globalSearch.clearRecent')}</button>
          </div>
          {recent.map((words) => (
            <button type="button" key={words} onClick={() => updateSearchSession({ text: words, selectedId: null })}
              className="gg-global-search-recent-words flex h-10 w-full items-center gap-[var(--search-gap,8px)] rounded-[var(--radius-control)] px-2 text-left text-[length:var(--font-body)] text-foreground hover:bg-foreground/[0.06]">
              <span className="grid w-[var(--search-col,auto)] shrink-0 place-items-center"><History size={16} className="text-[var(--muted-fg)]" /></span>
              <span className="min-w-0 truncate">{words}</span>
            </button>
          ))}
        </div>
      )}
    </>
  }
  const resultStatus = () => {
    if (!hasQuery || view.unresolved || view.error) return null
    if (view.hits === null || (loadingTitles && !resultIds.length)) return <PendingResults awaitsCloud={view.awaitsCloud} />
    if (view.loading || loadingTitles || titles.failed || resultIds.length) return null
    return <NothingFound query={view.query} scopes={view.scopes} narrowed={facet !== 'all' || chips.length > 0} />
  }
  const searchResults = () => {
    const showNames = !picking && names.length > 0
    return <>
      {hasQuery && view.unresolved && <div className="px-3 py-8 text-center text-sm text-foreground/45">{translate('globalSearch.unresolved', { text: view.unresolved })}</div>}
      {showNames && (
        <div data-testid="global-search-names">
          <SectionLabel>{translate(view.query ? 'globalSearch.names' : 'palette.recentTasks')}</SectionLabel>
          {names.map((row) => <ResultRow key={row.id} id={row.id} testId="global-search-name" face={row.face(avatarSize)} title={<Highlighted text={row.name} query={view.query} />} accessory={row.badge}
            selected={selected === row.id} onSelect={() => { if (selected !== row.id) updateSearchSession({ selectedId: row.id }) }} onOpen={(beside) => openName(row, beside)} />)}
        </div>
      )}
      {resultStatus()}
      {showNames && ordered.length > 0 && inChat && <SectionLabel>{translate('globalSearch.content')}</SectionLabel>}
    </>
  }
  // No line when the other conversations have nothing (❌ "0 more").
  const elsewhere = (() => hasQuery && chips.some(chip => chip.kind === 'in') && view.elsewhere?.count ? view.elsewhere : null)()
  return (
    <div className={cn(PANEL_CLASS, FINDER_COLUMNS, desktop && 'min-h-0 flex-1 max-h-none overflow-hidden!')} data-testid="global-search" data-global-search-scope={searchPanelScope(inChat)}>
      {desktop && <div data-modal-drag="" data-testid="global-search-drag" aria-hidden="true" className="window-no-drag-region h-3 shrink-0 cursor-grab touch-none active:cursor-grabbing" />}
      <SearchFieldRow cancel={<button type="button" data-search-close="" onClick={onClose} className="-mr-2 min-h-11 shrink-0 px-2 text-[length:var(--font-title)] text-foreground sm:hidden">{translate('globalSearch.cancel')}</button>}>
        {chips.map((chip, index) => (
          <span key={`${chip.kind}:${index}`} className="flex h-6 min-w-0 max-w-40 items-center gap-1 rounded-md bg-foreground/[0.06] pl-2 pr-1 text-xs text-foreground/75">
            <span className="truncate">{chipLabel(chip)}</span>
            <button type="button" aria-label={translate('globalSearch.removeChip')} onClick={() => setChips(chips.filter((_, at) => at !== index))}
              className="grid h-5 w-5 place-items-center rounded text-foreground/40 hover:bg-foreground/10 hover:text-foreground"><X className="h-3 w-3" /></button>
          </span>
        ))}
        <TokenChip token={tokenChip} onRemove={() => { setComposition(null); updateSearchSession({ text: '', selectedId: null }); inputRef.current?.focus() }} />
        <input ref={inputRef} autoFocus enterKeyHint="search" value={composition ?? shown} data-search-query="" data-testid="global-search-input" aria-label={translate('globalSearch.placeholderNames')}
          placeholder={translate(placeholderKey)}
          className={FIELD_INPUT_CLASS}
          onCompositionStart={(event) => setComposition(event.currentTarget.value)}
          onCompositionEnd={(event) => { setComposition(null); changeText(event.currentTarget.value) }}
          onChange={(event) => { if (composition === null) changeText(event.target.value); else setComposition(event.target.value) }}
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
            else if (event.key === 'Backspace' && tokenChip && !tokenChip.partial) { event.preventDefault(); updateSearchSession({ text: '', selectedId: null }) }
            else if (event.key === 'Backspace' && !event.currentTarget.value && chips.length) { event.preventDefault(); setChips(chips.slice(0, -1)) }
          }} />
        {searchControls()}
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
                className={cn('relative flex h-full shrink-0 items-center gap-[6px] text-[length:var(--font-body)] transition-colors',
                  on ? 'text-foreground after:absolute after:inset-x-0 after:-bottom-px after:h-[2px] after:rounded-full after:bg-foreground' : 'text-foreground/50 hover:text-foreground/80')}>
                {translate(`globalSearch.facet.${value}`)}
                {/* Reserve the 100+ slot even if the count is unknown or zero: the hidden cap label sets its width. */}
                <span data-count-cap={CAPPED_COUNT_LABEL} className="grid shrink-0 text-[length:var(--font-caption)] tabular-nums text-foreground/35 before:invisible before:col-start-1 before:row-start-1 before:content-[attr(data-count-cap)]">
                  <span className="col-start-1 row-start-1">{count === null ? <Unknown className="w-full" /> : countLabel(count)}</span>
                </span>
              </button>
            )
          })}
          {view.loading && <span aria-hidden className="absolute inset-x-0 -bottom-px h-px overflow-hidden"><span className="block h-full w-1/3 animate-[gs-scan_1s_ease-in-out_infinite] bg-[var(--primary)]" /></span>}
        </div>
      )}

      {/* The previous words' results while these words' are on their way: kept in place and dimmed after 150 ms (.gg-stale, the unknown slot's rule), ❌ emptied per keystroke. */}
      <div ref={setList} data-growing-list="" data-stale={view.stale || undefined} aria-busy={view.stale || undefined}
        className={cn(listClassName({ hasQuery, picking, phone, stale: view.stale }), desktop && 'min-h-0')} role="listbox" aria-label={translate('globalSearch.results')}>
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
                // The 8 between groups is padding on the line: the list measures a line's box, so a margin would overlap.
                <div className="pt-2">
                  <SectionLabel data-search-scope="" interactive title={translate('globalSearch.scopeTo')} onClick={() => setChips([...chips, group.scope])}
                    trailing={group.session ? <span className="shrink-0 text-foreground/35">{translate('globalSearch.task')}</span> : undefined}>
                    {group.label}
                  </SectionLabel>
                </div>
              )
            }
            const { hit } = line
            const isSelected = hit.id === selected
            const sender = hit.kind === 'message' ? (hit.senderId === me ? translate('globalSearch.you') : hit.sender === null ? translate('globalSearch.system') : shownAs(hit.sender, aliases[hit.senderId ?? '']))
              : translate(hit.role === 'assistant' || hit.activity ? 'globalSearch.agent' : 'globalSearch.you')
            const star = hitStar(hit)
            const row = (
              <ResultRow id={hit.id} testId="global-search-hit" face={<ResultAvatar hit={hit} name={sender} size={avatarSize} me={me} />}
                title={sender} meta={formatWhen(hit.at)} subtitle={<Highlighted text={hit.text} query={view.query} />}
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
      {desktop && (
        <div data-modal-resize="" data-testid="global-search-resize" aria-hidden="true"
          className="window-no-drag-region group ml-auto flex h-3 w-6 shrink-0 cursor-nwse-resize touch-none items-end justify-end pr-1.5 pb-1">
          <span className="size-2 rounded-br-sm border-r border-b border-foreground/35 group-hover:border-foreground/70" />
        </div>
      )}
    </div>
  )
}
