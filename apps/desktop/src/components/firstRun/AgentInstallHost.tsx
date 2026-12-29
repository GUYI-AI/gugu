import { messageForUser } from '@/lib/userFacingError';
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import type { AgentProviderId } from '@gugu/session-plugins/agents'
import { useAgentInstallationStatuses, useAgentInstallProgress } from '@renderer/lib/stores/use-agent-installation-statuses'
import { InstallProgressTrack } from '@renderer/features/settings/agents-page/InstallProgressRow'
import { installProgressLine } from '@renderer/features/settings/agents-page/install-progress-line'
import { getAgentInstallErrorPresentation } from '@renderer/features/settings/agents-page/agent-install'
import { useSessionMessages } from '@renderer/localization/use-session-messages'
import { rpc } from '@renderer/lib/ipc'
import { resolveActiveInstallation } from '@shared/core/agents/agent-payload'
import { Button } from '../ui/Button'
import { Download } from '@/lib/icons'
import { useNotice } from '@/lib/notices'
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
    const fail = (error: string) => update({ id, state: 'failed', local, error })
    try {
      update({ id, state: 'checking' })
      local = await readLocalCopy(id)
      // A usable copy here stays the one in use: nothing is written, the selection stays auto, as Settings stores for a
      // local copy that is first on PATH. Anything else gets Gugu's own copy, without asking.
      if (local.kind === 'usable') return await ready(id)
      update({ id, state: 'installing', local })
      const result = await installation.installAsync({ id, method: 'mise' })
      if (!result.success) {
        // Cancel took it off the record first; a quit that stops the install leaves it there for the next start.
        if (result.error.type === 'cancelled') return end(id)
        return fail(getAgentInstallErrorPresentation(result.error, { translate }).message)
      }
      const status = await rpc.agents.getAgentInstallationStatus(id)
      // Installing does not choose a copy: Gugu's has to be the one that runs. A program the person named keeps running.
      const copy = status && resolveActiveInstallation(status.installations, status.used)
      return copy?.provenance.ours && copy.status === 'available' ? await ready(id) : fail(t('firstRun.harnessVerifyFailed'))
    } catch (error) {
      fail(messageForUser(error))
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
    // One failed install is enough: it waits for a person, the others go on by themselves.
    ...(tasks.some((task) => task.state === 'failed') ? { tier: 'error' as const } : { icon: <Download size={16} /> }),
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
  const { translate } = useSessionMessages()
  const installing = task.state === 'installing'
  const progress = useAgentInstallProgress(task.id, installing)
  const line = installProgressLine(progress, translate)
  return (
    <div className="first-run-install-task">
      <div className="first-run-install-task-heading">
        <span>{name}</span>
        {task.state === 'failed' ? <Button size="sm" variant="ghost" onClick={onRetry}>{t('firstRun.retry')}</Button>
          : installing ? <CancelInstall onCancel={onCancel} /> : null}
      </div>
      {installing && task.local ? <p className="first-run-install-task-line" data-testid="install-progress-heading">{installReason(t, name, task.id, task.local)}</p> : null}
      {/* A failed task makes the whole card the alert; a Cancel that did not go through speaks for itself. */}
      {task.error ? <p className="first-run-install-task-line" role={task.state === 'failed' ? undefined : 'alert'}>{task.error}</p> : null}
      {task.state === 'failed' ? null : <InstallProgressTrack ratio={line?.ratio} compact className="first-run-install-task-bar mt-2 h-1" />}
      {/* How far the download is: a bar alone cannot tell a slow one from one that has stopped. */}
      {installing && line?.detail ? <p className="first-run-install-task-line" data-testid="install-progress-detail">{line.detail}</p> : null}
    </div>
  )
}

/** Up only while installing, so a retry's Cancel can be pressed again. One press: the stop is a round trip. */
function CancelInstall({ onCancel }: { onCancel: () => void }) {
  const { translate } = useSessionMessages()
  const [pressed, setPressed] = useState(false)
  return <Button size="sm" variant="ghost" disabled={pressed} onClick={() => { setPressed(true); onCancel() }}>{translate('agentsPage.installCancel')}</Button>
}

/** The card's line while Gugu installs its own copy: why the one here was not used. */
function installReason(t: TFunction<'main'>, name: string, id: string, local: LocalCopy): string {
  if (local.kind === 'outdated') return t('firstRun.installLocalOutdated', { command: id, version: local.version })
  if (local.kind === 'broken') return t('firstRun.installLocalBroken', { command: id })
  return t('firstRun.installLocalMissing', { name })
}
