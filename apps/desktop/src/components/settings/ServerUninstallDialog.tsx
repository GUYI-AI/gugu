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

// #6264「从这台机器上卸载咕咕 server」(只给这台电脑用 SSH 装上的机器)。
// 经 SSH 连过去停服务、删安装。
// 两段式:先连上去看清楚装了什么、谁登着,摆在确认页上(卸载会让同机的其他账号一起用不了,要点名);
// 人确认后归档宿主的任务，再卸载。账号数据原位保留供重装使用。

const api = desktopIpc
const log = rendererLogger('devices')

const body = 'text-[length:var(--font-body)] leading-[1.5]'
const muted = 'text-[var(--muted-fg)]'

/** 失败原因 → 一句人话。SSH 那几种与「添加一台机器」同一套说法。 */
function reasonKey(reason: NonNullable<ServerUninstallState['failure']>['reason']): string {
  switch (reason) {
    case 'uninstallFailed':
    case 'revokeFailed':
    case 'registrationFailed':
    case 'updateRequired':
    case 'sshInterrupted':
      return `devices.uninstall.${reason}`
    default:
      return `devices.addServer.reasons.${reason}`
  }
}

async function archiveServerSessions(deviceId: string, listBoundAgents: DevicesContextValue['listBoundAgents']): Promise<void> {
  const host = rpcOn(deviceId)
  const agents = await listBoundAgents(deviceId)
  await archiveInBatches(agents, (agent) => archiveOwnedAgent(agent.id, { removeSocialIdentity: true }))
  // The host still knows its active tasks when identity archival committed but the host action did not.
  await archiveInBatches(await host.sessions.getSessions(), async (session) => {
    const outcome = await host.sessions.archiveSession(session.projectId, session.id, { removeSocialIdentity: true })
    if (outcome.unreached.length) throw new Error('The task host could not be reached')
  })
  if ((await listBoundAgents(deviceId)).length) throw new Error('Some agents still need to be archived')
}

async function archiveInBatches<T>(items: readonly T[], archive: (item: T) => Promise<void>): Promise<void> {
  const { failed } = await new HistoryBatchJob(items, archive, {
    concurrency: 6,
    describeError: String,
  }).run()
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
    const electron = api()
    if (!electron) return
    let live = true
    // 状态可能先于 start 的返回值到达:按 runId 全收着,展示时再按当前这次取。
    const off = electron.eventOn(SERVER_SSH_MACHINES_CHANNELS.uninstallState, (value) => {
      const state = value as ServerUninstallState
      if (state?.runId) setStates((prev) => ({ ...prev, [state.runId]: state }))
    })
    void (electron.invoke(SERVER_SSH_MACHINES_CHANNELS.uninstallStart, { deviceId }) as Promise<ServerUninstallStartResponse>).then(
      (response) => {
        if (!live) return
        if ('error' in response) {
          setUnknownMachine(true)
          return
        }
        runIdRef.current = response.runId
        setStates((prev) => ({ [response.runId]: prev[response.runId] ?? response.state }))
        setRunId(response.runId)
      },
      (error: unknown) => {
        log.error({ err: String((error as Error)?.message ?? error) }, 'uninstall start failed')
        if (live) setUnknownMachine(true)
      },
    )
    return () => {
      live = false
      off()
      // 关掉窗口时还没开始删 ⇒ 当作不卸了,❌ 让它在看不见的地方继续问密码。
      const id = runIdRef.current
      if (id) void api()?.invoke(SERVER_SSH_MACHINES_CHANNELS.uninstallCancel, id)
    }
  }, [deviceId, attempt])

  const state = runId ? states[runId] ?? null : null
  const reset = () => {
    setRunId(null)
    setStates({})
    setUnknownMachine(false)
  }
  return { runId, state, unknownMachine, reset }
}

function useUninstallFeedback(state: ServerUninstallState | null) {
  useEffect(() => {
    if (state?.failure) log.error({ reason: state.failure.reason, detail: state.failure.detail ?? null, target: state.target }, 'server uninstall failed')
  }, [state?.failure, state?.target])

  return useCallback((value: string | null) => {
    if (!state?.prompt) return
    void api()?.invoke(SERVER_SSH_MACHINES_CHANNELS.uninstallAnswer, { runId: state.runId, promptId: state.prompt.id, value })
  }, [state])
}

function uninstallReadiness(inspection: ServerUninstallInspection | null, agentCount: number | null) {
  const othersSignedIn = inspection?.accounts.some((account) => !account.you && account.signedIn) ?? false
  const needsSignIn = Boolean(inspection?.installed && !inspection.archiveReady
    && !inspection.accounts.some((account) => account.you && account.signedIn))
  const canConfirm = Boolean(inspection?.supported && !needsSignIn && !othersSignedIn && (inspection.cleanupPending || agentCount !== null))
  return { othersSignedIn, needsSignIn, canConfirm }
}

type ConfirmUninstallInput = {
  deviceId: string
  runId: string | null
  inspection: ServerUninstallInspection | null
  agentCount: number | null
  canConfirm: boolean
  listBoundAgents: UninstallDialogProps['listBoundAgents']
  t: TranslateSettings
}

function useUninstallConfirmation({ deviceId, runId, inspection, agentCount, canConfirm, listBoundAgents, t }: ConfirmUninstallInput) {
  const [archiving, setArchiving] = useState(false)
  const [archiveError, setArchiveError] = useState(false)

  const confirm = async () => {
    const electron = api()
    if (!electron || !runId || !inspection || !canConfirm || archiving) return
    setArchiving(true)
    setArchiveError(false)
    try {
      if (!inspection.archiveReady) await archiveServerSessions(deviceId, listBoundAgents)
      else if (!inspection.cleanupPending && (agentCount ?? 0) > 0) throw new Error(t('devices.uninstall.signInRequired'))
      if (!(await electron.invoke(SERVER_SSH_MACHINES_CHANNELS.uninstallConfirm, runId))) {
        throw new Error('Uninstall confirmation expired')
      }
    } catch (error) {
      log.error({ err: String((error as Error)?.message ?? error), deviceId }, 'server task archival or uninstall confirmation failed')
      setArchiveError(true)
    } finally {
      setArchiving(false)
    }
  }

  return { archiving, archiveError, confirm, clearArchiveError: () => setArchiveError(false) }
}

function UninstallConnection({ t, phase, state, address, unknownMachine, answer }: {
  t: TranslateSettings; phase: UninstallPhase; state: ServerUninstallState | null; address: string
  unknownMachine: boolean; answer: (value: string | null) => void
}) {
  return (
    <>
      {unknownMachine && <div className={`${body} ${muted}`}>{t('devices.uninstall.unknownMachine')}</div>}
      {phase === 'inspecting' && !state?.prompt && (
        <div className={`${body} ${muted}`}>{t('devices.uninstall.connecting', { target: state?.target ?? address })}</div>
      )}
      {state?.prompt && <SshPromptCard prompt={state.prompt} onAnswer={answer} />}
    </>
  )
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

function uninstallInspectionStatus(t: TranslateSettings, supported: boolean, needsSignIn: boolean, countError: boolean, agentCount: number | null) {
  if (!supported) return t('devices.uninstall.updateRequired')
  if (needsSignIn) return t('devices.uninstall.signInRequired')
  if (countError) return t('devices.uninstall.countFailed')
  if (agentCount === null) return t('devices.checkingAgents')
  return t('devices.uninstall.boundAgents', { count: agentCount })
}

function UninstallInspection({ t, inspection, othersSignedIn, needsSignIn, countError, agentCount }: {
  t: TranslateSettings; inspection: ServerUninstallInspection | null; othersSignedIn: boolean
  needsSignIn: boolean; countError: boolean; agentCount: number | null
}) {
  if (!inspection) return null
  if (inspection.cleanupPending) return <div className={`${body} ${muted}`}>{t('devices.uninstall.cleanupPending')}</div>
  if (!inspection.installed) return <div className={`${body} ${muted}`}>{t('devices.uninstall.notInstalled')}</div>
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
      <div className={`${body} ${muted}`}>{uninstallInspectionStatus(t, inspection.supported, needsSignIn, countError, agentCount)}</div>
    </>
  )
}

function UninstallResult({ t, phase, state, address }: {
  t: TranslateSettings; phase: UninstallPhase; state: ServerUninstallState | null; address: string
}) {
  if (phase === 'done') {
    return (
      <div className={`${body} text-[var(--fg)]`}>
        {t('devices.uninstall.done', { target: state?.target ?? address })}
        {state?.registrationRetained && <p className={muted}>{t('devices.uninstall.registrationRetained')}</p>}
      </div>
    )
  }
  if (phase === 'failed' && state?.failure) {
    return <div className={`${body} text-[var(--danger-fg)]`}>{t('devices.uninstall.failed', { reason: t(reasonKey(state.failure.reason)) })}</div>
  }
  return null
}

function uninstallActionVisibility(
  phase: UninstallPhase, inspection: ServerUninstallInspection | null, archiving: boolean, unknownMachine: boolean, countError: boolean,
) {
  const installed = inspection?.installed
  const cleanupPending = inspection?.cleanupPending
  const confirmed = phase === 'confirm'
  const finished = phase === 'failed' || phase === 'cancelled' || phase === 'done'
  return {
    close: finished,
    cancel: !finished && !archiving && phase !== 'uninstalling',
    confirm: confirmed && (installed || cleanupPending) && !archiving,
    removeOnly: (confirmed && inspection && !installed && !cleanupPending) || unknownMachine,
    retry: phase === 'failed' || (countError && !cleanupPending),
    cleanupPending,
  }
}

function UninstallActions({ t, phase, visibility, canConfirm, onConfirm, onRemoveOnly, onRetry, onClose }: {
  t: TranslateSettings; phase: UninstallPhase; visibility: ReturnType<typeof uninstallActionVisibility>; canConfirm: boolean
  onConfirm: () => Promise<void>; onRemoveOnly: () => void; onRetry: () => void; onClose: () => void
}) {
  return (
    <div className="flex justify-end gap-2">
      {visibility.cancel && <Button size="sm" onClick={onClose}>{t('devices.cancel')}</Button>}
      {visibility.confirm && (
        <Button size="sm" variant="danger" disabled={!canConfirm} onClick={() => void onConfirm()}>{t(visibility.cleanupPending ? 'devices.uninstall.finishCleanup' : 'devices.uninstall.confirm')}</Button>
      )}
      {visibility.removeOnly && <Button size="sm" variant="danger" onClick={onRemoveOnly}>{t('devices.uninstall.removeFromList')}</Button>}
      {visibility.retry && <Button size="sm" onClick={onRetry}>{t('devices.uninstall.retry')}</Button>}
      {visibility.close && <Button size="sm" variant={phase === 'done' ? 'primary' : 'secondary'} onClick={onClose}>{t('devices.uninstall.close')}</Button>}
    </div>
  )
}

export function ServerUninstallDialog({
  device, address, agentCount, countError, onReloadAgents, listBoundAgents, onRemoveOnly, onClose,
}: UninstallDialogProps) {
  const { t } = useTranslation('settings')
  const [attempt, setAttempt] = useState(0)
  const run = useUninstallRun(device.device_id, attempt)
  const { state, unknownMachine } = run
  const answer = useUninstallFeedback(state)
  const phase = state?.phase ?? (unknownMachine ? null : 'inspecting')
  const inspection = state?.inspection ?? null
  const { othersSignedIn, needsSignIn, canConfirm } = uninstallReadiness(inspection, agentCount)
  const { archiving, archiveError, confirm, clearArchiveError } = useUninstallConfirmation({
    deviceId: device.device_id, runId: run.runId, inspection, agentCount, canConfirm, listBoundAgents, t,
  })
  const retry = () => {
    run.reset()
    clearArchiveError()
    onReloadAgents()
    setAttempt(value => value + 1)
  }
  const uninstalling = archiving || phase === 'uninstalling'
  const visibility = uninstallActionVisibility(phase, inspection, archiving, unknownMachine, countError)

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
        <UninstallConnection t={t} phase={phase} state={state} address={address} unknownMachine={unknownMachine} answer={answer} />
        {phase === 'confirm' && (
          <UninstallInspection t={t} inspection={inspection} othersSignedIn={othersSignedIn} needsSignIn={needsSignIn} countError={countError} agentCount={agentCount} />
        )}
        {archiveError && <div role="alert" className={`${body} text-[var(--danger-fg)]`}>{t('devices.uninstall.archiveFailed')}</div>}
        {uninstalling && <div className={`${body} ${muted}`}>{t(archiving ? 'devices.uninstall.archiving' : 'devices.uninstall.uninstalling')}</div>}
        <UninstallResult t={t} phase={phase} state={state} address={address} />
        <UninstallActions t={t} phase={phase} visibility={visibility} canConfirm={canConfirm} onConfirm={confirm}
          onRemoveOnly={onRemoveOnly} onRetry={retry} onClose={onClose} />
      </div>
    </Sheet>
  )
}
