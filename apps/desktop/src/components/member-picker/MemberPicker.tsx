import { isImeComposing } from '@/lib/ime'
import { metadataSeparator } from '@/i18n/format'
import { useDeferredValue, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { GrowingList, type GrowingListWindow } from '@gugu/session-ui/react/growing-list'
import { useTranslation } from 'react-i18next'
import type { ContactUser } from '@gugu/core/shared/types/contacts'
import { cn } from '@/lib/cn'
import { ChevronLeft, X } from '@/lib/icons'
import { useDisplayDevices } from '@/hooks/useCloudComputerName'
import { useLiveDeviceSessions,usePhoneSessionDirectory } from '@/session/renderer/lib/remote-sessions/session-directory'
import { useAgentDisplayStatus } from '../../hooks/useAgentDisplayStatus'
import { useAgentEngineTypes } from '../../hooks/useAgentModelName'
import { useMobileShell } from '../../hooks/useMobileShell'
import { AUTOMATION_TEST_IDS } from '../../lib/automationDom'
import { formatCalendarDay } from '@/i18n/format'
import { recentChatActivity, searchContacts, type ContactSearchHit } from '../../lib/contactSearch'
import { displayName, getPinyinInitial } from '../../lib/contactsListSort'
import { useAuth } from '../../store/auth'
import { useChatStore } from '../../store/chatContext'
import { useReadContacts } from '../../hooks/useReadContacts'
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
import { useBackLayer } from '../ui/sheetStack'
import { ListRow } from '../ui/ListRow'
import { SearchField } from '../ui/SearchField'
import { SectionLabel } from '../ui/SectionLabel'
import { pickerModel, pickerSourceLabel, projectsOf, withMembers, type PickerEntry, type PickerSource } from './memberPickerModel'
import { myBotList } from '../chat/useGroupBots'
import { useReplica, valueOf } from '../../lib/replica'
import { edition } from '@gugu/edition/renderer'
import { Chip } from '../ui/Chip'
import { MemberPickerSources } from './MemberPickerSources'
import { useRetiredAssistantId } from '../../lib/retiredAssistant'
import { AwaitingNetwork } from '@/components/connection/LinkDown'
import { ReadFailed } from '@/components/ui/ReadFailed'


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
  /** A phone bottom sheet supplies its shared title row; other pickers keep the page header. */
  heading?: ReactNode
  confirmLabel: (count: number) => string
  onClose: () => void
  initialSelectedIds?: readonly string[]
  /** 已经在群里的:勾着、不能取消,不进已选。 */
  lockedIds?: ReadonlySet<string>
  /** 不能拉人进来时「人」那一页说的话(没有邀请权限);给了就只能选 Agent。 */
  peopleDenied?: string
  /** 行上替换任务那一句的话(添加成员时的审批状态、邀请进话题时的「先进群」)。 */
  note?: (contact: ContactUser) => ReactNode | undefined
  /** 邀请进话题:话题所在群的成员,「本群」来源(pickerModel)。 */
  group?: readonly ContactUser[]
  busy?: boolean
  busyLabel?: string
  /** 提交后的说明 / 错误,画在确认按钮上方。 */
  footer?: ReactNode
  /** 选人之外的动作:桌面在确认按钮左边,手机在标题下。确认按钮手机在底栏,标题整行不让。 */
  actions?: ReactNode
  /** 一个可选的人都没有时(通讯录已读到、没在搜、没选人)画的主体;给了它,选人区和确认按钮就收起。 */
  empty?: ReactNode
  /** 标题前的「‹」:回到上一步,带走当前已选(建群:回去改群名,再进来已选还在)。 */
  onBack?: (selectedIds: string[]) => void
  /** 建群可以不选人；添加成员仍然至少选一人。 */
  allowEmptySelection?: boolean
  underlineMobileSources?: boolean
  phoneCreateGroup?: boolean
  /** gugu-dev#2745 This group's removed bots (adding members): listed under 外部接入; the viewer's other bots nowhere. */
  returningBots?: ReadonlyMap<string, string | null>
  /** The organization's Agents that could join this group; one in `denied` is listed and cannot be picked (`note` says why). */
  organization?: { agents: readonly ContactUser[]; denied: ReadonlySet<string> }
}

export function MemberPicker({ title, heading, confirmLabel, onConfirm, onPick, onClose, initialSelectedIds = [], lockedIds, peopleDenied, note, group, busy = false, busyLabel, footer, actions, empty, onBack, allowEmptySelection = false, underlineMobileSources = false, phoneCreateGroup = false, returningBots, organization }: MemberPickerProps) {
  usePhoneSessionDirectory()
  const { t } = useTranslation('contacts')
  const mobile = useMobileShell()
  useReadContacts()
  const { contacts: addressBook, contactsStatus, loadingContacts, refreshContacts } = useContactsStore()
  const currentUserId = useAuth().user?.id ?? null
  const members = edition.directory.useMembers()
  const contacts = useMemo(() => withMembers(addressBook, members.people), [addressBook, members.people])
  // Someone from my organization is marked wherever they are listed, one of my friends included.
  const inOrganization = useMemo(() => new Set(members.people.map((person) => person.id)), [members.people])
  const retiredAssistantId = useRetiredAssistantId()
  const { chats } = useChatStore('chats')
  const devices = useDisplayDevices(useDevicesStore().devices)
  const live = useLiveDeviceSessions()
  const [openedAt] = useState(() => Date.now())
  const myBots = valueOf(useReplica(myBotList, []))
  const bots = useMemo(() => ({ mine: new Set((myBots ?? []).map((bot) => bot.id)), returning: new Set(returningBots?.keys()) }), [myBots, returningBots])

  const model = useMemo(() => pickerModel({ contacts, group, currentUserId, retiredAssistantId, devices, live,
    recentChats: recentChatActivity(chats), now: openedAt, withPeople: !peopleDenied, bots, organizationAgents: organization?.agents }),
  [contacts, group, currentUserId, retiredAssistantId, devices, live, chats, openedAt, peopleDenied, bots, organization])
  const { sources } = model
  const labelOf = (source: PickerSource) => pickerSourceLabel(source, t)
  const deviceLabelOf = (id: string): string | null => {
    if (model.offered.has(id)) return null
    const key = model.sourcesOf(id).find((k) => k !== 'recent' && k !== 'people' && k !== 'external')
    const source = key ? sources.find((s) => s.key === key) : undefined
    return source ? labelOf(source) : null
  }

  const [selected, setSelected] = useState<string[]>(() => initialSelectedIds.filter((id) => !lockedIds?.has(id)))
  const [query, setQuery] = useState('')
  const [chosenSource, setChosenSource] = useState<string | null>(null)
  const [searchScope, setSearchScope] = useState('all')
  const [project, setProject] = useState<string | null>(null)
  const [active, setActive] = useState(0)
  const [listEl, setListEl] = useState<HTMLDivElement | null>(null)
  const lineWindowRef = useRef<GrowingListWindow | null>(null)
  const deferredQuery = useDeferredValue(query)
  // @@@picker-engine-search — while the box has text, every candidate agent is looked at: its presence (the engine a
  // search by type matches) is read through the one presence window when not fresh (@@@presence-fresh), and the hits
  // follow as values arrive. An empty box or a closed picker looks at none of them beyond the rows on screen.
  const searching = query.trim() !== ''
  const candidateAgents = useMemo(() => (searching ? model.agents.map((entry) => entry.contact.id) : []), [searching, model])
  const engines = useAgentEngineTypes(candidateAgents)

  const result = useMemo(() => searchContacts(deferredQuery, {
    people: model.people.map((entry) => entry.contact),
    agents: model.agents.map((entry) => entry.contact),
    groups: [],
    recentAt: model.lastAt,
    extraFields: (contact) => model.searchFields(contact, (id) => engines[id] ?? null),
  }), [deferredQuery, model, engines])

  const entryOf = useMemo(() => new Map([...model.people, ...model.agents].map((entry) => [entry.contact.id, entry])), [model])
  const selectionUnavailable = selected.some(id => !entryOf.has(id))
  const canSubmit = () => !busy && (selected.length === 0
    ? allowEmptySelection && !onPick
    : !loadingContacts && contactsStatus === 'ready' && !selectionUnavailable)
  const readRows = () => {
    const source = sources.find(source => source.key === chosenSource)
      ?? sources.find(source => source.entries.length && !(source.kind === 'people' && peopleDenied))
      ?? sources.find(source => source.kind === 'recent')!
    const searchRows: Row[] = result ? [...result.people, ...result.agents].map((hit) => ({ entry: entryOf.get(hit.item.id)!, hit })) : []
    const scopeCounts = new Map<string, number>()
    for (const row of searchRows) for (const key of model.sourcesOf(row.entry.contact.id)) scopeCounts.set(key, (scopeCounts.get(key) ?? 0) + 1)
    const projects = !result && source.kind === 'device' ? projectsOf(source.entries) : []
    const rows: Row[] = result
      ? searchRows.filter((row) => searchScope === 'all' || model.sourcesOf(row.entry.contact.id).includes(searchScope))
      : source.entries.filter((entry) => !project || entry.project === project).map((entry) => ({ entry }))
    const showPeopleDenied = !result && source.kind === 'people' && Boolean(peopleDenied)
    const visibleRows = showPeopleDenied ? [] : rows
    const letters = !result && source.kind === 'people' && visibleRows.length >= 12
    const activeIndex = Math.min(active, Math.max(0, visibleRows.length - 1))
    const showWhere = Boolean(result) || source.kind === 'recent'
    return { source, searchRows, scopeCounts, projects, showPeopleDenied, visibleRows, letters, activeIndex, showWhere }
  }
  const { source, searchRows, scopeCounts, projects, showPeopleDenied, visibleRows, letters, activeIndex, showWhere } = readRows()

  const isLocked = (id: string) => lockedIds?.has(id) ?? false
  const isDenied = (id: string) => organization?.denied.has(id) ?? false
  const toggle = (id: string) => {
    if (isLocked(id) || isDenied(id)) return
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : onPick ? [id] : [...prev, id]))
  }
  const confirm = async () => {
    if (!canSubmit()) return
    if (onPick) {
      return onPick(entryOf.get(selected[0])!.contact)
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
    const row = visibleRows.at(index)
    if (!row) return
    toggle(row.entry.contact.id)
    if (query.trim()) changeQuery('')
  }
  const move = (index: number, key: string, focus = false) => {
    const next = Math.max(0, Math.min(visibleRows.length - 1, index + (key === 'ArrowDown' ? 1 : -1)))
    setActive(next)
    bring(next, focus)
  }
  const onSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (isImeComposing(event)) return
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void confirm() }
    else if (event.key === 'Enter') { event.preventDefault(); activate(activeIndex) }
    else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      move(activeIndex, event.key)
    } else if (event.key === 'Backspace' && !query && selected.length > 0) { event.preventDefault(); setSelected((prev) => prev.slice(0, -1)) }
  }
  const onRowKeyDown = (index: number) => (event: KeyboardEvent<HTMLDivElement>) => {
    if (isImeComposing(event)) return
    if (event.key === ' ' || event.key === 'Enter') { event.preventDefault(); activate(index) }
    else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); move(index, event.key, true) }
  }
  const sourceControls = () => <MemberPickerSources mobile={mobile} underline={underlineMobileSources && !phoneCreateGroup} searching={Boolean(result)}
    value={result ? searchScope : source.key} onChange={pickSource} items={[
      ...(result ? [{ key: 'all', label: t('memberPicker.allResults'), count: searchRows.length, picked: 0 }] : []),
      ...sources.map(source => ({ key: source.key, label: labelOf(source),
        count: result ? scopeCounts.get(source.key) ?? 0 : source.entries.length,
        picked: selected.filter(id => model.sourcesOf(id).includes(source.key)).length })),
    ]} />
  const confirmButton = () => <Button variant="primary" size={mobile ? 'lg' : 'md'} disabled={!canSubmit()} onClick={() => void confirm()} className={mobile ? 'flex-1' : undefined} data-picker-confirm="">
    {busy && busyLabel ? busyLabel : confirmLabel(selected.length)}
  </Button>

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
  /** Scroll a candidate into the window (it may not be mounted), then focus it once it is drawn. */
  function bring(index: number, focus = false) {
    lineWindowRef.current?.scrollToIndex(lineOfRow[index]!, { align: 'auto' })
    if (focus) requestAnimationFrame(() => listEl?.querySelector<HTMLElement>(`[data-option-index="${index}"]`)?.focus())
  }
  const list = (
    <GrowingList
      scroller={listEl}
      count={lines.length}
      getKey={(line) => { const one = lines[line]!; return one.kind === 'head' ? `letter:${one.letter}` : visibleRows[one.index]!.entry.contact.id }}
      estimateSize={(line) => (lines[line]!.kind === 'head' ? 28 : 56)}
      isSticky={(line) => lines[line]!.kind === 'head'}
      windowRef={(lineWindow) => { lineWindowRef.current = lineWindow }}
      renderLine={(line) => {
        const one = lines[line]!
        if (one.kind === 'head') return <SectionLabel data-letter-section={one.letter} className="bg-[var(--card)]">{one.letter}</SectionLabel>
        const { index } = one
        const row = visibleRows[index]!
        const id = row.entry.contact.id
        return (
          <PickerOption row={row} index={index} mobile={mobile} checkAtEnd={mobile && phoneCreateGroup} active={index === activeIndex} checked={isLocked(id) || selected.includes(id)} locked={isLocked(id) || isDenied(id)}
            unreadable={isDenied(id)}
            where={showWhere ? deviceLabelOf(id) : null} note={note?.(row.entry.contact)} tag={inOrganization.has(id) ? members.section?.title ?? null : null} bot={bots.returning.has(id) ? { origin: returningBots?.get(id) ?? null } : null} onToggle={() => { setActive(index); activate(index) }} onKeyDown={onRowKeyDown(index)} />
        )
      }}
    />
  )
  const closeButton = <IconButton aria-label={t('common.close')} onClick={onClose}><X size={18} /></IconButton>
  useBackLayer(onBack && (() => onBack(selected)), mobile)
  const backButton = onBack ? <IconButton aria-label={t('common.back')} onClick={() => onBack(selected)} data-testid="member-picker-back" data-phone-header-round={mobile && phoneCreateGroup ? '' : undefined} data-phone-page-back={mobile && phoneCreateGroup ? '' : undefined}><ChevronLeft size={18} /></IconButton> : null
  const showEmpty = (() => empty != null && !loadingContacts && contactsStatus === 'ready' && !query && selected.length === 0
    && sources.every(s => s.entries.length === 0))()

  const renderRows = () => {
    if (contacts.length === 0 && (loadingContacts || contactsStatus === 'loading')) return <AwaitingNetwork><p className="!m-0 !p-8 text-center text-[length:var(--font-body)] text-[var(--muted-fg)]">{t('common.loading')}</p></AwaitingNetwork>
    if (contacts.length === 0 && contactsStatus === 'error') return <ReadFailed kind="page" className="justify-center p-8" message={t('panel.contactsUnread')} onRetry={() => refreshContacts()} />
    if (showPeopleDenied) return <p data-testid={AUTOMATION_TEST_IDS.groupMembersPickerHumanDenied} className="!m-0 !p-6 text-center text-[length:var(--font-body)] leading-relaxed text-[var(--muted-fg)]">{peopleDenied}</p>
    return visibleRows.length === 0 ? <p className="!m-0 !p-8 text-center text-[length:var(--font-body)] text-[var(--muted-fg)]">{t(contacts.length === 0 ? 'createGroup.emptyContacts' : 'createGroup.noResults')}</p> : list
  }
  const pickerBody = () => (
    showEmpty ? <div className="flex min-h-0 flex-1 items-center justify-center !p-6">{empty}</div> : <>
      {mobile && actions ? <div className="flex shrink-0 !px-3 !pb-2">{actions}</div> : null}
      <div className={mobile ? '!px-3 !pb-2' : '!px-5 !pb-2'}>
        <SearchField value={query} onChange={(event) => changeQuery(event.target.value)} onKeyDown={onSearchKeyDown} placeholder={t('createGroup.searchPlaceholder')}
          clearLabel={t('friendSearch.clearSearch')} onClear={() => changeQuery('')} autoFocus={!mobile}
          role="combobox" aria-expanded aria-controls="member-picker-list" aria-activedescendant={visibleRows[activeIndex] ? `member-option-${visibleRows[activeIndex].entry.contact.id}` : undefined} />
      </div>
      {selected.length > 0 ? (
        <div className={cn('flex shrink-0 gap-2 overflow-x-auto !pb-2', mobile ? '!px-3' : '!px-5')}>
          {selected.map((id) => { const contact = entryOf.get(id)?.contact; if (!contact) return null; return (
            <Button key={id} variant="secondary" size="sm" onClick={() => toggle(id)} aria-label={t('createGroup.removeMember', { name: displayName(contact) })} className="shrink-0 gap-2 !rounded-[var(--radius-capsule)] !pl-1">
              <Avatar name={contact.display_name} avatarUrl={contact.avatar} seed={contact.id} size="xs" isAgent={contact.type === 'agent'} />
              <span className="max-w-[160px] truncate">{displayName(contact)}</span><X size={12} />
            </Button>
          ) })}
        </div>
      ) : null}
      {mobile ? sourceControls() : null}
      <div className={cn('flex min-h-0 flex-1', !(mobile && underlineMobileSources) && 'border-t border-[var(--border-subtle)]')}>
        {!mobile ? sourceControls() : null}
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
            {renderRows()}
          </div>
          {letters ? <ContactsAzIndex mobile={mobile} present={new Set(visibleRows.map((row) => getPinyinInitial(displayName(row.entry.contact))))} onPick={(letter) => {
            const line = lines.findIndex(one => one.kind === 'head' && one.letter === letter)
            if (line >= 0) lineWindowRef.current?.scrollToIndex(line, { align: 'start' })
          }} /> : null}
        </div>
      </div>
      {members.notice}
      {!loadingContacts && contactsStatus === 'ready' && selectionUnavailable ? <p role="alert" className="!m-0 !px-5 !py-2 text-[length:var(--font-caption)] text-[var(--danger-fg)]">{t('memberPicker.selectionUnavailable')}</p> : null}
      </>
  )
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="member-picker" data-phone-group-members={mobile && phoneCreateGroup || undefined} data-picker-empty={showEmpty ? '' : undefined}>
      {heading ?? <MemberPickerHeader title={title} mobile={mobile} phoneCreateGroup={phoneCreateGroup} back={backButton} close={closeButton} />}
      {pickerBody()}
      {footer}
      {showEmpty ? null : mobile ? <div className="flex shrink-0 gap-2 border-t border-[var(--border-subtle)] !px-3 !py-2">{confirmButton()}</div>
        : <div className="flex shrink-0 items-center justify-end gap-2 border-t border-[var(--border-subtle)] !px-5 !py-3">{actions ? <div className="me-auto min-w-0">{actions}</div> : null}{confirmButton()}</div>}
    </div>
  )
}

function MemberPickerHeader({ title, mobile, phoneCreateGroup, back, close }: {
  title: string
  mobile: boolean
  phoneCreateGroup: boolean
  back: ReactNode
  close: ReactNode
}) {
  const standardPhone = mobile && !phoneCreateGroup
  return (
    <div className={cn('flex items-center gap-2', mobile ? '!px-3 !pb-2' : '!px-5 !pt-4 !pb-3', standardPhone && '!pt-3')}>
      {back ?? (mobile ? close : null)}
      <h3 className={cn('m-0 min-w-0 flex-1 truncate text-[length:var(--font-heading)] font-semibold text-[var(--fg)]', standardPhone && 'text-center')}>{title}</h3>
      {mobile && phoneCreateGroup && back ? null : mobile && !back ? <span aria-hidden className="w-[var(--control-h-touch)]" /> : close}
    </div>
  )
}

function pickerOptionTime(mobile: boolean, where: string | null, time: string) {
  return mobile || !where ? time : `${where}${metadataSeparator()}${time}`
}

/** The marks after the name, and the second line: on the phone the faint text goes below; on the desktop beside the
 *  name, except a bot's 「…来取过」, which goes below there too. */
function pickerOptionLines(mobile: boolean, bot: boolean, marks: ReactNode, faint: ReactNode, where: string | null) {
  if (mobile) return { accessory: marks, subtitle: <>{where ? `${where} ` : ''}{faint}</> }
  if (bot) return { accessory: marks, subtitle: faint }
  return { accessory: <>{marks}{faint ? <span className="min-w-0 flex-1 truncate !pl-1 text-[length:var(--font-caption)] text-[var(--muted-fg)]">{faint}</span> : null}</>, subtitle: undefined }
}

/** 一行:主文字是这个成员在群里显示的名字;Agent 后面是 harness 图标与状态点,任务(或项目)降为淡色。 */
function PickerOption({ row, index, mobile, checkAtEnd, active, checked, locked, unreadable, where, note, tag, bot, onToggle, onKeyDown }: {
  row: Row
  index: number
  mobile: boolean
  checkAtEnd: boolean
  active: boolean
  checked: boolean
  locked: boolean
  /** An Agent the viewer may not use: its engine and state are not theirs to read, so the row carries no mark for them. */
  unreadable: boolean
  where: string | null
  note?: ReactNode
  /** The organization's name for its section, when they are listed in its directory. */
  tag: string | null
  /** A group bot coming back (外部接入): 「name · where it runs」 and its 机器人 tag. */
  bot: { origin: string | null } | null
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
  const marked = hit?.field === 'title' ? <Marked text={name} hits={hit.hits} /> : name
  const nameText = bot?.origin ? <>{marked}{' · '}{bot.origin}</> : marked
  const hint = () => note
    ?? (hit && hit.field !== 'title' && hit.field !== 'device' && hit.field !== 'type' ? <Marked text={hit.text} hits={hit.hits} /> : null) // 设备在行尾、类型就是图标,❌ 再说一遍
    ?? (isAgent ? entry.session ?? entry.project : contact.gugu_number == null ? null : `${t('common.guguNumber')} ${contact.gugu_number}`)
  const faint = hint()
  const time = entry.lastAt ? formatCalendarDay(new Date(entry.lastAt).toISOString()) : ''
  const marks = bot ? <Chip appearance="filled" className="shrink-0" data-bot-tag="">{t('message.botTag', { ns: 'messaging' })}</Chip> : isAgent ? unreadable ? null : (
    <span className="inline-flex shrink-0 items-center gap-1" title={label} aria-label={label}>
      <AgentHarnessIcon agentId={contact.id} size={14} />
      <AgentContactStatusMark tone={tone} />
    </span>
  ) : tag ? <Chip appearance="filled" className="shrink-0" data-organization-tag="">{tag}</Chip> : null
  const lines = pickerOptionLines(mobile, !!bot, marks, faint, where)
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
        {!checkAtEnd && <SelectionCheckbox checked={checked} />}
        <Avatar name={contact.display_name} avatarUrl={contact.avatar} seed={contact.id} size={checkAtEnd ? 36 : mobile ? 'md' : 'sm'} isAgent={isAgent} />
      </>}
      title={nameText}
      accessory={lines.accessory}
      meta={checkAtEnd ? <SelectionCheckbox checked={checked} /> : pickerOptionTime(mobile, where, time)}
      subtitle={lines.subtitle}
      onClick={onToggle}
      onKeyDown={onKeyDown}
    />
  )
}
