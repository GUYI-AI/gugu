import { useTranslation } from 'react-i18next'
import type { ComposerPermissionRequest } from '@gugu/session-ui/react/components'
import { remoteSettlementGap, type Settlement, type SettlementResponse, type SessionpageSessionRespondResult, type SessionpageSessionSummary } from '@gugu/session-core/session-record/contract'
import { passwordAskOf, type PasswordRunRequest } from '@gugu/core/shared/passwordBetaProtocol'
import { messageForUser } from '@/lib/userFacingError'
import { useToast } from '../toastContext'
import { rendererLogger } from '../../lib/log'
import { appInstallAskOf } from '@/session/shared/extensions/host-actions'
import { deviceCapabilityAskOf } from '@/session/shared/device-capability-ask'
import { deviceCapabilityWords } from '@/session/renderer/features/apps/device-capability-approval'
import { passwordAskWords } from '@/session/renderer/features/apps/password-ask-approval'
import { drawsPasswordCard } from '@/session/renderer/features/apps/session-password-request'
import { answerAppInstall, answeredTooLate, appInstallWords } from '@/session/renderer/features/apps/app-install-approval'
import { translateSessionMessage } from '@/session/renderer/localization/locale-store'
import { machineRegistry } from '@/session/renderer/lib/machine-routing'
import { remoteHostsStore } from '@/session/renderer/features/remote-hosts/remote-hosts-store'
import { toComposerPermission } from '@/session/renderer/features/sessions/acp/composer-permission'

const permissionLog = rendererLogger('chat/settlement-approval')

/**
 * The approvals this page answers itself, as the composer's approval card shows them: every pending one that is not a
 * question form, not a password ask drawn as its own card (`drawsPasswordCard`) and answerable from here
 * (`remoteSettlementGap`).
 */
function answerableApprovals(settlements: Readonly<Record<string, Settlement>>, runtime: SessionpageSessionSummary['runtime'], mobile: boolean): Settlement[] {
  return Object.values(settlements).filter(item => item.state === 'pending'
    && !drawsPasswordCard(passwordAskOf(item.origin), mobile)
    && !remoteSettlementGap(runtime, item.kind ?? 'permission', item.questions, item.origin)
    && !(item.kind === 'question' && item.questions?.length))
}

/**
 * The first of them as the composer's approval card (one at a time, the count beside it), answered through the host
 * timeline: first answer wins on every end, and a refusal's note rides the same answer.
 */
export function useSettlementApproval({ sessionId, settlements, runtime, mobile, harness, respond, restoreNote }: {
  /** The session asking: its computer is named when it is not this one (another desktop's session followed here). */
  sessionId: string | null
  settlements: Readonly<Record<string, Settlement>>
  runtime: SessionpageSessionSummary['runtime']
  mobile: boolean
  /** The session's harness: names what an allow-always answer keeps (`toComposerPermission`). */
  harness?: string
  restoreNote: (note: string) => void
  respond: (input: SettlementResponse) => Promise<SessionpageSessionRespondResult>
}): { request: ComposerPermissionRequest; queueCount: number; resolve: (optionId: string, note?: string) => Promise<unknown>
  /** Whether 「停止生成」 sits beside it: not for a password request, whose 「拒绝」 turns down that request only. */
  stoppable: boolean
  /** A run waiting to be allowed on its computer: drawn as that request's card in the composer's place, not as `request`. */
  run?: PasswordRunRequest } | null {
  const { t } = useTranslation('messaging')
  const { toast } = useToast()
  const approvals = answerableApprovals(settlements, runtime, mobile)
  const item = approvals[0]
  if (!item) return null
  // Lost to the host's clock (D-31: the ask was withdrawn first) is 「已经不等了」; lost to another surface, already answered.
  const answered = (result: { accepted: boolean; settlement?: { state?: string } }) => {
    if (!result.accepted) toast(t(answeredTooLate(result) ? 'agent.taskpage.permission.noLongerWaiting' : 'agent.taskpage.permission.alreadyAnswered'), 'info')
  }
  const failed = (error: unknown) => {
    permissionLog.error({ itemId: item.itemId, error: error instanceof Error ? error.message : String(error) }, 'permission answer failed')
    toast(t('agent.taskpage.permission.failed'), 'error', messageForUser(error))
  }
  // D-31 An App install the host asks for this agent: this window's own sheet first, then the session (with its places).
  const install = appInstallAskOf(item.origin)
  const capability = deviceCapabilityAskOf(item.origin)
  const password = passwordAskOf(item.origin)
  const machineId = sessionId ? machineRegistry.machineOf(sessionId) : null
  const machine = machineId ? remoteHostsStore.device(machineId)?.label ?? machineId : undefined
  const words: { title: string; description?: string; label: (optionId: string) => string | undefined } | null = install ? appInstallWords(install, translateSessionMessage, machine)
    : capability ? deviceCapabilityWords(capability, translateSessionMessage, machine)
      : password && password.kind !== 'run' ? passwordAskWords(password, translateSessionMessage) : null
  const kind = item.kind ?? 'permission'
  const options = (item.options ?? []).map(option => ({ optionId: option.optionId, name: option.name, kind: option.kind ?? '', ...(words ? { label: words.label(option.optionId) } : {}) }))
  const about: ComposerPermissionRequest['about'] = install ? 'app' : capability ? 'device' : password ? 'secret' : undefined
  const request = words ? { requestId: item.itemId, title: words.title, about, ...(words.description ? { description: words.description } : {}), options }
    : toComposerPermission({
      requestId: item.itemId, toolCallId: item.itemId, waitKind: kind === 'question' ? 'question' : 'approval', title: item.title ?? '',
      options, subject: item.subject, tool: item.tool, detail: item.detail, description: item.description, about: item.about, purpose: item.purpose, files: item.files, readFiles: item.readFiles,
    }, translateSessionMessage, undefined, harness)!
  const resolve = (optionId: string, note?: string) => {
    const reply = (answer: { optionId: string; digest?: string }) =>
      respond({ itemId: item.itemId, kind, ...answer, ...(note ? { note } : {}) }).then(answered)
    return (install ? answerAppInstall({ itemId: item.itemId, ask: install, optionId, machine, respond: reply }) : reply({ optionId })).catch((error: unknown) => {
      if (note && error instanceof Error && 'code' in error && error.code === 'note_not_sent') restoreNote(note)
      failed(error)
    })
  }
  return { request, queueCount: approvals.length, resolve, stoppable: !password, ...(password?.kind === 'run' ? { run: password } : {}) }
}
