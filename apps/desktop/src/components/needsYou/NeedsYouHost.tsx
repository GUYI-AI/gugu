import { edition } from '@gugu/edition/renderer'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { createPortal } from 'react-dom'
import { observer } from 'mobx-react-lite'
import { isNeedsYou } from '@gugu/core/shared/agentStatusPresentation'
import { useMobileShell } from '@/hooks/useMobileShell'
import { sessionPresentation, sessionReading } from '@/lib/agent-wait/watch-status'
import { followLink } from '@/lib/guguLinks'
import { openExternalLinkInBrowser } from '@renderer/lib/open-web-link'
import { Bell, ChevronLeft } from '@/lib/icons'
import { useAuth } from '@/store/auth'
import { useDevicesStore } from '@/store/devicesContext'
import { isPhoneDevice } from '@gugu/core/cloud/devices'
import { platform } from '@/platform'
import { addEntry, batchEntries, markAllEntriesRead, markEntryRead, readEntries, setNotificationAccount, subscribeEntries, unreadCount, type NotificationEntry } from '@/lib/notification-center'
import { installShellSlots, readShellSlots } from '@/lib/shellSlots'
import { setSidebarNotificationsOpen, useSidebarNotificationsOpen } from '@/lib/sidebarChatsBridge'
import { Button } from '../ui/Button'
import { Chip } from '../ui/Chip'
import { RefreshFailed } from '../ui/RefreshFailed'
import { IconButton } from '../ui/IconButton'
import { PaneEmptyState } from '../ui/PaneEmptyState'
import { Illustration } from '../ui/Illustration'
import { Hint } from '../ui/Tooltip'
import { Popover } from '../ui/Popover'
import { menuSurfaceClassName } from '../ui/Menu'
import { NOTIFICATION_LIST_SLOT_PREFIX, NOTIFICATION_TOGGLE_SLOT_PREFIX } from './NotificationSlot'
import { NotificationGroupRow, NotificationRow } from './NotificationRow'
import { bellItems, readOnOpen, type BellItem } from './bellGroups'
import { Approval, RequestCell, UpdateCell } from './BellActions'
import { isRequest, listedSession, programOf, waitingOn, waitsForApproval, type BellDone } from './bellAnswers'
import { GrowingList } from '@gugu/session-ui/react/growing-list'
import { isRetiredAssistantAgent } from '@gugu/core/shared/retiredAssistant'
import { retiredAssistantChatId } from '@/lib/retiredAssistantRoutes'
import { readShellIdentityBridge } from '@/lib/shellIdentity'
import { markNeedsYouSessionSeen, useNeedsYouSessions, type NeedsYouHostList, type NeedsYouSession } from './useNeedsYouSessions'
import { journalFailures, refreshAgentEvents } from './agentEventFeed'
import { machineRpc } from '@/components/session-watch/sessionpage-rpc'
import type { SessionpageSessionSummary } from '@gugu/session-core/session-record/contract'
import { passwordNotifications, passwordRequestDetail, usePasswordVault, openPasswordDevicePrompt } from '@/lib/passwordBetaNotifications'
import type { PasswordRequestView, PasswordSyncRequest } from '@gugu/core/shared/passwordBetaProtocol'
import { promptedRequests } from '../password/passwordModel'
import { persistentNotices } from '@/lib/notices'
import { UI_EVENTS } from '@/lib/uiEvents'

const entryRowEstimate = () => 50
const mobileEntryRowEstimate = () => 64
installShellSlots()
const EMPTY_SLOTS: ReadonlyMap<string, HTMLElement> = new Map()
const unread = (session: NeedsYouSession) => isNeedsYou(sessionPresentation(session.session, true), session.session.unseen === true)
/** The newest first, read and unread mixed: reading an entry (or all of them) never moves it. */
const bellOrder = (a: NotificationEntry, b: NotificationEntry) => b.at - a.at

/**
 * Whether the host says this very occurrence is over (the only way it changes an entry: unread to read). An error: its
 * session was seen there and is still that failure (the same time). A wait: its session has done something since. Either:
 * its session was archived or deleted, so a list newer than the entry (`relisted`) does not have it.
 */
function overOnHost(entry: NotificationEntry, session: SessionpageSessionSummary | undefined, relisted: boolean): boolean {
  if (!session) return relisted
  const status = sessionReading(session)?.status
  const at = Date.parse(session.lastInteractedAt ?? '') || 0
  return entry.tone === 'error' ? session.unseen === false && status === 'error' && at === entry.at : at > entry.at
}

/**
 * The agents' side of the notification centre (lib/notification-center.ts): each failure and wait its host recorded, read
 * from that host's journal whenever its session list changes (agentEventFeed.ts); a phone's host answers from its own log.
 */
function useAgentEntries(hosts: readonly NeedsYouHostList[]): string | null {
  const seen = useRef(new Map<string, readonly SessionpageSessionSummary[]>())
  useEffect(() => {
    const relisted = new Set<string>()
    for (const host of hosts) {
      if (!host.journal || seen.current.get(host.deviceId) === host.sessions) continue
      seen.current.set(host.deviceId, host.sessions)
      relisted.add(host.deviceId)
      refreshAgentEvents(host.deviceId, host.machine, after => machineRpc(host.deviceId, host.local, host.phoneHost).sessions.attentionEvents(after))
    }
    const byKey = new Map(hosts.flatMap(host => host.sessions.map(session => [`${host.deviceId}/${session.conversationId}`, session] as const)))
    const listed = new Set(hosts.map(host => host.deviceId))
    batchEntries(() => {
      for (const entry of readEntries()) {
        if (entry.kind !== 'agent' || entry.read || !entry.agent || !listed.has(entry.agent.deviceId)) continue
        if (overOnHost(entry, byKey.get(`${entry.agent.deviceId}/${entry.agent.sessionId}`), relisted.has(entry.agent.deviceId))) markEntryRead(entry.key)
      }
    })
  })
  return useSyncExternalStore(journalFailures.subscribe, journalFailures.read, journalFailures.read)
}

/** New devices asking for the passwords: one entry each time the vault asks. An Agent's request is its session's wait. */
function usePasswordDeviceEntries(devices: readonly PasswordSyncRequest[], known: boolean) {
  const { t } = useTranslation('settings')
  useEffect(() => batchEntries(() => {
    if (!known) return
    const now = Date.now()
    for (const device of devices) {
      addEntry({ key: passwordDeviceKey(device), kind: 'password', at: now, title: device.label || t('passwords.newDevice'),
        detail: t('passwords.bellDevice') })
    }
  }), [devices, known, t])
}
/** A device asking for the passwords: one pairing attempt per code (its prompt carries no request id). */
const passwordDeviceKey = (device: PasswordSyncRequest) => `password-device:${device.deviceId}${device.code ? `/${device.code}` : ''}`

/**
 * One line with what it can be answered with (@@@bell-actions). `onToggle` opens it in place, `onOpen` goes to what it
 * is about.
 */
function EntryLine({ item, hosts, passwords, mobile, open, done, onDone, onToggle, onOpen }: {
  item: Extract<BellItem, { kind: 'entry' }>
  hosts: readonly NeedsYouHostList[]
  passwords: readonly PasswordRequestView[]
  mobile: boolean
  open: boolean
  done: BellDone | undefined
  onDone: (key: string, done: BellDone) => void
  onToggle: () => void
  onOpen: () => void
}) {
  const { entry, folded, member } = item
  const [limit, setLimit] = useState<string | null>(null)
  const { t } = useTranslation('settings')
  const row = listedSession(entry, hosts)
  const remember = useCallback((next: BellDone) => onDone(entry.key, next), [entry.key, onDone])
  const line = { entry, folded, member: !!member, mobile, waiting: waitingOn(entry, row) }
  // A session waiting on a password request says which, while it waits. The request's device is the vault's, not the session's.
  const request = line.waiting ? passwords.find(item => item.sessionId === entry.agent?.sessionId) : undefined
  const asking = request ? { ...line, entry: { ...entry, detail: passwordRequestDetail(request, t) } } : line
  // Once asked while this list is open, the line keeps its opened part whatever the session does next.
  if (row && (done !== undefined || waitsForApproval(entry, row))) {
    return <Approval row={row} mobile={mobile} open={open} done={done} onDone={remember} onOpenSession={onOpen}>
      {({ openable, answered, trailing, fold }) => <>
        {/* An openable line is about the runtime's own permission, and says that. */}
        <NotificationRow {...(openable ? line : asking)} answered={answered} trailing={trailing} expanded={openable ? open : undefined} onOpen={openable ? onToggle : onOpen} />
        {fold}
      </>}
    </Approval>
  }
  const program = programOf(entry)
  const cell = isRequest(entry) ? <RequestCell entry={entry} onLimit={setLimit} />
    : program ? <UpdateCell program={program} started={done === 'updating'} onStart={() => remember('updating')} />
      : undefined
  return <>
    <NotificationRow {...asking} trailing={cell} onOpen={onOpen} />
    {limit && !entry.outcome && <div role="alert" className="gg-bell-fold text-[length:var(--font-caption)] text-[var(--danger-fg)]" data-mobile={mobile || undefined}>{limit}</div>}
  </>
}

/** A card that acts: its row is that action. A card whose body is the thing to do (a question, a form, with its own
 *  Cancel), or whose action must be read first (`onCard`: a restart): its row puts the card back in front of the person. A card that is gone still opens its web page. */
function openCardRow(entry: NotificationEntry): void {
  const noticeKey = entry.key.slice('card:'.length, entry.key.lastIndexOf('@'))
  const notice = persistentNotices.read().find(card => card.key === noticeKey)
  markEntryRead(entry.key)
  if (notice?.action && !notice.action.onCard) notice.action.onClick()
  else if (!notice && entry.link) openExternalLinkInBrowser(entry.link)
  else persistentNotices.reopen(noticeKey)
}

/** One account-owned notification list, shared by the desktop workspace and phone Messages header. */
export const NeedsYouHost = observer(function NeedsYouHost({ onOpenContactRequests }: { onOpenContactRequests?: () => void }) {
  const { t } = useTranslation()
  const mobile = useMobileShell()
  const { user } = useAuth()
  useEffect(() => { setNotificationAccount(user?.id ?? null) }, [user?.id])
  const { rows: sessions, error: listError, hosts } = useNeedsYouSessions()
  const { devices: machines } = useDevicesStore()
  const vault = usePasswordVault()
  const passwords = passwordNotifications(vault.snapshot)
  const devices = promptedRequests(vault.snapshot?.sync)
  const eventsError = useAgentEntries(hosts)
  const error = [listError, eventsError].filter(Boolean).join('\n') || null
  usePasswordDeviceEntries(devices, vault.snapshot != null)
  const all = useSyncExternalStore(subscribeEntries, readEntries, readEntries)
  const shown = useMemo(() => [...all].sort(bellOrder), [all])
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())
  const items = useMemo(() => bellItems(shown, expanded), [shown, expanded])
  const notificationCount = unreadCount(all)
  const open = useSidebarNotificationsOpen()
  const slots = readShellSlots()
  const entries = useSyncExternalStore(listener => slots?.subscribeSlots(listener) ?? (() => undefined), () => slots?.getSlots() ?? EMPTY_SLOTS)
  // @@@growing-list: the rows mount around the visible part of the list's scroller (one list on screen at a time).
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null)
  const [marking, setMarking] = useState(0)
  const [readError, setReadError] = useState<string | null>(null)
  const [done, setDone] = useState<ReadonlyMap<string, BellDone>>(() => new Map())
  const remember = useCallback((key: string, next: BellDone) => setDone(previous => previous.get(key) === next ? previous : new Map(previous).set(key, next)), [])
  // What was answered here is said while the list stays open; next time the line is as the centre holds it.
  useEffect(() => { setReadError(null); setDone(new Map()) }, [open])
  const readOnHosts = useCallback(async (items: Parameters<typeof markNeedsYouSessionSeen>[0][]) => {
    setMarking(count => count + 1)
    const results = await Promise.allSettled(items.map(markNeedsYouSessionSeen))
    const errors = results.flatMap(result => result.status === 'rejected' ? [String(result.reason instanceof Error ? result.reason.message : result.reason)] : [])
    if (errors.length) setReadError(previous => [previous, ...errors].filter(Boolean).join('\n'))
    setMarking(count => count - 1)
  }, [])
  const unreadFailure = (session: NeedsYouSession) => unread(session) && sessionPresentation(session.session, true)?.tone === 'error'
  // A machine whose list is not read right now (a phone's is read only while something asks for it) has no rows here:
  // the failures being read name their sessions. One that is offline cannot be told.
  const unlistedFailures = (entries: readonly NotificationEntry[]) => [...new Map(entries.flatMap(({ kind, tone, read, agent }) => {
    if (kind !== 'agent' || tone !== 'error' || read || !agent || hosts.some(host => host.deviceId === agent.deviceId)) return []
    const device = machines.find(row => row.device_id === agent.deviceId && row.is_online)
    return device ? [[`${device.device_id}/${agent.sessionId}`, { deviceId: device.device_id, local: platform.capabilities.sessionHost && !!device.is_current_device,
      phoneHost: isPhoneDevice(device), session: { conversationId: agent.sessionId } }] as const] : []
  })).values()]
  // Opening the list reads nothing. Mark all read reads every entry, and the failures on their hosts (their read bit).
  const markAll = () => {
    const unlisted = unlistedFailures(readEntries())
    markAllEntriesRead()
    void readOnHosts([...sessions.filter(unreadFailure), ...unlisted])
  }
  // A line opens what it is about and reads it there.
  const openEntry = (entry: NotificationEntry) => {
    if (!mobile || entry.kind === 'group-join-request') setSidebarNotificationsOpen(false)
    markEntryRead(entry.key)
    if (entry.section) return void window.dispatchEvent(new CustomEvent(UI_EVENTS.openOrganization, { detail: { section: entry.section } }))
    if (entry.kind === 'group-join-request') return onOpenContactRequests?.()
    // A message that was not delivered: its chat, where it is sent again.
    if (entry.chatId) return followLink({ kind: 'chat', chatId: entry.chatId })
    if (entry.kind === 'agent' && entry.agent) {
      const { deviceId, sessionId, userId } = entry.agent
      const session = sessions.find(row => row.deviceId === deviceId && row.session.conversationId === sessionId)
      if (session && sessionPresentation(session.session, true)?.tone === 'error') void readOnHosts([session])
      if (!session) void readOnHosts(unlistedFailures([entry]))
      // The retired assistant's own session is not a task: its row opens its chat as any chat (lib/retiredAssistantRoutes.ts).
      const chatId = retiredAssistantChatId()
      // Its chat does not set the task view's read bit, so this click does.
      if (chatId && isRetiredAssistantAgent(userId, readShellIdentityBridge()?.getSnapshot()?.retiredAssistant?.id)) {
        if (session && sessionPresentation(session.session, true)?.tone !== 'error') void readOnHosts([session])
        return followLink({ kind: 'chat', chatId })
      }
      return followLink({ kind: 'session', sessionId, deviceId })
    }
    if (entry.kind === 'password') {
      const device = devices.find(item => passwordDeviceKey(item) === entry.key)
      if (device) return openPasswordDevicePrompt(device.deviceId)
      return
    }
    if (entry.kind === 'card') openCardRow(entry)
  }
  // What one line holds is read as one (@@@bell-lines, and a group's, @@@bell-error-groups): opening it reads all of it,
  // here and on the hosts, as Mark all read does.
  const readGroup = (entries: readonly NotificationEntry[]) => {
    const unlisted = unlistedFailures(entries)
    batchEntries(() => { for (const entry of entries) markEntryRead(entry.key) })
    const ids = new Set(entries.map(entry => `${entry.agent?.deviceId}/${entry.agent?.sessionId}`))
    void readOnHosts([...sessions.filter(session => ids.has(`${session.deviceId}/${session.session.conversationId}`) && unreadFailure(session)), ...unlisted])
  }
  // A line or a group opens in place; opening it reads it.
  const toggleOpen = (key: string, entries: readonly NotificationEntry[]) => {
    const opening = !expanded.has(key)
    setExpanded(previous => { const next = new Set(previous); if (opening) next.add(key); else next.delete(key); return next })
    if (opening) readGroup(entries)
  }
  const title = t('settings.general.notifications', { ns: 'main' })
  const showEmpty = !error && !readError && shown.length === 0
  // The list's head: the phone's says the way back to its chats (the list takes their place); the desktop's popover names
  // itself, and Esc, a click outside or the bell again close it.
  const list = (head: ReactNode) => <>
    <div className="flex shrink-0 items-center justify-between gap-2 px-4 py-2" data-phone-notification-controls={mobile ? '' : undefined}>
      {head}
      {/* Keep the action's space when the last unread entry clears so the list stays put. */}
      <Button size="sm" variant="ghost" data-phone-notification-pill={mobile ? '' : undefined} data-testid="notification-mark-all-read"
        className={notificationCount === 0 ? 'invisible' : undefined} disabled={notificationCount === 0 || marking > 0} onClick={markAll}>
        {t('chatList.markAllRead', { ns: 'messaging' })}
      </Button>
    </div>
    {showEmpty ? <div className="grid min-h-0 flex-1 place-items-center px-4 pb-4" data-testid="notification-list">
      <PaneEmptyState art={<Illustration name="no-notifications" className={mobile ? undefined : 'w-[116px]'} />} caption={t('settings.general.notificationsEmpty.title', { ns: 'main' })} hint={t('settings.general.notificationsEmpty.hint', { ns: 'main' })} />
    </div> : <div ref={setScroller} data-testid="notification-list" data-notification-scroll="" data-phone-nav-clearance="" data-growing-list="" role="listbox" aria-label={title} className="min-h-0 flex-1 overflow-auto px-2 pb-4">
      {/* The rows carry their own 8 px; what the list says about itself starts in the same column as the title and rows. */}
      <div className="px-2">
        {error && <p role="alert">{error}</p>}
        {readError && <p role="alert">{readError}</p>}
        <RefreshFailed error={vault.failure} onRetry={vault.retry} />
      </div>
      <GrowingList scroller={scroller} count={items.length} getKey={index => { const item = items[index]!; return item.kind === 'group' ? item.key : item.entry.key }} estimateSize={mobile ? mobileEntryRowEstimate : entryRowEstimate} renderLine={index => {
        const item = items[index]!
        if (item.kind === 'group') return <NotificationGroupRow groupKey={item.key} entries={item.entries} agents={item.agents} open={expanded.has(item.key)} mobile={mobile} onToggle={() => toggleOpen(item.key, item.entries)} />
        const { entry, folded } = item
        return <EntryLine item={item} hosts={hosts} passwords={passwords} mobile={mobile} open={expanded.has(entry.key)} done={done.get(entry.key)} onDone={remember}
          onToggle={() => toggleOpen(entry.key, readOnOpen(item))} onOpen={() => { if (folded.length) readGroup(readOnOpen(item)); openEntry(entry) }} />
      }} />
    </div>}
  </>
  const byFilters = edition.account.useManaged() && !mobile && edition.shell.chrome?.notification === 'filters'
    && [...entries.values()].some(element => element.dataset.notificationSlot === 'filters')
  return <>{[...entries].map(([key, element]) => {
    // md: on the desktop sidebar's foot (#2548) the bell sits in one row with the 32px 已安排 and 会话历史 buttons, and in
    // the phone's chat list header beside its 32px 「+」; the phone grows md to the touch size (IconButton).
    // One bell at a time: a place may hold an inactive slot, as the phone list's slots do.
    const active = slots?.getSlotLabel?.(key) === 'active'
    if (key.startsWith(NOTIFICATION_TOGGLE_SLOT_PREFIX)) {
      if (!active || (element.dataset.notificationSlot === 'filters') !== byFilters) return null
      const bell = <IconButton size="md" tone={element.dataset.tone === 'strong' ? 'strong' : undefined} aria-label={title} aria-pressed={mobile ? open : undefined} on={open} data-phone-header-round={mobile ? '' : undefined} data-testid="notification-toggle"
        onClick={mobile ? () => setSidebarNotificationsOpen(!open) : undefined}><Bell /></IconButton>
      // The desktop's list pops beside the bell, the app's popover like any other; the phone's takes the chat list's place.
      return createPortal(<span className="relative inline-flex">
        {mobile ? <Hint label={title} side="bottom">{bell}</Hint> : <Popover.Root open={open} onOpenChange={setSidebarNotificationsOpen}>
          <Hint label={title} side="bottom"><Popover.Trigger render={bell} /></Hint>
          <Popover.Portal><Popover.Positioner side="right" align={byFilters ? 'start' : 'end'} sideOffset={8} collisionPadding={8}>
            <Popover.Popup aria-label={title} data-testid="notification-popover" data-notification-popover="" className={`${menuSurfaceClassName} flex max-h-[min(560px,80vh)] w-[360px] flex-col`}>
              {list(<Popover.Title className="m-0 text-[length:var(--font-body)] font-medium">{title}</Popover.Title>)}
            </Popover.Popup>
          </Popover.Positioner></Popover.Portal>
        </Popover.Root>}
        {notificationCount > 0 && <Chip tone="danger" shape="count" className="pointer-events-none absolute -right-1 -top-1" data-testid="notification-count">{notificationCount > 99 ? '99+' : notificationCount}</Chip>}
      </span>, element, key)
    }
    if (!key.startsWith(NOTIFICATION_LIST_SLOT_PREFIX) || !open || !active) return null
    return createPortal(list(
      <Button size="sm" variant="ghost" data-phone-notification-pill="" data-testid="notification-back"
        aria-label={t('chatArea.backToList', { ns: 'messaging' })} title={t('chatArea.backToList', { ns: 'messaging' })} onClick={() => setSidebarNotificationsOpen(false)}>
        <ChevronLeft size={16} />{t('shell.messagesMobile', { ns: 'main' })}
      </Button>), element, key)
  })}</>
})
