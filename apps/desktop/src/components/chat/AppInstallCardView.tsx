import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { serverNow } from '@gugu/core/shared/serverClock'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import type { AppInstallCard } from '@gugu/core/shared/ui/agentCardModels'
import type { Settlement } from '@gugu/session-core/session-record/contract'
import { APP_INSTALL_OPTION, INSTALL_CONSENT_HUMAN_WINDOW_MS, appInstallAskOf } from '@/session/shared/extensions/host-actions'
import { sessionTimelineClient } from '@/components/session-watch/sessionTimelineClient'
import { useTimelineSession } from '@/components/session-watch/use-timeline-session'
import { useAvatarIdentity } from '../../lib/avatarIdentity'
import { useAuth } from '../../store/auth'
import { useDevicesStore } from '../../store/devicesContext'
import { AgentHarnessIcon } from '../AgentHarnessIdentity'
import { AgentPermissionBand } from './AgentPermissionBand'

/** The message points at a session request. Forwarded text or a second install of the same App cannot stand in for it. */
function matchesAppRequest(message: MessageItem, item: Settlement, card: AppInstallCard): boolean {
  const ask = appInstallAskOf(item.origin)
  return item.kind === 'permission' && item.itemId === message.id && ask?.approvalChatId === message.chat_id
    && ask.request.requestId === message.id && Boolean(message.sender_user_id)
    && ask.request.requester?.agentUserId === message.sender_user_id && !ask.request.removeVariant
    && ask.request.manifest.name === card.text
}

function useInstallRequest(message: MessageItem, card: AppInstallCard, readOnly: boolean, mobile = false) {
  const { user } = useAuth()
  const { devices } = useDevicesStore()
  const mine = user && message.is_whisper && message.to_user_ids?.length === 1 && message.to_user_ids[0] === user.id
  const device = mine && devices.find(row => row.device_id === card.deviceId)
  // Old cards do not open a session stream. Only the host decides whether an answer is still possible.
  const old = serverNow() - Date.parse(message.created_at) > INSTALL_CONSENT_HUMAN_WINDOW_MS
  const follow = Boolean(device && !readOnly && !old)
  const read = useTimelineSession(sessionTimelineClient(!!device && device.is_current_device === true), mobile ? 'mobile' : 'desktop',
    follow ? card.deviceId : null, follow ? card.sessionId : null, follow)
  const closed = old || readOnly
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

export function AppInstallCardView({ card, message, time, mobile, readOnly }: {
  card: AppInstallCard; message: MessageItem; time: ReactNode; mobile?: boolean; readOnly: boolean
}) {
  const { t } = useTranslation('messaging')
  const { mine, device, follow, read, closed, offline } = useInstallRequest(message, card, readOnly, mobile)
  const identity = useAvatarIdentity(message.sender_user_id ?? '')
  if (!mine || !message.sender_user_id) return null
  const item = read.timeline.settlements[message.id]
  const request = item && matchesAppRequest(message, item, card) ? item : null
  const machine = (device && device.label) || card.machineLabel
  const pending = follow && read.link === 'ok' && request?.state === 'pending' ? request : null
  const current = identity?.display_name
  const agent = current && current !== card.agentName
    ? t('message.agentCard.appInstallRenamed', { current, original: card.agentName }) : card.agentName
  return <div className="question-message-card" data-testid="composer-card" data-card-type="app-install">
    <div className="question-message-card__head">
      <AgentHarnessIcon agentId={message.sender_user_id} size={16} /><span>{t('message.agentCard.appInstall')}</span><span>{time}</span>
    </div>
    {pending ? <AgentPermissionBand sessionId={card.sessionId} installCard={{ machine, agent, busy: read.respondingItemId === message.id }}
      pending={{ ...pending, title: pending.title ?? '', options: (pending.options ?? []).map(option => ({ ...option, kind: option.kind ?? '' })), queueCount: 1 }}
      respond={(itemId, optionId, extra) => read.respond({ ...extra, itemId, kind: 'permission', optionId })} />
      : <div className="question-message-card__receipt">
        {t('message.agentCard.appInstallDetail', { agent, app: card.text, machine })}
        <div>{t(requestStatus(request, closed, offline, read.link === 'connecting'))}</div>
      </div>}
  </div>
}
