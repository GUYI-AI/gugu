import { useEffect, useState, useSyncExternalStore, type ReactNode, type SyntheticEvent } from 'react'
import { useTranslation } from 'react-i18next'
import type { SettlementResponse } from '@gugu/session-core/session-record/contract'
import { agentOperationNoticeKey } from '@renderer/lib/stores/use-agent-installation-statuses'
import { chatService } from '@/lib/chat'
import { decideGroupInvitation, invitationFailure } from '@/lib/groupInvitations'
import { ChevronDown, ChevronRight } from '@/lib/icons'
import { rendererLogger } from '@/lib/log'
import { persistentNotices } from '@/lib/notices'
import type { NotificationEntry } from '@/lib/notification-center'
import { messageForUser } from '@/lib/userFacingError'
import { useContactsStore } from '@/store/contactsContext'
import { useToast } from '../toastContext'
import { useSettlementApproval } from '../chat/settlement-approval'
import { sessionTimelineClient } from '../session-watch/sessionTimelineClient'
import { useTimelineSession } from '../session-watch/use-timeline-session'
import { RequestActions } from '../requests/RequestRow'
import { Button } from '../ui/Button'
import { answerable, answerOf, REQUEST_KEY, type BellDone, type PermissionAnswer } from './bellAnswers'
import type { NeedsYouSession } from './useNeedsYouSessions'
import './bell-actions.css'

/**
 * @@@bell-actions - what a line of the bell can be answered with, in place: a request (the actions of 「新的请求」), an
 * agent program's update, a session's permission (opened under its line, read from the session). Nothing of an answer is
 * kept: a request's and a program's state are their own stores'; a permission's word lasts while the list is open
 * (`BellDone`).
 */
const actionLog = rendererLogger('needs-you/actions')

/** A press on the cell is the cell's: the line it sits in does not open. */
const keepFromRow = (event: SyntheticEvent) => event.stopPropagation()

function Cell({ one, children }: { one?: boolean; children: ReactNode }) {
  return <span className="gg-bell-actions" data-one={one || undefined} onClick={keepFromRow} onKeyDown={keepFromRow}>{children}</span>
}
const Done = ({ children }: { children: ReactNode }) => <span data-bell-done="">{children}</span>

/** 「同意 / 拒绝」 on a request's line; once decided, here or anywhere, the word of it. */
export function RequestCell({ entry }: { entry: NotificationEntry }) {
  const { t } = useTranslation('contacts')
  const { toast } = useToast()
  const { acceptRequest, rejectRequest, refreshRequests, refreshGroupJoinRequests } = useContactsStore()
  const [busy, setBusy] = useState(false)
  const [, source, id] = REQUEST_KEY.exec(entry.key)!
  const friend = source === 'friend-request'

  // A friend request that makes a group does not lead there from the bell: the list stays.
  const decide = async (accept: boolean) => {
    if (friend) return void await (accept ? acceptRequest(id!) : rejectRequest(id!))
    if (source === 'group-join-request') {
      await chatService.decideGroupJoin(id!, accept)
      return refreshGroupJoinRequests()
    }
    await decideGroupInvitation(id!, accept)
    await refreshRequests()
  }
  const run = (accept: boolean) => () => {
    setBusy(true)
    decide(accept)
      .catch((cause: unknown) => {
        actionLog.error({ key: entry.key, accept, error: String(cause) }, 'request decision from the bell failed')
        toast(source === 'group-invitation' ? invitationFailure(cause, t) : messageForUser(cause), 'error')
      })
      .finally(() => setBusy(false))
  }

  return <Cell>
    <RequestActions
      status={entry.outcome ? <Done>{entry.outcome}</Done> : null}
      loading={busy}
      onAccept={run(true)}
      onReject={run(false)}
      acceptLabel={t('friendRequests.accept')}
      rejectLabel={t(friend ? 'friendRequests.ignore' : 'groupJoinRequests.reject')}
      acceptData={{ 'data-testid': 'notification-accept' }}
      rejectData={{ 'data-testid': 'notification-reject' }}
      className="contents"
    />
  </Cell>
}

/** 「更新」 on a program's line while its card offers it; then what became of the update started here. */
export function UpdateCell({ program, started, onStart }: { program: string; started: boolean; onStart: () => void }) {
  const { t } = useTranslation('main')
  const notices = useSyncExternalStore(persistentNotices.subscribe, persistentNotices.read, persistentNotices.read)
  const notice = notices.find(item => item.key === agentOperationNoticeKey(program))
  const action = notice?.action
  if (action) return <Cell one>
    <Button variant="secondary" size="sm" data-testid="notification-update" onClick={() => { onStart(); action.onClick() }}>
      {typeof action.label === 'function' ? action.label() : action.label}
    </Button>
  </Cell>
  if (notice?.waiting) return <Cell one><Done>{t('settings.general.notificationsUpdating')}</Done></Cell>
  // The card is taken back once the new version is installed.
  if (!notice && started) return <Cell one><Done>{t('settings.general.notificationsUpdated')}</Done></Cell>
  return null
}

const ANSWER_WORDS = {
  allowed: 'settings.general.notificationsAllowed',
  rejected: 'settings.general.notificationsRejected',
  handled: 'settings.general.notificationsHandled',
} as const

/** What the waiting line draws for its permission: the arrow, the second line once answered, and the opened part. */
export type ApprovalLine = { trailing?: ReactNode; answered?: { word: string; open: boolean }; fold?: ReactNode; openable: boolean }

export function Approval({ row, mobile, open, done, onDone, onOpenSession, children }: {
  row: NeedsYouSession
  mobile: boolean
  open: boolean
  done: BellDone | undefined
  onDone: (done: 'asked' | PermissionAnswer) => void
  onOpenSession: () => void
  children: (line: ApprovalLine) => ReactNode
}) {
  const { t } = useTranslation('main')
  const { asked, answer, approval, busy, linked } = useAskedPermission(row, mobile, done, onDone)
  if (!linked || !(asked || answer)) return children({ openable: false })
  const word = answer ? t(ANSWER_WORDS[answer]) : undefined
  // A call titled by its own command carries no detail (`permissionToPendingRequest` drops the repeat); the card's
  // question only names the tool, so the title is then what would run.
  const what = approval?.request.detail ?? (asked?.title !== approval?.request.title ? asked?.title : undefined)
  const Chevron = open ? ChevronDown : ChevronRight
  return children({
    openable: true,
    answered: word ? { word, open } : undefined,
    trailing: word && !open ? undefined : <Chevron size={14} className={`text-[var(--muted-fg)] ${open ? '-me-[3px]' : '-me-1'}`} />,
    fold: open && <div className="gg-bell-fold" data-mobile={mobile || undefined} data-testid="notification-approval">
      {approval && <>
        <div className="gg-bell-fold-title">{approval.request.title}</div>
        {approval.request.description && <div className="gg-bell-fold-note">{approval.request.description}</div>}
        {what && <pre>{what}</pre>}
      </>}
      <div className="gg-bell-fold-end">
        <Button variant="ghost" size="sm" data-testid="notification-go-session" onClick={onOpenSession}>{t('settings.general.notificationsGoToSession')}</Button>
        <Cell>
          {word ? <Done>{word}</Done> : ['reject_once', 'allow_once'].map(kind => {
            const option = approval?.request.options.find(item => item.kind === kind)
            return option && <Button key={kind} size="sm" variant={kind === 'allow_once' ? 'primary' : 'secondary'}
              data-testid={`notification-${kind}`} disabled={busy}
              onClick={() => { void approval?.resolve(option.optionId) }}>{option.label ?? option.name}</Button>
          })}
        </Cell>
      </div>
    </div>,
  })
}

/**
 * The permission this line's session is asking, followed on its timeline and answered as the session page answers it
 * (`useSettlementApproval`). The one first seen stays the line's, so what it asked is still there once answered.
 */
function useAskedPermission(row: NeedsYouSession, mobile: boolean, done: BellDone | undefined, onDone: (done: 'asked' | PermissionAnswer) => void) {
  const sessionId = row.session.conversationId
  const read = useTimelineSession(sessionTimelineClient(row.local), mobile ? 'mobile' : 'desktop', row.deviceId, sessionId, true)
  const [itemId, setItemId] = useState<string | null>(null)
  const settlements = read.timeline.settlements
  const pending = Object.values(settlements).find(answerable)
  useEffect(() => {
    if (itemId || !pending) return
    setItemId(pending.itemId)
    onDone('asked')
  }, [itemId, pending, onDone])
  const asked = itemId ? settlements[itemId] : pending
  const approval = useSettlementApproval({
    sessionId, settlements: asked ? { [asked.itemId]: { ...asked, state: 'pending' } } : {},
    runtime: row.session.runtime, mobile, restoreNote: () => undefined,
    respond: (input: SettlementResponse) => read.respond(input).then(result => { onDone(answerOf(result.settlement)); return result }),
  })
  // Answered here, or anywhere else while this line is up.
  const elsewhere = asked && asked.state !== 'pending' ? answerOf(asked) : undefined
  const answer = done === 'allowed' || done === 'rejected' || done === 'handled' ? done : elsewhere
  return { asked, answer, approval, busy: read.respondingItemId !== null, linked: read.link !== 'lost' }
}
