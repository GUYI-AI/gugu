import { isImeComposing } from '@/lib/ime'
import { metadataSeparator } from '@/i18n/format'
import { useCallback, useDeferredValue, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { GrowingList, type GrowingListWindow } from '@gugu/session-ui/react/growing-list'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import type { ContactUser } from '@gugu/core/shared/types/contacts'
import { cn } from '@/lib/cn'
import { X } from '@/lib/icons'
import { useDisplayDevices } from '@/hooks/useCloudComputerName'
import { useLiveDeviceSessions,usePhoneSessionDirectory } from '@/session/shared/remote-sessions/session-directory'
import { useAgentDisplayStatus } from '../../hooks/useAgentDisplayStatus'
import { useMobileShell } from '../../hooks/useMobileShell'
import { AUTOMATION_TEST_IDS } from '../../lib/automationDom'
import { formatCalendarDay } from '@/i18n/format'
import { recentChatActivity, searchContacts, type ContactSearchHit } from '../../lib/contactSearch'
import { displayName, getPinyinInitial } from '../../lib/contactsListSort'
import { rendererLogger } from '../../lib/log'
import { useAuth } from '../../store/auth'
import { useChatStore } from '../../store/chatContext'
import { useContactsStore } from '../../store/contactsContext'
import { useDevicesStore } from '../../store/devicesContext'
import { AgentContactStatusMark } from '../AgentContactStatusMark'
import { AgentHarnessIcon } from '../AgentHarnessIdentity'
import { Avatar } from '../Avatar'
import { useShownAgentContactStatus } from '../contactAgentTone'
import { Marked, SelectionCheckbox } from '../contacts/ContactSearch'
import { ContactsAzIndex } from '../contacts/ContactsLetterPicker'
import { Button } from '../ui/Button'
import { IconButton } from '../ui/IconButton'
import { ListRow } from '../ui/ListRow'
import { SearchField } from '../ui/SearchField'
import { SectionLabel } from '../ui/SectionLabel'
import { pickerModel, projectsOf, type PickerEntry, type PickerSource } from './memberPickerModel'
import { MemberPickerSources } from './MemberPickerSources'

const log = rendererLogger('chat/member-picker')

/** 新建群聊与添加成员共用这一个外壳尺寸:桌面左栏来源 + 右栏列表,手机整屏。 */
export const MEMBER_PICKER_SHEET = { desktopWidth: 'min(740px, 100%)', desktopHeight: 'min(640px, calc(100dvh - 32px))', fullScreenMobile: true } as const

type Row = { entry: PickerEntry; hit?: ContactSearchHit<ContactUser> }

type PickerSelection = {
  onPick: (contact: ContactUser) => void | Promise<void>
  onConfirm?: never
} | {
  onPick?: never
  onConfirm: (ids: string[]) => Promise<readonly string[] | void> | void
}

type MemberPickerProps = PickerSelection & {
  title: string
  confirmLabel: (count: number) => string
  onClose: () => void
  initialSelectedIds?: readonly string[]
  /** 已经在群里的:勾着、不能取消,不进已选。 */
  lockedIds?: ReadonlySet<string>
  /** 不能拉人进来时「人」那一页说的话(项目群 / 没有邀请权限);给了就只能选 Agent。 */
  peopleDenied?: string
  /** Agent 行上替换任务那一句的话(添加成员时的审批状态)。 */
  agentNote?: (id: string) => ReactNode | undefined
  busy?: boolean
  busyLabel?: string
  /** 提交后的说明 / 错误,画在确认按钮上方。 */
  footer?: ReactNode
  /** 选人之外的动作:桌面在确认按钮左边,手机在标题下。确认按钮手机在底栏,标题整行不让。 */
  actions?: ReactNode
  /** 一个可选的人都没有时(通讯录已读到、没在搜、没选人)画的主体;给了它,选人区和确认按钮就收起。 */
  empty?: ReactNode
  underlineMobileSources?: boolean
}

export function MemberPicker(props: MemberPickerProps) {
  const { lockedIds, peopleDenied, busy = false, initialSelectedIds } = props
  const catalog = useMemberPickerCatalog(peopleDenied)
  const { t, mobile, model, contactsStatus, loadingContacts } = catalog
  const { labelOf, deviceLabelOf } = memberPickerSourceLabels(t, model)
  const state = useMemberPickerState(initialSelectedIds, lockedIds)
  const { selected } = state
  const search = useMemberPickerSearch(state.deferredQuery, model)
  const view = memberPickerRows(model, state, search, peopleDenied)
  const { entryOf } = search
  const unavailableSelection = selected.some((id) => !entryOf.has(id))
  const canConfirm = !busy && !loadingContacts && contactsStatus === 'ready' && selected.length > 0 && !unavailableSelection
  const actions = memberPickerActions(props, state, search, view, canConfirm)
  const { lines, lineOfRow } = memberPickerLines(view.visibleRows, view.letters)
  const { bring, jump } = memberPickerLineNavigation(state, lines, lineOfRow)
  const onSearchKeyDown = memberPickerSearchKeys(state, view, actions, bring)
  const onRowKeyDown = memberPickerRowKeys(state, view.visibleRows.length, actions.activate, bring)
  const sourceControls = renderMemberPickerSources({ props, state, view, search, model, mobile, t, labelOf, pickSource: actions.pickSource })
  const list = renderMemberPickerList({ props, state, view, actions, lines, mobile, deviceLabelOf, onRowKeyDown })
  return renderMemberPicker({ props, catalog, state, view, search, actions, canConfirm, unavailableSelection, onSearchKeyDown, sourceControls, list, jump })
}

function useMemberPickerCatalog(peopleDenied: MemberPickerProps['peopleDenied']) {
  usePhoneSessionDirectory()
  const { t } = useTranslation('contacts')
  const mobile = useMobileShell()
  const { contacts, contactsStatus, loadingContacts, refreshContacts } = useContactsStore()
  const currentUserId = useAuth().user?.id ?? null
  const { chats } = useChatStore('chats')
  const devices = useDisplayDevices(useDevicesStore().devices)
  const live = useLiveDeviceSessions()
  const [openedAt] = useState(() => Date.now())

  const reload = useCallback(() => refreshContacts().catch((error: unknown) => log.error({ error: String(error) }, 'refresh contacts failed')), [refreshContacts])
  // 打开时再取一次权威快照(通讯录那份 replica 经它的 store 读),在第一次渲染里就发出(❌ 等挂载后的 effect)。
  useState(() => { void reload() })

  const model = useMemo(
    () => pickerModel({ contacts, currentUserId, devices, live, recentChats: recentChatActivity(chats), now: openedAt, withPeople: !peopleDenied }),
    [contacts, currentUserId, devices, live, chats, openedAt, peopleDenied],
  )
  return { t, mobile, contacts, contactsStatus, loadingContacts, reload, model }
}

type MemberPickerCatalog = ReturnType<typeof useMemberPickerCatalog>
type MemberPickerModel = MemberPickerCatalog['model']

function memberPickerSourceLabels(t: TFunction<'contacts'>, model: MemberPickerModel) {
  const { sources } = model
  const labelOf = (source: PickerSource): string => {
    if (source.kind === 'recent') return t('memberPicker.recent')
    if (source.kind === 'people') return t('panel.contactSectionTitle')
    const { scope, displayLabel, key } = source.section
    if (scope === 'local') return displayLabel ? t('memberPicker.localDevice', { name: displayLabel }) : t('panel.localDeviceSectionTitle')
    if (scope === 'cloud') return t('panel.cloudDeviceSectionTitle')
    return scope === 'device' ? (displayLabel ?? key) : t('panel.agentSectionTitle')
  }
  const deviceLabelOf = (id: string): string | null => {
    const key = model.sourcesOf(id).find((k) => k !== 'recent' && k !== 'people')
    const source = key ? sources.find((s) => s.key === key) : undefined
    return source ? labelOf(source) : null
  }
  return { labelOf, deviceLabelOf }
}

function useMemberPickerState(initialSelectedIds: readonly string[] = [], lockedIds?: ReadonlySet<string>) {
  const [selected, setSelected] = useState<string[]>(() => initialSelectedIds.filter((id) => !lockedIds?.has(id)))
  const [query, setQuery] = useState('')
  const [chosenSource, setChosenSource] = useState<string | null>(null)
  const [searchScope, setSearchScope] = useState('all')
  const [project, setProject] = useState<string | null>(null)
  const [active, setActive] = useState(0)
  const [listEl, setListEl] = useState<HTMLDivElement | null>(null)
  const lineWindowRef = useRef<GrowingListWindow | null>(null)
  const deferredQuery = useDeferredValue(query)
  return { selected, setSelected, query, setQuery, chosenSource, setChosenSource, searchScope, setSearchScope,
    project, setProject, active, setActive, listEl, setListEl, lineWindowRef, deferredQuery }
}

type MemberPickerState = ReturnType<typeof useMemberPickerState>

function useMemberPickerSearch(deferredQuery: string, model: MemberPickerModel) {
  const result = useMemo(() => searchContacts(deferredQuery, {
    people: model.people.map((entry) => entry.contact),
    agents: model.agents.map((entry) => entry.contact),
    groups: [],
    recentAt: model.lastAt,
    extraFields: model.searchFields,
  }), [deferredQuery, model])

  const entryOf = useMemo(() => new Map([...model.people, ...model.agents].map((entry) => [entry.contact.id, entry])), [model])
  const searchRows: Row[] = result ? [...result.people, ...result.agents].map((hit) => ({ entry: entryOf.get(hit.item.id)!, hit })) : []
  const scopeCounts = new Map<string, number>()
  for (const row of searchRows) for (const key of model.sourcesOf(row.entry.contact.id)) scopeCounts.set(key, (scopeCounts.get(key) ?? 0) + 1)
  return { result, entryOf, searchRows, scopeCounts }
}

type MemberPickerSearch = ReturnType<typeof useMemberPickerSearch>

function memberPickerRows(
  model: MemberPickerModel,
  { chosenSource, project, searchScope, active }: MemberPickerState,
  { result, searchRows }: MemberPickerSearch,
  peopleDenied: MemberPickerProps['peopleDenied'],
) {
  const { sources } = model
  const defaultSource = sources.find((source) => source.entries.length > 0 && !(source.kind === 'people' && peopleDenied))?.key ?? 'recent'
  const sourceKey = sources.some((source) => source.key === chosenSource) ? chosenSource! : defaultSource
  const source = sources.find((s) => s.key === sourceKey)!
  const projects = !result && source.kind === 'device' ? projectsOf(source.entries) : []
  const rows: Row[] = result
    ? searchRows.filter((row) => searchScope === 'all' || model.sourcesOf(row.entry.contact.id).includes(searchScope))
    : source.entries.filter((entry) => !project || entry.project === project).map((entry) => ({ entry }))
  const showPeopleDenied = !result && source.kind === 'people' && Boolean(peopleDenied)
  const visibleRows = showPeopleDenied ? [] : rows
  const letters = !result && source.kind === 'people' && visibleRows.length >= 12
  const activeIndex = Math.min(active, Math.max(0, visibleRows.length - 1))
  const showWhere = Boolean(result) || source.kind === 'recent'
  return { sourceKey, source, projects, visibleRows, showPeopleDenied, letters, activeIndex, showWhere }
}

type MemberPickerRows = ReturnType<typeof memberPickerRows>

function memberPickerActions(
  { onPick, onConfirm, lockedIds }: MemberPickerProps,
  { selected, setSelected, query, setQuery, setSearchScope, setChosenSource, setProject, setActive, listEl }: MemberPickerState,
  { entryOf, result }: MemberPickerSearch,
  { visibleRows }: MemberPickerRows,
  canConfirm: boolean,
) {
  const isLocked = (id: string) => lockedIds?.has(id) ?? false
  const toggle = (id: string) => {
    if (isLocked(id)) return
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : onPick ? [id] : [...prev, id]))
  }
  const confirm = async () => {
    if (!canConfirm) return
    if (onPick) {
      const entry = entryOf.get(selected[0]!)!
      await onPick(entry.contact)
      return
    }
    const keep = await onConfirm(selected.filter((id) => !isLocked(id)))
    if (keep) setSelected([...keep])
  }
  const pickSource = (key: string) => {
    if (result) setSearchScope(key)
    else { setChosenSource(key); setProject(null) }
    setActive(0)
    if (listEl) listEl.scrollTop = 0
  }
  const changeQuery = (value: string) => {
    if (!value.trim()) setSearchScope('all')
    setQuery(value)
    setActive(0)
  }
  const activate = (index: number) => {
    const row = visibleRows[index]
    if (!row) return
    toggle(row.entry.contact.id)
    if (query.trim()) changeQuery('')
  }
  return { isLocked, toggle, confirm, pickSource, changeQuery, activate }
}

type MemberPickerActions = ReturnType<typeof memberPickerActions>
type BringPickerRow = (index: number, focus?: boolean) => void

function memberPickerSearchKeys(
  { query, selected, setActive, setSelected }: MemberPickerState,
  { activeIndex, visibleRows }: MemberPickerRows,
  { confirm, activate }: MemberPickerActions,
  bring: BringPickerRow,
) {
  return (event: KeyboardEvent<HTMLInputElement>) => {
    if (isImeComposing(event)) return
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void confirm() }
    else if (event.key === 'Enter') { event.preventDefault(); activate(activeIndex) }
    else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const next = Math.max(0, Math.min(visibleRows.length - 1, activeIndex + (event.key === 'ArrowDown' ? 1 : -1)))
      setActive(next)
      bring(next)
    } else if (event.key === 'Backspace' && !query && selected.length > 0) { event.preventDefault(); setSelected((prev) => prev.slice(0, -1)) }
  }
}

function memberPickerRowKeys(
  { setActive }: MemberPickerState,
  visibleRowCount: number,
  activate: MemberPickerActions['activate'],
  bring: BringPickerRow,
) {
  return (index: number) => (event: KeyboardEvent<HTMLDivElement>) => {
    if (isImeComposing(event)) return
    if (event.key === ' ' || event.key === 'Enter') { event.preventDefault(); activate(index) }
    else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const next = Math.max(0, Math.min(visibleRowCount - 1, index + (event.key === 'ArrowDown' ? 1 : -1)))
      setActive(next)
      bring(next, true)
    }
  }
}

function memberPickerLines(visibleRows: Row[], letters: boolean) {
  // @@@growing-list: the candidates mount around the visible part of the list; a letter's head stays stuck at the top.
  const lines: ({ kind: 'head'; letter: string } | { kind: 'option'; index: number })[] = []
  const lineOfRow: number[] = []
  let lastLetter: string | null = null
  visibleRows.forEach((row, index) => {
    const letter = letters ? getPinyinInitial(displayName(row.entry.contact)) : null
    if (letter && letter !== lastLetter) lines.push({ kind: 'head', letter })
    lastLetter = letter ?? lastLetter
    lineOfRow.push(lines.length)
    lines.push({ kind: 'option', index })
  })
  return { lines, lineOfRow }
}

type MemberPickerLines = ReturnType<typeof memberPickerLines>['lines']

function memberPickerLineNavigation(
  { lineWindowRef, listEl }: MemberPickerState,
  lines: MemberPickerLines,
  lineOfRow: number[],
) {
  const jump = (letter: string) => {
    const line = lines.findIndex((one) => one.kind === 'head' && one.letter === letter)
    if (line >= 0) lineWindowRef.current?.scrollToIndex(line, { align: 'start' })
  }
  /** Scroll a candidate into the window (it may not be mounted), then focus it once it is drawn. */
  function bring(index: number, focus = false) {
    lineWindowRef.current?.scrollToIndex(lineOfRow[index]!, { align: 'auto' })
    if (focus) requestAnimationFrame(() => listEl?.querySelector<HTMLElement>(`[data-option-index="${index}"]`)?.focus())
  }
  return { bring, jump }
}

function renderMemberPickerSources({
  props: { underlineMobileSources = false }, state: { selected, searchScope }, view: { sourceKey },
  search: { result, searchRows, scopeCounts }, model, mobile, t, labelOf, pickSource,
}: {
  props: MemberPickerProps
  state: MemberPickerState
  view: MemberPickerRows
  search: MemberPickerSearch
  model: MemberPickerModel
  mobile: boolean
  t: TFunction<'contacts'>
  labelOf: (source: PickerSource) => string
  pickSource: MemberPickerActions['pickSource']
}) {
  const { sources } = model
  return <MemberPickerSources mobile={mobile} underline={underlineMobileSources} searching={Boolean(result)}
    value={result ? searchScope : sourceKey} onChange={pickSource} items={[
      ...(result ? [{ key: 'all', label: t('memberPicker.allResults'), count: searchRows.length, picked: 0 }] : []),
      ...sources.map(source => ({ key: source.key, label: labelOf(source),
        count: result ? scopeCounts.get(source.key) ?? 0 : source.entries.length,
        picked: selected.filter(id => model.sourcesOf(id).includes(source.key)).length })),
    ]} />
}

function renderMemberPickerList({
  props: { agentNote }, state: { listEl, lineWindowRef, selected, setActive }, view: { visibleRows, activeIndex, showWhere },
  actions: { isLocked, activate }, lines, mobile, deviceLabelOf, onRowKeyDown,
}: {
  props: MemberPickerProps
  state: MemberPickerState
  view: MemberPickerRows
  actions: MemberPickerActions
  lines: MemberPickerLines
  mobile: boolean
  deviceLabelOf: (id: string) => string | null
  onRowKeyDown: ReturnType<typeof memberPickerRowKeys>
}) {
  return (
    <GrowingList
      scroller={listEl}
      count={lines.length}
      getKey={(line) => { const one = lines[line]!; return one.kind === 'head' ? `letter:${one.letter}` : visibleRows[one.index]!.entry.contact.id }}
      estimateSize={(line) => (lines[line]!.kind === 'head' ? 28 : 56)}
      isSticky={(line) => lines[line]!.kind === 'head'}
      windowRef={(lineWindow) => { lineWindowRef.current = lineWindow }}
      renderLine={(line) => {
        const one = lines[line]!
        if (one.kind === 'head') return <SectionLabel data-letter-section={one.letter} className="bg-[var(--modal-bg)]">{one.letter}</SectionLabel>
        const { index } = one
        const row = visibleRows[index]!
        const id = row.entry.contact.id
        return (
          <PickerOption row={row} index={index} mobile={mobile} active={index === activeIndex} checked={isLocked(id) || selected.includes(id)} locked={isLocked(id)}
            where={showWhere ? deviceLabelOf(id) : null} note={agentNote?.(id)} onToggle={() => { setActive(index); activate(index) }} onKeyDown={onRowKeyDown(index)} />
        )
      }}
    />
  )
}

function renderMemberPicker({
  props: { title, confirmLabel, onClose, busy = false, busyLabel, footer, actions: extraActions, empty, underlineMobileSources = false, peopleDenied },
  catalog, state, view, search, actions, canConfirm, unavailableSelection, onSearchKeyDown, sourceControls, list, jump,
}: {
  props: MemberPickerProps
  catalog: MemberPickerCatalog
  state: MemberPickerState
  view: MemberPickerRows
  search: MemberPickerSearch
  actions: MemberPickerActions
  canConfirm: boolean
  unavailableSelection: boolean
  onSearchKeyDown: ReturnType<typeof memberPickerSearchKeys>
  sourceControls: ReactNode
  list: ReactNode
  jump: (letter: string) => void
}) {
  const { t, mobile, loadingContacts, contactsStatus, model } = catalog
  const { selected, query } = state
  const { sources } = model
  const { confirm } = actions
  const confirmButton = (
    <Button variant="primary" size={mobile ? 'lg' : 'md'} disabled={!canConfirm} onClick={() => void confirm()}>
      {busy && busyLabel ? busyLabel : confirmLabel(selected.length)}
    </Button>
  )
  const closeButton = <IconButton aria-label={t('common.close')} onClick={onClose}><X size={18} /></IconButton>
  const showEmpty = empty != null && !loadingContacts && contactsStatus === 'ready' && !query && selected.length === 0 && sources.every((s) => s.entries.length === 0)
  const body = !showEmpty && renderMemberPickerBody({
    catalog, state, view, search, actions, peopleDenied, extraActions, underlineMobileSources,
    unavailableSelection, onSearchKeyDown, sourceControls, list, jump,
  })

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="member-picker" data-picker-empty={showEmpty ? '' : undefined}>
      <div className={cn('flex items-center gap-2', mobile ? '!px-3 !pt-3 !pb-2' : '!px-5 !pt-4 !pb-3')}>
        {mobile ? closeButton : null}
        <h3 className={cn('m-0 min-w-0 flex-1 truncate text-[length:var(--font-heading)] font-semibold text-[var(--text-primary)]', mobile && 'text-center')}>{title}</h3>
        {mobile ? <span aria-hidden className="w-[var(--control-h-touch)]" /> : closeButton}
      </div>
      {showEmpty ? <div className="flex min-h-0 flex-1 items-center justify-center !p-6">{empty}</div> : body}
      {footer}
      {showEmpty ? null : mobile ? <div className="flex shrink-0 flex-col border-t border-[var(--border-subtle)] !px-3 !py-2">{confirmButton}</div>
        : <div className="flex shrink-0 items-center justify-end gap-2 border-t border-[var(--border-subtle)] !px-5 !py-3">{extraActions ? <div className="me-auto min-w-0">{extraActions}</div> : null}{confirmButton}</div>}
    </div>
  )
}

function renderMemberPickerBody({
  catalog, state, view, search, actions, peopleDenied, extraActions, underlineMobileSources,
  unavailableSelection, onSearchKeyDown, sourceControls, list, jump,
}: {
  catalog: MemberPickerCatalog
  state: MemberPickerState
  view: MemberPickerRows
  search: MemberPickerSearch
  actions: MemberPickerActions
  peopleDenied: MemberPickerProps['peopleDenied']
  extraActions: ReactNode
  underlineMobileSources: boolean
  unavailableSelection: boolean
  onSearchKeyDown: ReturnType<typeof memberPickerSearchKeys>
  sourceControls: ReactNode
  list: ReactNode
  jump: (letter: string) => void
}) {
  const { t, mobile, loadingContacts, contactsStatus } = catalog
  const { selected, query } = state
  const { visibleRows, activeIndex } = view
  const { entryOf } = search
  const { toggle, changeQuery } = actions
  const resultsPanel = renderMemberPickerResults({ catalog, state, view, peopleDenied, list, jump })
  return <>
    {mobile && extraActions ? <div className="flex shrink-0 !px-3 !pb-2">{extraActions}</div> : null}
    <div className={mobile ? '!px-3 !pb-2' : '!px-5 !pb-2'}>
      <SearchField value={query} onChange={(event) => changeQuery(event.target.value)} onKeyDown={onSearchKeyDown} placeholder={t('createGroup.searchPlaceholder')}
        clearLabel={t('friendSearch.clearSearch')} onClear={() => changeQuery('')} autoFocus={!mobile}
        role="combobox" aria-expanded aria-controls="member-picker-list" aria-activedescendant={visibleRows[activeIndex] ? `member-option-${visibleRows[activeIndex].entry.contact.id}` : undefined} />
    </div>
    {renderSelectedMembers(selected, entryOf, toggle, mobile, t)}
    {mobile ? sourceControls : null}
    <div className={cn('flex min-h-0 flex-1', !(mobile && underlineMobileSources) && 'border-t border-[var(--border-subtle)]')}>
      {!mobile ? sourceControls : null}
      {resultsPanel}
    </div>
    {!loadingContacts && contactsStatus === 'ready' && unavailableSelection ? <p role="alert" className="!m-0 !px-5 !py-2 text-[length:var(--font-caption)] text-[var(--danger-fg)]">{t('memberPicker.selectionUnavailable')}</p> : null}
  </>
}

function renderMemberPickerResults({
  catalog: { t, mobile, contacts, loadingContacts, contactsStatus, reload },
  state: { project, setProject, setActive, setListEl },
  view: { source, projects, visibleRows, showPeopleDenied, letters }, peopleDenied, list, jump,
}: {
  catalog: MemberPickerCatalog
  state: MemberPickerState
  view: MemberPickerRows
  peopleDenied: MemberPickerProps['peopleDenied']
  list: ReactNode
  jump: (letter: string) => void
}) {
  const loading = contacts.length === 0 && (loadingContacts || contactsStatus === 'loading')
  const failed = contacts.length === 0 && !loadingContacts && contactsStatus === 'error'
  const emptyText = contacts.length === 0 ? t('createGroup.emptyContacts') : t('createGroup.noResults')
  return (
    <div className="relative flex min-w-0 flex-1 flex-col">
      {projects.length > 0 ? (
        <div role="radiogroup" className="flex shrink-0 flex-wrap gap-2 !px-3 !pt-2">
          {[{ name: null, count: source.entries.length }, ...projects].map((p) => (
            <Button key={p.name ?? ''} variant="option" size="sm" role="radio" aria-checked={project === p.name} onClick={() => { setProject(p.name); setActive(0) }} className="!rounded-[var(--radius-capsule)]">
              {p.name ?? t('memberPicker.allProjects')} <span className="tabular-nums text-[var(--muted-fg)]">{p.count}</span>
            </Button>
          ))}
        </div>
      ) : null}
      <div ref={setListEl} data-growing-list="" id="member-picker-list" role="listbox" aria-multiselectable="true" className={cn('min-h-0 flex-1 overflow-y-auto !px-2 !pb-3', letters && !mobile && '!pr-6')}>
        {loading ? <p className="!m-0 !p-8 text-center text-[length:var(--font-body)] text-[var(--muted-fg)]">{t('common.loading')}</p>
          : failed ? <div className="!p-8 text-center text-[length:var(--font-body)] text-[var(--muted-fg)]">{t('common.loadFailed')} <Button variant="ghost" size="sm" onClick={() => void reload()}>{t('common.retry')}</Button></div>
          : showPeopleDenied ? <p data-testid={AUTOMATION_TEST_IDS.groupMembersPickerHumanDenied} className="!m-0 !p-6 text-center text-[length:var(--font-body)] leading-relaxed text-[var(--muted-fg)]">{peopleDenied}</p>
          : visibleRows.length === 0 ? <p className="!m-0 !p-8 text-center text-[length:var(--font-body)] text-[var(--muted-fg)]">{emptyText}</p>
          : list}
      </div>
      {letters ? <ContactsAzIndex mobile={mobile} present={new Set(visibleRows.map((row) => getPinyinInitial(displayName(row.entry.contact))))} onPick={jump} /> : null}
    </div>
  )
}

function renderSelectedMembers(
  selected: string[],
  entryOf: MemberPickerSearch['entryOf'],
  toggle: MemberPickerActions['toggle'],
  mobile: boolean,
  t: TFunction<'contacts'>,
) {
  return (
    selected.length > 0 ? (
      <div className={cn('flex shrink-0 gap-2 overflow-x-auto !pb-2', mobile ? '!px-3' : '!px-5')}>
        {selected.map((id) => { const contact = entryOf.get(id)?.contact; if (!contact) return null; return (
          <Button key={id} variant="secondary" size="sm" onClick={() => toggle(id)} aria-label={t('createGroup.removeMember', { name: displayName(contact) })} className="shrink-0 gap-2 !rounded-[var(--radius-capsule)] !pl-1">
            <Avatar name={contact.display_name} avatarUrl={contact.avatar} seed={contact.id} size="xs" isAgent={contact.type === 'agent'} />
            <span className="max-w-[160px] truncate">{displayName(contact)}</span><X size={12} />
          </Button>
        ) })}
      </div>
    ) : null
  )
}

/** 一行:主文字是这个成员在群里显示的名字;Agent 后面是 harness 图标与状态点,任务(或项目)降为淡色。 */
function PickerOption({ row, index, mobile, active, checked, locked, where, note, onToggle, onKeyDown }: {
  row: Row
  index: number
  mobile: boolean
  active: boolean
  checked: boolean
  locked: boolean
  where: string | null
  note?: ReactNode
  onToggle: () => void
  onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void
}) {
  const { t } = useTranslation('contacts')
  const { entry, hit } = row
  const { contact } = entry
  const isAgent = contact.type === 'agent'
  const { status, presence } = useAgentDisplayStatus(isAgent ? contact.id : null)
  const { tone, label } = useShownAgentContactStatus(contact.id, status, presence.presentation)
  const name = displayName(contact)
  const nameText = hit?.field === 'title' ? <Marked text={name} hits={hit.hits} /> : name
  const faint = pickerOptionHint(row, note, t)
  const time = entry.lastAt ? formatCalendarDay(new Date(entry.lastAt).toISOString()) : ''
  const marks = isAgent ? (
    <span className="inline-flex shrink-0 items-center gap-1" title={label} aria-label={label}>
      <AgentHarnessIcon agentId={contact.id} size={14} />
      <AgentContactStatusMark tone={tone} />
    </span>
  ) : null
  return (
    <ListRow
      role="option"
      id={`member-option-${contact.id}`}
      data-contact-option={contact.id}
      data-option-index={index}
      aria-selected={checked}
      aria-disabled={locked || undefined}
      tabIndex={active ? 0 : -1}
      selected={active && !mobile}
      mobile={mobile}
      className={cn(locked && 'opacity-60')}
      leading={<>
        <SelectionCheckbox checked={checked} />
        <Avatar name={contact.display_name} avatarUrl={contact.avatar} seed={contact.id} size={mobile ? 'md' : 'sm'} isAgent={isAgent} />
      </>}
      title={nameText}
      accessory={mobile ? marks : <>{marks}{faint ? <span className="min-w-0 flex-1 truncate !pl-1 text-[length:var(--font-caption)] text-[var(--muted-fg)]">{faint}</span> : null}</>}
      meta={mobile || !where ? time : `${where}${metadataSeparator()}${time}`}
      subtitle={mobile ? <>{where ? `${where} ` : ''}{faint}</> : undefined}
      onClick={onToggle}
      onKeyDown={onKeyDown}
    />
  )
}

function pickerOptionHint({ entry, hit }: Row, note: ReactNode, t: TFunction<'contacts'>): ReactNode {
  const { contact } = entry
  const isAgent = contact.type === 'agent'
  return note
    ?? (hit && hit.field !== 'title' && hit.field !== 'device' && hit.field !== 'type' ? <Marked text={hit.text} hits={hit.hits} /> : null) // 设备在行尾、类型就是图标,❌ 再说一遍
    ?? (isAgent ? entry.session ?? entry.project : contact.gugu_number == null ? null : `${t('common.guguNumber')} ${contact.gugu_number}`)
}
