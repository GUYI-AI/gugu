import { archiveOwnedAgent } from '@/lib/archiveOwnedAgent'
import { HistoryBatchJob } from '@renderer/features/session-history/history-batch-job'
import { rpcOn } from '@renderer/lib/ipc'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import type { Device } from '@gugu/core/shared/types/chat'
import type { DevicesContextValue } from '../../store/devicesContext'
import {
  SERVER_SSH_MACHINES_CHANNELS,
  type ServerUninstallInspection,
  type ServerUninstallStartResponse,
  type ServerUninstallState,
} from '../../../shared/server-ssh-machines'
import { rendererLogger } from '../../lib/log'
import { desktopIpc } from '../../platform/desktopIpc'
import { Button } from '../ui/Button'
import { Sheet } from '../ui/Sheet'
import { SshPromptCard } from './addServer/SshPromptCard'

// For servers installed by this computer over SSH, show the installation and signed-in accounts first.
// #6264 Name every signed-in account before consent; one machine's uninstall affects all of them.
// Once confirmed, archive host sessions and remove the installation while retaining account data.

const log = rendererLogger('devices')

const body = 'text-[length:var(--font-body)] leading-[1.5]'
const muted = 'text-[var(--muted-fg)]'

const uninstallReasons = new Set(['uninstallFailed', 'revokeFailed', 'registrationFailed', 'updateRequired', 'sshInterrupted'])
const reasonKey = (reason: NonNullable<ServerUninstallState['failure']>['reason']): string =>
  `devices.${uninstallReasons.has(reason) ? 'uninstall' : 'addServer.reasons'}.${reason}`

const errorMessage = (error: unknown) => String((error as { message?: unknown } | null | undefined)?.message ?? error)

async function archiveServerSessions(deviceId: string, listBoundAgents: DevicesContextValue['listBoundAgents']): Promise<void> {
  const host = rpcOn(deviceId)
  await archiveInBatches(await listBoundAgents(deviceId), agent => archiveOwnedAgent(agent.id, { removeSocialIdentity: true }))
  // The host still knows its active tasks when identity archival committed but the host action did not.
  await archiveInBatches(await host.sessions.getSessions(), async (session) => {
    const outcome = await host.sessions.archiveSession(session.projectId, session.id, { removeSocialIdentity: true })
    if (outcome.unreached.length) throw new Error('The task host could not be reached')
  })
  if ((await listBoundAgents(deviceId)).length) throw new Error('Some agents still need to be archived')
}

async function archiveInBatches<T>(items: readonly T[], archive: (item: T) => Promise<void>): Promise<void> {
  const { failed } = await new HistoryBatchJob(items, archive, { concurrency: 6, describeError: String }).run()
  if (failed.length) throw new Error(failed[0].reason)
}

type UninstallDialogProps = {
  device: Device
  address: string
  agentCount: number | null
  countError: boolean
  onReloadAgents: () => void
  listBoundAgents: DevicesContextValue['listBoundAgents']
  /** 连不上 / 已经没装:改走「只移除」。 */
  onRemoveOnly: () => void
  onClose: () => void
}
type TranslateSettings = TFunction<'settings'>
type UninstallPhase = ServerUninstallState['phase'] | null

function useUninstallRun(deviceId: string, attempt: number) {
  const [runId, setRunId] = useState<string | null>(null)
  const [states, setStates] = useState<Record<string, ServerUninstallState>>({})
  const [unknownMachine, setUnknownMachine] = useState(false)
  const runIdRef = useRef<string | null>(null)

  useEffect(() => {
    const electron = desktopIpc()
    if (!electron) return
    let live = true
    // 状态可能先于 start 的返回值到达:按 runId 全收着,展示时再按当前这次取。
    const off = electron.eventOn(SERVER_SSH_MACHINES_CHANNELS.uninstallState, (value) => {
      const state = value as ServerUninstallState | null | undefined
      if (state?.runId) setStates((prev) => ({ ...prev, [state.runId]: state }))
    })
    void (electron.invoke(SERVER_SSH_MACHINES_CHANNELS.uninstallStart, { deviceId }) as Promise<ServerUninstallStartResponse>).then(
      (response) => {
        if (!live) return
        if ('error' in response) return setUnknownMachine(true)
        runIdRef.current = response.runId
        setStates((prev) => ({ [response.runId]: prev[response.runId] ?? response.state }))
        setRunId(response.runId)
      },
      (error: unknown) => {
        log.error({ err: errorMessage(error) }, 'uninstall start failed')
        if (live) setUnknownMachine(true)
      },
    )
    return () => {
      live = false
      off()
      // 关掉窗口时还没开始删 ⇒ 当作不卸了,❌ 让它在看不见的地方继续问密码。
      const id = runIdRef.current
      if (id) void desktopIpc()?.invoke(SERVER_SSH_MACHINES_CHANNELS.uninstallCancel, id)
    }
  }, [deviceId, attempt])

  const state = runId ? states[runId] ?? null : null
  useEffect(() => {
    if (state?.failure) log.error({ reason: state.failure.reason, detail: state.failure.detail ?? null, target: state.target }, 'server uninstall failed')
  }, [state?.failure, state?.target])
  const answer = useCallback((value: string | null) => {
    if (!state?.prompt) return
    void desktopIpc()?.invoke(SERVER_SSH_MACHINES_CHANNELS.uninstallAnswer, { runId: state.runId, promptId: state.prompt.id, value })
  }, [state])
  const reset = () => {
    setRunId(null)
    setStates({})
    setUnknownMachine(false)
  }
  return {
    runId, unknownMachine, answer, reset, phase: state?.phase ?? (unknownMachine ? null : 'inspecting'),
    inspection: state?.inspection ?? null, prompt: state?.prompt, failure: state?.failure,
    target: state?.target, registrationRetained: state?.registrationRetained,
  }
}

function uninstallReadiness(inspection: ServerUninstallInspection | null, agentCount: number | null) {
  const othersSignedIn = inspection?.accounts.some((account) => !account.you && account.signedIn) ?? false
  const needsSignIn = Boolean(inspection?.installed && !inspection.archiveReady
    && !inspection.accounts.some((account) => account.you && account.signedIn))
  return { othersSignedIn, needsSignIn,
    canConfirm: Boolean(inspection?.supported && !needsSignIn && !othersSignedIn && (inspection.cleanupPending || agentCount !== null)) }
}

function UninstallAccounts({ t, accounts, othersSignedIn }: {
  t: TranslateSettings; accounts: ServerUninstallInspection['accounts']; othersSignedIn: boolean
}) {
  if (accounts.length === 0) return null
  return (
    <div className="flex flex-col gap-1">
      <div className={`${body} text-[var(--fg)]`}>{t('devices.uninstall.accounts')}</div>
      <ul className={`${body} ${muted} m-0 list-disc pl-5`} data-testid="settings-device-uninstall-accounts">
        {accounts.map((account, index) => (
          <li key={`${account.email ?? 'unknown'}-${index}`}>
            {account.email ?? t('devices.uninstall.unknownAccount')}
            {account.you && t('devices.uninstall.you')}
            {!account.signedIn && t('devices.uninstall.signedOut')}
          </li>
        ))}
      </ul>
      {othersSignedIn && <div className={`${body} text-[var(--warn-fg)]`}>{t('devices.uninstall.otherAccount')}</div>}
    </div>
  )
}

function UninstallInspection({ t, inspection, othersSignedIn, needsSignIn, countError, agentCount }: {
  t: TranslateSettings; inspection: ServerUninstallInspection | null; othersSignedIn: boolean
  needsSignIn: boolean; countError: boolean; agentCount: number | null
}) {
  if (!inspection) return null
  if (inspection.cleanupPending) return <div className={`${body} ${muted}`}>{t('devices.uninstall.cleanupPending')}</div>
  if (!inspection.installed) return <div className={`${body} ${muted}`}>{t('devices.uninstall.notInstalled')}</div>
  const status = !inspection.supported ? t('devices.uninstall.updateRequired')
    : needsSignIn ? t('devices.uninstall.signInRequired') : countError ? t('devices.uninstall.countFailed')
    : agentCount === null ? t('devices.checkingAgents') : t('devices.uninstall.boundAgents', { count: agentCount })
  return (
    <>
      <div className="flex flex-col gap-1">
        <div className={`${body} text-[var(--fg)]`}>{t('devices.uninstall.willDelete')}</div>
        <ul className={`${body} ${muted} m-0 list-disc pl-5`}>
          <li>{inspection.version ? t('devices.uninstall.deleteProgramVersion', { version: inspection.version }) : t('devices.uninstall.deleteProgram')}</li>
          <li>{t('devices.uninstall.revokeLogin')}</li>
        </ul>
        <div className={`${body} ${muted}`}>{inspection.home ? t('devices.uninstall.keepAt', { path: inspection.home }) : t('devices.uninstall.keep')}</div>
      </div>
      <UninstallAccounts t={t} accounts={inspection.accounts} othersSignedIn={othersSignedIn} />
      <div className={`${body} ${muted}`}>{status}</div>
    </>
  )
}

const terminalPhases = new Set<UninstallPhase>(['failed', 'cancelled', 'done'])
function UninstallActions({ t, phase, inspection, archiving, unknownMachine, countError, canConfirm, onConfirm, onRemoveOnly, onRetry, onClose }: {
  t: TranslateSettings; phase: UninstallPhase; inspection: ServerUninstallInspection | null
  archiving: boolean; unknownMachine: boolean; countError: boolean; canConfirm: boolean
  onConfirm: () => Promise<void>; onRemoveOnly: () => void; onRetry: () => void; onClose: () => void
}) {
  const installed = inspection?.installed
  const cleanupPending = inspection?.cleanupPending
  const confirmed = phase === 'confirm'
  const finished = terminalPhases.has(phase)
  return (
    <div className="flex justify-end gap-2">
      {!finished && !archiving && phase !== 'uninstalling' && <Button size="sm" onClick={onClose}>{t('devices.cancel')}</Button>}
      {confirmed && (installed || cleanupPending) && !archiving && (
        <Button size="sm" variant="danger" disabled={!canConfirm} onClick={() => void onConfirm()}>{t(cleanupPending ? 'devices.uninstall.finishCleanup' : 'devices.uninstall.confirm')}</Button>
      )}
      {((confirmed && inspection && !installed && !cleanupPending) || unknownMachine) && <Button size="sm" variant="danger" onClick={onRemoveOnly}>{t('devices.uninstall.removeFromList')}</Button>}
      {(phase === 'failed' || (countError && !cleanupPending)) && <Button size="sm" onClick={onRetry}>{t('devices.uninstall.retry')}</Button>}
      {finished && <Button size="sm" variant={phase === 'done' ? 'primary' : 'secondary'} onClick={onClose}>{t('devices.uninstall.close')}</Button>}
    </div>
  )
}

export function ServerUninstallDialog({
  device, address, agentCount, countError, onReloadAgents, listBoundAgents, onRemoveOnly, onClose,
}: UninstallDialogProps) {
  const { t } = useTranslation('settings')
  const [attempt, setAttempt] = useState(0)
  const [archiving, setArchiving] = useState(false)
  const [archiveError, setArchiveError] = useState(false)
  const deviceId = device.device_id
  const { runId, phase, inspection, prompt, failure, target: inspectedTarget, registrationRetained, unknownMachine, answer, reset } = useUninstallRun(deviceId, attempt)
  const target = inspectedTarget ?? address
  const { othersSignedIn, needsSignIn, canConfirm } = uninstallReadiness(inspection, agentCount)
  const confirm = async () => {
    const electron = desktopIpc()
    if (!electron || !runId || !inspection || !canConfirm || archiving) return
    setArchiving(true)
    setArchiveError(false)
    try {
      if (!inspection.archiveReady) await archiveServerSessions(deviceId, listBoundAgents)
      else if (!inspection.cleanupPending && (agentCount ?? 0) > 0) throw new Error(t('devices.uninstall.signInRequired'))
      if (!(await electron.invoke(SERVER_SSH_MACHINES_CHANNELS.uninstallConfirm, runId))) throw new Error('Uninstall confirmation expired')
    } catch (error) {
      log.error({ err: errorMessage(error), deviceId }, 'server task archival or uninstall confirmation failed')
      setArchiveError(true)
    } finally {
      setArchiving(false)
    }
  }
  const retry = () => {
    reset()
    setArchiveError(false)
    onReloadAgents()
    setAttempt(value => value + 1)
  }
  const uninstalling = archiving || phase === 'uninstalling'

  return (
    <Sheet
      onClose={uninstalling ? () => undefined : onClose}
      desktopWidth="440px"
      desktopMaxHeight="80vh"
      mobileFitContent
      ariaLabel={t('devices.uninstall.label', { name: device.label })}
      testId="settings-device-uninstall-dialog"
      zIndex="var(--z-settings-modal)"
    >
      <div className="flex flex-col gap-3 overflow-y-auto p-[18px]">
        <div className="text-[length:var(--font-title)] font-semibold text-[var(--fg)]">{t('devices.uninstall.title', { name: device.label })}</div>
        {unknownMachine && <div className={`${body} ${muted}`}>{t('devices.uninstall.unknownMachine')}</div>}
        {phase === 'inspecting' && !prompt && <div className={`${body} ${muted}`}>{t('devices.uninstall.connecting', { target })}</div>}
        {prompt && <SshPromptCard prompt={prompt} onAnswer={answer} />}
        {phase === 'confirm' && <UninstallInspection t={t} inspection={inspection}
          othersSignedIn={othersSignedIn} needsSignIn={needsSignIn} countError={countError} agentCount={agentCount} />}
        {archiveError && <div role="alert" className={`${body} text-[var(--danger-fg)]`}>{t('devices.uninstall.archiveFailed')}</div>}
        {uninstalling && <div className={`${body} ${muted}`}>{t(archiving ? 'devices.uninstall.archiving' : 'devices.uninstall.uninstalling')}</div>}
        {phase === 'done' && <div className={`${body} text-[var(--fg)]`}>
          {t('devices.uninstall.done', { target })}
          {registrationRetained && <p className={muted}>{t('devices.uninstall.registrationRetained')}</p>}
        </div>}
        {phase === 'failed' && failure && <div className={`${body} text-[var(--danger-fg)]`}>
          {t('devices.uninstall.failed', { reason: t(reasonKey(failure.reason)) })}
        </div>}
        <UninstallActions t={t} phase={phase} inspection={inspection} archiving={archiving} unknownMachine={unknownMachine}
          countError={countError} canConfirm={canConfirm} onConfirm={confirm}
          onRemoveOnly={onRemoveOnly} onRetry={retry} onClose={onClose} />
      </div>
    </Sheet>
  )
}
