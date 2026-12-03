import { messageForUser } from '@/lib/userFacingError';
import { useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import type { FirstRunHarness } from '@gugu/core/shared/firstRun'
import { useAgentInstallationStatuses, useAgentInstallProgress } from '@renderer/lib/stores/use-agent-installation-statuses'
import { InstallProgressRow } from '@renderer/features/settings/agents-page/InstallProgressRow'
import { getAgentInstallErrorPresentation } from '@renderer/features/settings/agents-page/agent-install'
import { useSessionMessages } from '@renderer/localization/use-session-messages'
import { rpc } from '@renderer/lib/ipc'
import { Button } from '../ui/Button'
import { useNotice } from '@/lib/notices'
import { FirstRunInstallContext } from './first-run-install-context'
import { readLocalCopy, type LocalCopy } from './local-copy'

/** `local`: what was found here; for any kind but `usable` Gugu installs its own copy and the row says why. */
type InstallTask = { id: FirstRunHarness; state: 'checking' | 'installing' | 'done' | 'failed'; local?: LocalCopy; error?: string }

/** 跨引导步骤和主界面常驻；页面切换不会取消安装，也不会丢掉失败后的重试入口。 */
export function FirstRunInstallProvider({ children, showNotification = true }: { children: ReactNode; showNotification?: boolean }) {
  const { t } = useTranslation('main')
  const { translate } = useSessionMessages()
  const installation = useAgentInstallationStatuses()
  const [sessions, setTasks] = useState<InstallTask[]>([])
  const [hidden, setHidden] = useState(false)
  const update = (session: InstallTask) => setTasks((current) => current.some((item) => item.id === session.id)
    ? current.map((item) => item.id === session.id ? session : item)
    : [...current, session])

  // 选 Agent 那页能退回再「继续」(规范:每页有上一步):已在装 / 装好的 ❌ 再排一次 —— 再排会撞上
  // 「已有安装在进行」报错。失败的照常能重试。
  const current = useRef(sessions)
  current.current = sessions
  const install = (id: FirstRunHarness, local: LocalCopy) => {
    update({ id, state: 'installing', local })
    void installation.installAsync({ id, method: 'mise' }).then((result) => {
        if (!result.success) {
          update({ id, state: 'failed', local, error: getAgentInstallErrorPresentation(result.error, { translate }).message })
          return
        }
        void rpc.agents.getAgentInstallationStatus(id).then((status) => {
          const managedReady = status?.used.kind === 'method' && status.used.method === 'mise'
            && status.installations.some((copy) => copy.provenance.ours && copy.provenance.kind === 'mise' && copy.status === 'available')
          update(managedReady
            ? { id, state: 'done', local }
            : { id, state: 'failed', local, error: t('firstRun.harnessVerifyFailed') })
        }).catch((error: unknown) => update({ id, state: 'failed', local, error: messageForUser(error) }))
    }).catch((error: unknown) => update({ id, state: 'failed', local, error: messageForUser(error) }))
  }
  // A usable copy here stays the one in use: nothing is written, the selection stays auto, as Settings stores for a
  // local copy that is first on PATH. Anything else gets Gugu's own copy, without asking.
  const start = (ids: FirstRunHarness[]) => {
    setHidden(false)
    for (const id of ids) {
      const known = current.current.find((session) => session.id === id)
      if (known && known.state !== 'failed') continue
      update({ id, state: 'checking' })
      void readLocalCopy(id).then((local) => local.kind === 'usable' ? update({ id, state: 'done', local }) : install(id, local))
        .catch((error: unknown) => update({ id, state: 'failed', error: messageForUser(error) }))
    }
  }

  useNotice('first-run-install', showNotification && sessions.length > 0 && !hidden ? {
    title: t('firstRun.backgroundInstall'), ongoing: true, onDismiss: () => setHidden(true),
    description: <div data-testid="first-run-install-notification">
      {sessions.map((session) => <InstallTaskRow key={session.id} session={session} onRetry={() => start([session.id])}
        onCancel={() => { void rpc.agents.cancelInstall(session.id).catch((error: unknown) => update({ ...session, error: messageForUser(error) })) }} />)}
    </div>,
  } : null)

  return <FirstRunInstallContext.Provider value={start}>{children}</FirstRunInstallContext.Provider>
}

function InstallTaskRow({ session, onRetry, onCancel }: { session: InstallTask; onRetry: () => void; onCancel: () => void }) {
  const { t } = useTranslation('main')
  const progress = useAgentInstallProgress(session.id, session.state === 'installing')
  return (
    <div className="first-run-install-task">
      <div className="first-run-install-task-heading">
        <span>{session.id === 'codex' ? 'Codex' : 'Claude'}</span>
        {session.state === 'done' ? <span>{t('firstRun.harnessInstalled')}</span> : null}
        {session.state === 'failed' ? <Button size="sm" variant="ghost" onClick={onRetry}>{t('firstRun.retry')}</Button> : null}
      </div>
      {session.state === 'installing' ? <InstallProgressRow progress={progress} onCancel={onCancel} label={session.local && installReason(t, session.id, session.local)} /> : null}
      {session.error ? <p className="ta-onb-error" role="alert">{session.error}</p> : null}
    </div>
  )
}

/** The card's line while Gugu installs its own copy: why the one here was not used. */
function installReason(t: TFunction<'main'>, id: FirstRunHarness, local: LocalCopy): string {
  const name = id === 'codex' ? 'Codex' : 'Claude'
  if (local.kind === 'outdated') return t('firstRun.installLocalOutdated', { command: id, version: local.version })
  if (local.kind === 'broken') return t('firstRun.installLocalBroken', { command: id })
  return t('firstRun.installLocalMissing', { name })
}
