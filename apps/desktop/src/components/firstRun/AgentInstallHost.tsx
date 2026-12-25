import { messageForUser } from '@/lib/userFacingError';
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import type { AgentProviderId } from '@gugu/session-plugins/agents'
import { useAgentInstallationStatuses, useAgentInstallProgress } from '@renderer/lib/stores/use-agent-installation-statuses'
import { InstallProgressRow } from '@renderer/features/settings/agents-page/InstallProgressRow'
import { getAgentInstallErrorPresentation } from '@renderer/features/settings/agents-page/agent-install'
import { useSessionMessages } from '@renderer/localization/use-session-messages'
import { rpc } from '@renderer/lib/ipc'
import { Button } from '../ui/Button'
import { useNotice } from '@/lib/notices'
import { reportProductEvent, startClock } from '@/lib/diagnostics/productEvents'
import { valueOf } from '@/lib/replica'
import { fetchAppSettingValue, getAppSettingValueSnapshot } from '@renderer/features/settings/app-settings-client'
import { useAppSettingsKey } from '@renderer/features/settings/use-app-settings-key'
import { useAgents } from '@renderer/lib/stores/use-agents'
import { setAgentInstaller } from './agent-installer'
import { readLocalCopy, type LocalCopy } from './local-copy'

const NONE: AgentProviderId[] = []

/** `local`: what was found here; for any kind but `usable` Gugu installs its own copy and the row says why. */
type InstallTask = { id: AgentProviderId; state: 'checking' | 'installing' | 'failed'; local?: LocalCopy; error?: string }

/** The record decides: an agent on it is installed, now or after a restart, until a usable copy is here or it is cancelled. */
export function AgentInstallHost({ showNotification = true }: { showNotification?: boolean }) {
  const { t } = useTranslation('main')
  const { translate } = useSessionMessages()
  const installation = useAgentInstallationStatuses()
  const agents = useAgents()
  const record = useAppSettingsKey('agentInstalls')
  const wanted = record.settings.state === 'value' ? record.settings.value.value.wanted : NONE
  const [tasks, setTasks] = useState<InstallTask[]>([])
  const running = useRef(new Set<AgentProviderId>())
  const update = (task: InstallTask) => setTasks((current) => [...current.filter((item) => item.id !== task.id), task])
  // The record as it is now, not as this render saw it: two installs can end between renders.
  const write = (change: (ids: AgentProviderId[]) => AgentProviderId[]) =>
    record.updateAsync({ wanted: change(getAppSettingValueSnapshot('agentInstalls')?.wanted ?? []) })
  const unwant = (id: AgentProviderId) => write((ids) => ids.filter((item) => item !== id))
  const end = (id: AgentProviderId) => {
    running.current.delete(id)
    setTasks((current) => current.filter((item) => item.id !== id))
  }
  const ready = async (id: AgentProviderId) => { await unwant(id); end(id) }

  const run = async (id: AgentProviderId) => {
    let local: LocalCopy | undefined
    let elapsed: (() => number) | undefined
    const installed = (result: 'ok' | 'failed' | 'cancelled', reason?: string) => {
      if (elapsed) reportProductEvent({ event: 'engine_install', engine: id, result, ...(reason ? { reason } : {}), duration_ms: elapsed() })
    }
    const fail = (error: string, reason: string) => {
      installed('failed', reason)
      update({ id, state: 'failed', local, error })
    }
    try {
      update({ id, state: 'checking' })
      local = await readLocalCopy(id)
      reportProductEvent({ event: 'engine_checked', engine: id, result: local.kind })
      // A usable copy here stays the one in use: nothing is written, the selection stays auto, as Settings stores for a
      // local copy that is first on PATH. Anything else gets Gugu's own copy, without asking.
      if (local.kind === 'usable') return await ready(id)
      update({ id, state: 'installing', local })
      elapsed = startClock()
      const result = await installation.installAsync({ id, method: 'mise' })
      if (!result.success) {
        // Cancel took it off the record first; a quit that stops the install leaves it there for the next start.
        if (result.error.type === 'cancelled') { installed('cancelled'); return end(id) }
        return fail(getAgentInstallErrorPresentation(result.error, { translate }).message, result.error.type)
      }
      const status = await rpc.agents.getAgentInstallationStatus(id)
      const managedReady = status?.used.kind === 'method' && status.used.method === 'mise'
        && status.installations.some((copy) => copy.provenance.ours && copy.provenance.kind === 'mise' && copy.status === 'available')
      if (!managedReady) return fail(t('firstRun.harnessVerifyFailed'), 'verify_failed')
      installed('ok')
      elapsed = undefined
      await ready(id)
    } catch (error) {
      fail(messageForUser(error), 'unknown')
    }
  }
  useEffect(() => {
    for (const id of wanted) {
      if (running.current.has(id)) continue
      running.current.add(id)
      void run(id)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a changed record starts an install
  }, [wanted])

  // Over = the record is read and asks for nothing. Before that, `tasks` being empty says nothing.
  const over = tasks.length === 0 && record.settings.state === 'value' && wanted.length === 0
  useNotice('first-run-install', showNotification && tasks.length > 0 ? {
    title: t('firstRun.backgroundInstall'), ongoing: true,
    description: <div data-testid="first-run-install-notification">
      {tasks.map((task) => <InstallTaskRow key={task.id} task={task} name={valueOf(agents)?.find((agent) => agent.id === task.id)?.name ?? task.id}
        onRetry={() => void run(task.id)}
        onCancel={() => { void unwant(task.id).then(() => rpc.agents.cancelInstall(task.id)).catch((error: unknown) => update({ ...task, error: messageForUser(error) })) }} />)}
    </div>,
  } : over ? null : undefined)

  const want = async (ids: readonly AgentProviderId[]) => {
    await fetchAppSettingValue('agentInstalls') // may not be read yet this early; the write below adds to it
    await write((current) => [...new Set([...current, ...ids])])
    for (const task of tasks) if (task.state === 'failed' && ids.includes(task.id)) void run(task.id)
  }
  useEffect(() => {
    setAgentInstaller(want)
    return () => setAgentInstaller(null)
  })
  return null
}

function InstallTaskRow({ task, name, onRetry, onCancel }: { task: InstallTask; name: string; onRetry: () => void; onCancel: () => void }) {
  const { t } = useTranslation('main')
  const progress = useAgentInstallProgress(task.id, task.state === 'installing')
  return (
    <div className="first-run-install-task">
      <div className="first-run-install-task-heading">
        <span>{name}</span>
        {task.state === 'failed' ? <Button size="sm" variant="ghost" onClick={onRetry}>{t('firstRun.retry')}</Button> : null}
      </div>
      {task.state === 'installing' ? <InstallProgressRow progress={progress} onCancel={onCancel} label={task.local && installReason(t, name, task.id, task.local)} /> : null}
      {task.error ? <p className="ta-onb-error" role="alert">{task.error}</p> : null}
    </div>
  )
}

/** The card's line while Gugu installs its own copy: why the one here was not used. */
function installReason(t: TFunction<'main'>, name: string, id: string, local: LocalCopy): string {
  if (local.kind === 'outdated') return t('firstRun.installLocalOutdated', { command: id, version: local.version })
  if (local.kind === 'broken') return t('firstRun.installLocalBroken', { command: id })
  return t('firstRun.installLocalMissing', { name })
}
