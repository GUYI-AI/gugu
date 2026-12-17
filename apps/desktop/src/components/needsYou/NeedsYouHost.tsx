import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { createPortal } from 'react-dom'
import { observer } from 'mobx-react-lite'
import { isNeedsYou } from '@gugu/core/shared/agentStatusPresentation'
import { useMobileShell } from '@/hooks/useMobileShell'
import { sessionPresentation } from '@/lib/agent-wait/watch-status'
import { followLink } from '@/lib/guguLinks'
import { Bell, ChevronLeft } from '@/lib/icons'
import { useAuth } from '@/store/auth'
import { agentStatusText } from '@/lib/agentStatusText'
import { responderName } from '@/components/session-watch/responder'
import { batchEntries, entryOf, historyKeeps, markAllEntriesRead, markEntryRead, readEntries, setNotificationAccount, settleEntry, settleUnlisted, subscribeEntries, unreadCount, upsertEntry, type NotificationEntry } from '@/lib/notification-center'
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
import { NotificationRow } from './NotificationRow'
import { GrowingList } from '@gugu/session-ui/react/growing-list'
import { isRetiredAssistantAgent } from '@gugu/core/shared/retiredAssistant'
import { retiredAssistantChatId } from '@/lib/retiredAssistantRoutes'
import { readShellIdentityBridge } from '@/lib/shellIdentity'
import { markNeedsYouSessionSeen, useNeedsYouSessions, type NeedsYouSession } from './useNeedsYouSessions'
import { passwordNotifications, usePasswordVault, openPasswordRequest, openPasswordDevicePrompt } from '@/lib/passwordBetaNotifications'
import type { PasswordRequestView } from '@gugu/core/shared/passwordBetaProtocol'
import { promptedRequests } from '../password/passwordModel'
import { persistentNotices } from '@/lib/notices'
import type { RequestsTab } from '@/lib/requestHistory'

const entryRowEstimate = () => 56
const mobileEntryRowEstimate = () => 72
const sessionEntryKey = (deviceId: string, sessionId: string) => `agent:${deviceId}/${sessionId}`

installShellSlots()
const EMPTY_SLOTS: ReadonlyMap<string, HTMLElement> = new Map()
const unread = (session: NeedsYouSession) => isNeedsYou(sessionPresentation(session.session, true), session.session.unseen === true)
/** Unread first, then the newest. */
const bellOrder = (a: NotificationEntry, b: NotificationEntry) => Number(a.read) - Number(b.read) || (b.handled?.at ?? b.at) - (a.handled?.at ?? a.at)

type SessionAgent = NonNullable<NotificationEntry['agent']>
type MainT = TFunction<'main'>
const sessionAt = (row: NeedsYouSession) => Date.parse(row.session.lastInteractedAt ?? '') || 0

/** Answered: written once as what it was, then settled with the answer's own words (replacing a bare "handled" written when the
 * session left the list before its answer was known); an answer older than the history keeps is not written at all. */
function writeHandled(row: NeedsYouSession, key: string, agent: SessionAgent, t: MainT) {
  const handled = row.handled!
  const by = responderName(handled.resolvedBy, t)
  const kind = handled.option?.kind ?? ''
  const outcome = kind.startsWith('allow') ? 'Allowed' : kind.startsWith('reject') ? 'Declined' : handled.kind === 'question' ? 'Answered' : ''
  const words = by ? t(`agentWatch.settlement.handled${outcome}By`, { by }) : t(`agentWatch.settlement.handled${outcome}`)
  if (entryOf(key)?.handled?.outcome === words || !historyKeeps(handled.resolvedAt ?? Date.now())) return
  if (!entryOf(key)) upsertEntry({ key, kind: 'agent', title: row.session.title, agent, tone: 'needs_user', at: sessionAt(row) })
  settleEntry(key, words, handled.resolvedAt ?? Date.now())
}

/** Waiting or in error: unread while it needs you — a wait until it is over, an error until it is seen on the host. The host
 * says so (`isNeedsYou`, the rule the old count read), not the bell. */
function writeLive(row: NeedsYouSession, key: string, agent: SessionAgent) {
  const presentation = sessionPresentation(row.session, true)
  if (!presentation) return
  upsertEntry({ key, kind: 'agent', title: row.session.title, agent, tone: presentation.tone === 'error' ? 'error' : 'needs_user',
    detail: agentStatusText(presentation.label), read: !isNeedsYou(presentation, row.session.unseen === true), at: sessionAt(row) })
}

/**
 * The agents' side of the notification centre (lib/notification-center.ts): a session waiting on you or in error is an
 * entry, read as the host's read bit says; when it is over — answered, or a new turn — it is settled with its outcome and
 * stays as history. Only a device whose list was read live this time can say a session is over.
 */
function useSessionEntries(rows: readonly NeedsYouSession[], fresh: ReadonlySet<string>) {
  const { t } = useTranslation('main')
  useEffect(() => batchEntries(() => {
    const listed = new Set<string>()
    for (const row of rows) {
      const key = sessionEntryKey(row.deviceId, row.session.conversationId)
      listed.add(key)
      const agent = { userId: row.session.agent?.userId, deviceId: row.deviceId, sessionId: row.session.conversationId }
      if (row.handled) writeHandled(row, key, agent, t)
      else writeLive(row, key, agent)
    }
    // Only a device whose list was read live this time can say a session is over.
    settleUnlisted('agent', listed, entry => entry.agent && fresh.has(entry.agent.deviceId)
      ? t(entry.tone === 'error' ? 'agentWatch.settlement.recovered' : 'agentWatch.settlement.handled') : null)
  }), [rows, fresh, t])
}

/** Password requests and new devices: an entry while the vault asks, settled once it no longer does. */
function usePasswordEntries(passwords: readonly PasswordRequestView[], devices: readonly { deviceId: string; label?: string | null }[], known: boolean) {
  const { t } = useTranslation('settings')
  useEffect(() => batchEntries(() => {
    if (!known) return
    const listed = new Set<string>()
    for (const request of passwords) {
      const key = `password:${request.requestId}`
      listed.add(key)
      upsertEntry({ key, kind: 'password', title: t(request.kind === 'save' ? 'passwords.notifySave' : 'passwords.notifyUse'), detail: request.origin })
    }
    for (const device of devices) {
      const key = `password-device:${device.deviceId}`
      listed.add(key)
      upsertEntry({ key, kind: 'password', title: t('passwords.notifyDevice', { name: device.label || t('passwords.newDevice') }) })
    }
    settleUnlisted('password', listed, () => t('agentWatch.settlement.handled', { ns: 'main' }))
  }), [passwords, devices, known, t])
}

/** One account-owned notification list, shared by the desktop workspace and phone Messages header. */
export const NeedsYouHost = observer(function NeedsYouHost({ onOpenContactRequests }: { onOpenContactRequests?: (tab: RequestsTab) => void }) {
  const { t } = useTranslation()
  const mobile = useMobileShell()
  const { user } = useAuth()
  useEffect(() => { setNotificationAccount(user?.id ?? null) }, [user?.id])
  const { rows: sessions, error, fresh } = useNeedsYouSessions()
  const vault = usePasswordVault()
  const passwords = passwordNotifications(vault.snapshot)
  const devices = promptedRequests(vault.snapshot?.sync)
  useSessionEntries(sessions, fresh)
  usePasswordEntries(passwords, devices, vault.snapshot != null)
  const all = useSyncExternalStore(subscribeEntries, readEntries, readEntries)
  const shown = useMemo(() => [...all].sort(bellOrder), [all])
  const notificationCount = unreadCount(all)
  const open = useSidebarNotificationsOpen()
  const slots = readShellSlots()
  const entries = useSyncExternalStore(listener => slots?.subscribeSlots(listener) ?? (() => undefined), () => slots?.getSlots() ?? EMPTY_SLOTS)
  // @@@growing-list: the rows mount around the visible part of the list's scroller (one list on screen at a time).
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null)
  const [marking, setMarking] = useState(0)
  const [readError, setReadError] = useState<string | null>(null)
  useEffect(() => { setReadError(null) }, [open])
  const readOnHosts = useCallback(async (items: NeedsYouSession[]) => {
    setMarking(count => count + 1)
    const results = await Promise.allSettled(items.map(markNeedsYouSessionSeen))
    const errors = results.flatMap(result => result.status === 'rejected' ? [String(result.reason instanceof Error ? result.reason.message : result.reason)] : [])
    if (errors.length) setReadError(previous => [previous, ...errors].filter(Boolean).join('\n'))
    setMarking(count => count - 1)
  }, [])
  // Opening the list reads nothing. Mark all read reads every entry, and the failures on their hosts (their read bit).
  const markAll = () => {
    markAllEntriesRead()
    void readOnHosts(sessions.filter(session => unread(session) && sessionPresentation(session.session, true)?.tone === 'error'))
  }
  // A line opens what it is about and reads it there.
  const openEntry = (entry: NotificationEntry) => {
    if (!mobile || entry.kind === 'group-join-request') setSidebarNotificationsOpen(false)
    markEntryRead(entry.key)
    if (entry.kind === 'group-join-request') return onOpenContactRequests?.(entry.requestsTab ?? 'g')
    if (entry.kind === 'agent' && entry.agent) {
      const { deviceId, sessionId, userId } = entry.agent
      const session = sessions.find(row => row.deviceId === deviceId && row.session.conversationId === sessionId)
      if (session && sessionPresentation(session.session, true)?.tone === 'error') void readOnHosts([session])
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
      const request = passwords.find(item => `password:${item.requestId}` === entry.key)
      if (request) return openPasswordRequest(request)
      const device = devices.find(item => `password-device:${item.deviceId}` === entry.key)
      if (device) return openPasswordDevicePrompt(device.deviceId)
      return
    }
    if (entry.kind === 'card') {
      const noticeKey = entry.key.slice('card:'.length)
      const notice = persistentNotices.read().find(card => card.key === noticeKey)
      markEntryRead(entry.key)
      // A card that acts: its row is that action. A card whose body is the thing to do (a question, a form, with its own
      // Cancel): its row puts the card back in front of the person.
      if (notice?.action) notice.action.onClick()
      else persistentNotices.reopen(noticeKey)
    }
  }
  const title = t('settings.general.notifications', { ns: 'main' })
  const showEmpty = !error && !readError && shown.length === 0
  // The list's head: the phone's says the way back to its chats (the list takes their place); the desktop's popover names
  // itself, and Esc, a click outside or the bell again close it.
  const list = (head: ReactNode) => <>
    <div className="flex shrink-0 items-center justify-between gap-2 px-4 py-2" data-phone-notification-controls={mobile ? '' : undefined}>
      {head}
      {notificationCount > 0 && <Button size="sm" variant="ghost" data-phone-notification-pill={mobile ? '' : undefined} data-testid="notification-mark-all-read" disabled={marking > 0} onClick={markAll}>{t('chatList.markAllRead', { ns: 'messaging' })}</Button>}
    </div>
    {showEmpty ? <div className="grid min-h-0 flex-1 place-items-center px-4 pb-4" data-testid="notification-list">
      <PaneEmptyState art={<Illustration name="no-notifications" className={mobile ? 'w-[104px]' : 'w-[88px]'} />} caption={t('settings.general.notificationsEmpty.title', { ns: 'main' })} hint={t('settings.general.notificationsEmpty.hint', { ns: 'main' })} />
    </div> : <div ref={setScroller} data-testid="notification-list" data-notification-scroll="" data-phone-nav-clearance="" data-growing-list="" role="listbox" aria-label={title} className="min-h-0 flex-1 overflow-auto px-2 pb-4">
      {error && <p role="alert">{error}</p>}
      {readError && <p role="alert">{readError}</p>}
      <RefreshFailed error={vault.failure} onRetry={vault.retry} />
      <GrowingList scroller={scroller} count={shown.length} getKey={index => shown[index]!.key} estimateSize={mobile ? mobileEntryRowEstimate : entryRowEstimate} renderLine={index => {
        const entry = shown[index]!
        return <NotificationRow entry={entry} mobile={mobile} onOpen={() => openEntry(entry)} />
      }} />
    </div>}
  </>
  return <>{[...entries].map(([key, element]) => {
    // md: on the desktop sidebar's foot (#2548) the bell sits in one row with the 32px 已安排 and 会话历史 buttons, and in
    // the phone's chat list header beside its 32px 「+」; the phone grows md to the touch size (IconButton).
    // One bell at a time: a place may hold an inactive slot, as the phone list's slots do.
    const active = slots?.getSlotLabel?.(key) === 'active'
    if (key.startsWith(NOTIFICATION_TOGGLE_SLOT_PREFIX)) {
      if (!active) return null
      const bell = <IconButton size="md" tone={element.dataset.tone === 'strong' ? 'strong' : undefined} aria-label={title} aria-pressed={mobile ? open : undefined} on={open} data-phone-header-round={mobile ? '' : undefined} data-testid="notification-toggle"
        onClick={mobile ? () => setSidebarNotificationsOpen(!open) : undefined}><Bell /></IconButton>
      // The desktop's list pops beside the bell, the app's popover like any other; the phone's takes the chat list's place.
      return createPortal(<span className="relative inline-flex">
        {mobile ? <Hint label={title} side="bottom">{bell}</Hint> : <Popover.Root open={open} onOpenChange={setSidebarNotificationsOpen}>
          <Hint label={title} side="bottom"><Popover.Trigger render={bell} /></Hint>
          <Popover.Portal><Popover.Positioner side="right" align="end" sideOffset={8} collisionPadding={8}>
            <Popover.Popup aria-label={title} data-testid="notification-popover" className={`${menuSurfaceClassName} flex max-h-[min(560px,80vh)] w-[360px] flex-col`}>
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
        <ChevronLeft size={16} />{t('shell.chats', { ns: 'main' })}
      </Button>), element, key)
  })}</>
})
