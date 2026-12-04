import { app } from 'electron'
import { log } from '@main/lib/logger'
import { agentStatusWriter } from '@main/core/agent-status/agent-status-writer'
import { sessionBootTasks } from './core/boot-tasks'
import { takeLastExit } from '../../foundation/lib/exit-reason'
import { reconcileSurvivorsWithPresence } from '@main/core/agent-hooks/presence-interrupt'
import { closeInterruptedRunIntervals } from '@main/core/usage/run-interval-recorder'
import { claimDataDir, dataDirHeldByAnotherHost } from '@main/core/data-dir-occupancy'
import { claimInterruptedDispatches } from '@main/core/sessions/sendMessage'
import { claimInterruptedDeferredMessages } from '@main/core/sessions/session-deferred-messages'
import { commitLeftRunningTurns } from '@main/core/sessions/session-journal'
import { listTmuxSessionNames } from '@main/core/pty/tmux-session-name'
import { LocalExecutionContext } from '@main/core/execution-context/local-execution-context'
import { sweepArchivedSessionDisplays } from '@main/core/session-timeline/archived-display-sweep'

export async function recoverInterruptedSessionHostWork() {
  // @@@5080 A live host may still own work in this directory; only sweep an unoccupied directory.
  // A second live host can make ordinary running rows look like leftovers. Cleaning them before checking shared-directory occupancy can irreversibly stop real work.
  const dataDir = app.getPath('userData')
  const occupancy = dataDirHeldByAnotherHost(dataDir)
  // Terminal records to read once at boot; the persisted facts are read here, before the sweep settles their status.
  let updateInterrupted: string[] = []
  let lastExit: ReturnType<typeof takeLastExit> = { reason: 'unclean', at: null }
  let presenceReconciliation = Promise.resolve()
  // Publish our PID before sweeping so subsequent startups can see us.
  // Ignore our own lease when deciding occupancy. Publishing first narrows the simultaneous-start race to the lease write instead of the entire sweep.
  claimDataDir(dataDir)
  if (occupancy.held) {
    log.warn(
      `[session-host] 这份数据目录正被另一个活着的宿主(pid ${occupancy.byPid})使用 —— `
        + '跳过开机收残,以免把它正在跑的会话判成停止、正在发的消息判成失败。'
        + '两个宿主要同时跑就各配各的 GUGU_TASK_HOST_USER_DATA。'
    )
    return { updateInterrupted, lastExit, presenceReconciliation }
  }
  // Close interrupted usage intervals at the prior host's last heartbeat, under the same occupancy gate as session recovery.
  sessionBootTasks.runSync('run-interval-sweep', '', closeInterruptedRunIntervals)
  // If the tmux listing fails, keep the persisted status rather than assume every session died.
  const tmuxSessionNames = await listTmuxSessionNames(new LocalExecutionContext()).catch((error: unknown) => {
    log.error('[session-host] 无法读取 tmux 会话清单，保留原会话状态', { error: String(error) })
    return null
  })
  if (tmuxSessionNames !== null) {
    lastExit = takeLastExit(dataDir)
    updateInterrupted = await sessionBootTasks.run('status-sweep', '', () => agentStatusWriter.settleAfterRestart(tmuxSessionNames, lastExit.reason)) ?? []
    // Save the prior host's streamed but unfinished turns as stopped before opening sessions.
    await sessionBootTasks.run('running-turn-sweep', '', commitLeftRunningTurns)
    presenceReconciliation = reconcileSurvivorsWithPresence(tmuxSessionNames)
  }
  // Settle interrupted dispatches before readers can see them; their outcomes are unknown.
  // An unknown dispatch outcome is terminal. Replaying it could send the message twice.
  sessionBootTasks.runSync('dispatch-sweep', '', claimInterruptedDispatches)
  sessionBootTasks.runSync('deferred-sweep', '', claimInterruptedDeferredMessages)
  // Archived sessions keep no display; this host owns the directory, so drop what earlier archives left behind.
  void sessionBootTasks.run('archived-display-sweep', '', sweepArchivedSessionDisplays)
  return { updateInterrupted, lastExit, presenceReconciliation }
}
