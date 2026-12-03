import { useState } from 'react'
import type { IOSOwnerBinding } from '../ios-runtime/iosOwnerClient'
import { useTranslation } from 'react-i18next'
import { iosHostRuntime, useIOSHostRuntimeSnapshot } from '../ios-host/iosHostRuntime'
import { iosHostFailure, sameIOSBinding, type IOSAgentError, type IOSHostState } from '../ios-host/iosAgentClient'
import { usePhoneHostIdentity } from './usePhoneHostIdentity'
import { PhoneAgentHostView } from './PhoneAgentHostView'

type HostChange = 'stop' | 'restart'
type HostOperation = { binding: IOSOwnerBinding; status: HostChange | 'failed'; error?: IOSAgentError }

const runtimeFailure = (error: IOSAgentError | null, host: IOSHostState | null, fallback: string) => error
  ?? (host?.errorCode ? iosHostFailure({ code: host.errorCode, message: host.error ?? fallback }) : null)

/** UI projection only: owner publication and the App-root runtime retain custody. */
export function IOSPhoneAgentHostControl({ ownerId, setup, summary }: { ownerId: string; setup?: boolean; summary?: boolean }) {
  const { t } = useTranslation('settings')
  const { binding, publication } = usePhoneHostIdentity(ownerId)
  const { binding: runtimeBinding, phase, host, error: runtimeError } = useIOSHostRuntimeSnapshot()
  const [operation, setOperation] = useState<HostOperation | null>(null)
  const current = !!binding && sameIOSBinding(binding, runtimeBinding)
  const status = operation && sameIOSBinding(binding, operation.binding) ? operation.status : null
  const operationFailed = status === 'failed'
  const changing = operationFailed ? null : status
  const identityFailed = publication.status === 'failed' || publication.status === 'unavailable'
  const ready = current && phase === 'configured' && host?.status === 'ready' && host.ready
  const failed = current && (phase === 'failed' || host?.status === 'failed' || host?.status === 'interrupted' || host?.status === 'stopped')
  const failure = identityFailed ? publication.error : current
    ? operationFailed ? operation?.error : runtimeFailure(runtimeError, host, t('devices.phoneActions.host.retryHint'))
    : null
  const label = () => changing === 'stop' ? 'stopping' : changing === 'restart' ? 'starting' : !current ? identityFailed ? 'operationFailed' : 'waiting'
    : operationFailed ? 'operationFailed' : phase === 'stopped' ? 'stopped' : ready ? 'ready' : failed ? 'failed' : 'starting'
  const changeHost = async (kind: HostChange) => {
    if (changing || !binding || !sameIOSBinding(binding, iosHostRuntime.getSnapshot().binding)) return
    const request = { binding, status: kind }
    setOperation(request)
    let next: HostOperation | null = null
    try { await (kind === 'stop' ? iosHostRuntime.stopHost() : iosHostRuntime.retry()) }
    catch (cause) {
      const error = iosHostFailure(cause)
      next = { binding, status: 'failed', error }
    } finally { setOperation(previous => previous === request ? next : previous) }
  }
  return <PhoneAgentHostView setup={setup} summary={summary} enabled={current && phase !== 'stopped'} ready={ready} failed={failed}
    changing={changing} error={current && operationFailed ? t('devices.phoneActions.host.operationFailed') : null}
    hostError={identityFailed ? t('devices.phoneActions.host.operationFailed') : failed ? t('devices.phoneActions.host.retryHint') : null}
    failure={failure}
    statusText={t(`devices.phoneActions.host.${label()}`)} changeHost={changeHost} unavailable={!current}
    enable={() => { void changeHost('restart') }} />
}
