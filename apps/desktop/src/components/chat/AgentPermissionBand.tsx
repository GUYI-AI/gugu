import { messageForUser } from '@/lib/userFacingError';
import { useTranslation } from 'react-i18next'
import { MessageProvider, PermissionBand } from '@gugu/session-ui/react/components'
import { SessionUiTheme } from '@/components/sessionpage/SessionUiTheme'
import { useLocale } from '@/i18n'
import { useTheme } from '../../store/theme'
import { useToast } from '../toastContext'
import { rendererLogger } from '../../lib/log'
import type { Settlement, SessionpageSessionRespondResult } from '@gugu/session-core/session-record/contract'
import { Button } from '../ui/Button'
import { APP_INSTALL_OPTION, APP_INSTALL_DECLINE_OPTION, appInstallAskOf } from '@/session/shared/extensions/host-actions'
import { deviceCapabilityAskOf } from '@/session/shared/device-capability-ask'
import { deviceCapabilityWords } from '@/session/renderer/features/apps/device-capability-approval'
import { answerAppInstall, answeredTooLate, appInstallWords } from '@/session/renderer/features/apps/app-install-approval'
import { translateSessionMessage } from '@/session/renderer/localization/locale-store'
import { machineRegistry } from '@/session/renderer/lib/machine-routing'
import { remoteHostsStore } from '@/session/renderer/features/remote-hosts/remote-hosts-store'
import { toComposerPermission } from '@/session/renderer/features/sessions/acp/composer-permission'

const permissionLog = rendererLogger('chat/agent-permission-band')

/** 会话页那条 `PermissionBand` 原样用在聊天页;数据与作答都走时间线结算,三端谁先答谁生效。 */
export function AgentPermissionBand({ sessionId, pending, respond, installCard }: {
  installCard?: { machine: string; agent: string; busy: boolean }
  /** The session asking: its computer is named when it is not this one (another desktop's session followed here). */
  sessionId: string | null
  pending: { itemId: string; title: string; options: { optionId: string; name: string; kind: string }[]; queueCount: number; origin?: Settlement['origin'] }
  respond: (itemId: string, optionId: string, extra?: { digest?: string }) => Promise<SessionpageSessionRespondResult>
}) {
  const { t } = useTranslation('messaging')
  const { resolvedLocale } = useLocale()
  const { theme } = useTheme()
  const { toast } = useToast()
  // Lost to the host's clock (D-31: the ask was withdrawn first) is 「已经不等了」; lost to another surface, already answered.
  const answered = (result: { accepted: boolean; settlement?: { state?: string } }) => {
    if (!result.accepted) toast(t(answeredTooLate(result) ? 'agent.taskpage.permission.noLongerWaiting' : 'agent.taskpage.permission.alreadyAnswered'), 'info')
  }
  const failed = (error: unknown) => {
    permissionLog.error({ itemId: pending.itemId, error: error instanceof Error ? error.message : String(error) }, 'chat-page permission answer failed')
    toast(t('agent.taskpage.permission.failed'), 'error', messageForUser(error))
  }
  // D-31 An App install the host asks for this agent: this window's own sheet first, then the session (with its places).
  const original = appInstallAskOf(pending.origin)
  // Show a rename on both the card and the sheet. Identity and authorization still come from the Ask.
  const requester = original?.request.requester
  const install = original && requester && installCard
    ? { ...original, request: { ...original.request, requester: { ...requester, name: installCard.agent } } } : original
  const machineId = sessionId ? machineRegistry.machineOf(sessionId) : null
  const machine = installCard?.machine ?? (machineId ? remoteHostsStore.device(machineId)?.label ?? machineId : undefined)
  const capability = deviceCapabilityAskOf(pending.origin)
  const words = install ? appInstallWords(install, translateSessionMessage, machine)
    : capability ? deviceCapabilityWords(capability, translateSessionMessage, machine) : null
  const onResolve = (optionId: string) => void (install
    ? answerAppInstall({ itemId: pending.itemId, ask: install, optionId, machine, respond: (answer) => respond(pending.itemId, answer.optionId, answer).then(answered) })
    : respond(pending.itemId, optionId).then(answered)
  ).catch(failed)
  // A bubble is narrower than a composer. Keep the machine and both choices visible on their own lines.
  if (installCard && install && words) return <div className="question-message-card__receipt" data-testid="agent-sessionpage-permission">
    <div className="break-words">{words.title}</div>
    <div className="mt-3 flex flex-wrap justify-end gap-2">
      {[APP_INSTALL_DECLINE_OPTION, APP_INSTALL_OPTION].map(id => <Button key={id} size="sm"
        variant={id === APP_INSTALL_OPTION ? 'primary' : 'secondary'} disabled={installCard.busy}
        onClick={() => onResolve(id)}>{words.label(id)}</Button>)}
    </div>
  </div>
  const options = words ? pending.options.map((option) => ({ ...option, label: words.label(option.optionId) })) : pending.options
  const request = words ? { requestId: pending.itemId, title: words.title, options }
    : toComposerPermission({ requestId: pending.itemId, title: pending.title, toolCallId: pending.itemId, waitKind: 'approval', options }, translateSessionMessage)!
  return (
    <SessionUiTheme theme={theme}>
      <MessageProvider locale={resolvedLocale} translate={translateSessionMessage}>
        <div data-testid="agent-sessionpage-permission">
          <PermissionBand request={request} queueCount={pending.queueCount} onResolve={onResolve} />
        </div>
      </MessageProvider>
    </SessionUiTheme>
  )
}
