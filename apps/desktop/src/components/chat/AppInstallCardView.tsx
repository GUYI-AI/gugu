import { useContactAliases } from '../../hooks/useContactAliases'
import { shownAs } from '../../lib/contactDisplayName'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { serverNow } from '@gugu/core/shared/serverClock'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import type { AppInstallCard } from '@gugu/core/shared/ui/agentCardModels'
import type { Settlement, SettlementResponse, SessionpageSessionRespondResult } from '@gugu/session-core/session-record/contract'
import { APP_INSTALL_DECLINE_OPTION, APP_INSTALL_OPTION, INSTALL_CONSENT_HUMAN_WINDOW_MS, appInstallAskOf, type AppInstallAsk } from '@/session/shared/extensions/host-actions'
import { sessionTimelineClient } from '@/components/session-watch/sessionTimelineClient'
import { useTimelineSession } from '@/components/session-watch/use-timeline-session'
import { useAvatarIdentity } from '../../lib/avatarIdentity'
import { useAuth } from '../../store/auth'
import { useDevicesStore } from '../../store/devicesContext'
import { AgentHarnessIcon } from '../AgentHarnessIdentity'
import { answerAppInstall, answeredTooLate, appInstallWords } from '@/session/renderer/features/apps/app-install-approval'
import { translateSessionMessage } from '@/session/renderer/localization/locale-store'
import { messageForUser } from '@/lib/userFacingError'
import { rendererLogger } from '../../lib/log'
import { useToast } from '../toastContext'
import { Button } from '../ui/Button'

const installLog = rendererLogger('chat/app-install-card')

function AppInstallApproval({ itemId, original, agent, machine, busy, respond }: {
  itemId: string; original: AppInstallAsk; agent: string; machine: string; busy: boolean
  respond: (response: SettlementResponse) => Promise<SessionpageSessionRespondResult>
}) {
  const { t } = useTranslation('messaging')
  const { toast } = useToast()
  // A rename is display-only; the original request still supplies every identity and consent field.
  const requester = original.request.requester
  const ask = requester ? { ...original, request: { ...original.request, requester: { ...requester, name: agent } } } : original
  const words = appInstallWords(ask, translateSessionMessage, machine)
  const resolve = (optionId: string) => void answerAppInstall({
    itemId, ask, optionId, machine, respond: async answer => {
      const result = await respond({ ...answer, itemId, kind: 'permission' })
      if (!result.accepted) toast(t(answeredTooLate(result) ? 'agent.taskpage.permission.noLongerWaiting' : 'agent.taskpage.permission.alreadyAnswered'), 'info')
    },
  }).catch((error: unknown) => {
    installLog.error({ itemId, error: error instanceof Error ? error.name : 'unknown' }, 'chat-page app install answer failed')
    toast(t('agent.taskpage.permission.failed'), 'error', messageForUser(error))
  })
  return <div className="question-message-card__receipt" data-testid="agent-sessionpage-permission">
    <div className="break-words">{words.title}</div>
    <div className="mt-3 flex flex-wrap justify-end gap-2">
      {[APP_INSTALL_DECLINE_OPTION, APP_INSTALL_OPTION].map(id => <Button key={id} size="sm"
        variant={id === APP_INSTALL_OPTION ? 'primary' : 'secondary'} disabled={busy} onClick={() => resolve(id)}>{words.label(id)}</Button>)}
    </div>
  </div>
}

/** The message points at a session request. Forwarded text or a second install of the same App cannot stand in for it. */
function matchesAppRequest(message: MessageItem, item: Settlement, card: AppInstallCard): boolean {
  const ask = appInstallAskOf(item.origin)
  return item.kind === 'permission' && item.itemId === message.id && ask?.approvalChatId === message.chat_id
    && ask.request.requestId === message.id && Boolean(message.sender_user_id)
    && ask.request.requester?.agentUserId === message.sender_user_id && !ask.request.removeVariant
    && ask.request.manifest.name === card.text
}

function useInstallRequest(message: MessageItem, card: AppInstallCard, mobile = false) {
  const { user } = useAuth()
  const { devices } = useDevicesStore()
  const mine = user && message.is_whisper && message.to_user_ids?.length === 1 && message.to_user_ids[0] === user.id
  const device = mine && devices.find(row => row.device_id === card.deviceId)
  // Old cards do not open a session stream. Only the host decides whether an answer is still possible.
  const old = serverNow() - Date.parse(message.created_at) > INSTALL_CONSENT_HUMAN_WINDOW_MS
  const follow = Boolean(device && !old)
  const read = useTimelineSession(sessionTimelineClient(!!device && device.is_current_device === true), mobile ? 'mobile' : 'desktop',
    follow ? card.deviceId : null, follow ? card.sessionId : null, follow)
  const closed = old
  const offline = !device || read.link === 'lost' || Boolean(read.error)
  return { mine, device, follow, read, closed, offline }
}

function requestStatus(request: Settlement | null, closed: boolean, offline: boolean, connecting: boolean) {
  if (request?.state === 'resolved') return request.optionId === APP_INSTALL_OPTION
    ? 'message.agentCard.appInstallAccepted' : 'message.agentCard.appInstallDeclined'
  if (closed || request?.state === 'cancelled') return 'message.agentCard.appInstallClosed'
  if (offline) return 'message.agentCard.appInstallOffline'
  return connecting ? 'message.agentCard.appInstallChecking' : 'message.agentCard.appInstallClosed'
}

export function AppInstallCardView({ card, message, time, mobile }: {
  card: AppInstallCard; message: MessageItem; time: ReactNode; mobile?: boolean
}) {
  const { t } = useTranslation('messaging')
  const { mine, device, follow, read, closed, offline } = useInstallRequest(message, card, mobile)
  const identity = useAvatarIdentity(message.sender_user_id ?? '')
  const aliases = useContactAliases()
  if (!mine || !message.sender_user_id) return null
  const item = read.timeline.settlements[message.id]
  const request = item && matchesAppRequest(message, item, card) ? item : null
  const machine = (device && device.label) || card.machineLabel
  const pending = follow && read.link === 'ok' && request?.state === 'pending' ? appInstallAskOf(request.origin) : null
  const current = identity?.display_name
  const agent = shownAs(current && current !== card.agentName
    ? t('message.agentCard.appInstallRenamed', { current, original: card.agentName }) : card.agentName, aliases[message.sender_user_id])
  return <div className="question-message-card" data-testid="composer-card" data-card-type="app-install">
    <div className="question-message-card__head">
      <AgentHarnessIcon agentId={message.sender_user_id} size={16} /><span>{t('message.agentCard.appInstall')}</span><span>{time}</span>
    </div>
    {pending ? <AppInstallApproval itemId={message.id} original={pending} agent={agent} machine={machine}
      busy={read.respondingItemId === message.id} respond={read.respond} />
      : <div className="question-message-card__receipt">
        {t('message.agentCard.appInstallDetail', { agent, app: card.text, machine })}
        <div>{t(requestStatus(request, closed, offline, read.link === 'connecting'))}</div>
      </div>}
  </div>
}
