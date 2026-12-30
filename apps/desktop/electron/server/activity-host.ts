import { atomicWriteText, oneWriterAtATime } from '@gugu/core/local/state/paths'
import { createLogger } from '../lib/logger'
import { stopOnLostLock } from '../process-exit'
import { EXIT_CONFIG, isSingleServerRun } from './server-exit'
import type * as ServerStartup from './server-startup'
import { launcherFact } from '../../shared/launcher-facts'

export function createServerActivityHost({
  activityFile, stopping, loadEmdashBridge, reap, markServerReady, ownsHomeLock,
}: {
  activityFile: string
  stopping: () => boolean
  loadEmdashBridge: () => Pick<typeof import('../sessionpage/emdash-main-bridge'),
    'onSessionpageAuthorizationActivityChange' | 'sessionpageBootFailures' | 'sessionpageVersionSwitchActivity'> | null
  reap: (label: string) => void
  markServerReady: typeof ServerStartup.markServerReady
  ownsHomeLock: typeof ServerStartup.ownsHomeLock
}) {
  // Already shipped watchdogs still read this PID-bound version and start time during the transition.
  const activityStartedAt = Date.now()
  let activityStopped = false
  /** What the next write puts down. While one write is slow, later reports only replace this, so at most one waits. */
  let unwritten: string | undefined
  const reportActivity = (): void => {
    if (activityStopped || stopping()) return
    stopOnLostLock({
      singleRun: isSingleServerRun,
      ownsHomeLock: () => ownsHomeLock(process.env.GUGU_SERVER_HOME!),
      logger: createLogger('server'), reap,
      exit: code => process.exit(code), exitCode: EXIT_CONFIG,
    })
    const activity = loadEmdashBridge()?.sessionpageVersionSwitchActivity()
    const waiting = unwritten !== undefined
    unwritten = JSON.stringify({
      busy: activity?.busy ?? false,
      busyAgents: activity?.busyAgents,
      bootFailures: loadEmdashBridge()?.sessionpageBootFailures(),
      at: Date.now(), version: launcherFact('GUGU_TASK_HOST_VERSION'),
      pid: process.pid, startedAt: activityStartedAt,
    })
    if (waiting) return
    void oneWriterAtATime(activityFile, async () => {
      const text = unwritten!
      unwritten = undefined
      if (activityStopped) return // A report still waiting when reporting stops is not written.
      await atomicWriteText(activityFile, text)
      if (isSingleServerRun()) markServerReady(process.env.GUGU_SERVER_HOME!)
    }).catch(error => createLogger('server').warn({ err: error }, '忙闲写不进去'))
  }
  let unsubscribeActivity: (() => void) | undefined
  let activityTimer: ReturnType<typeof setInterval> | undefined
  const stop = () => {
    activityStopped = true
    if (activityTimer) clearInterval(activityTimer)
    activityTimer = undefined
    unsubscribeActivity?.(); unsubscribeActivity = undefined
  }
  const start = () => {
    if (stopping() || activityTimer) return
    activityStopped = false
    unsubscribeActivity = loadEmdashBridge()?.onSessionpageAuthorizationActivityChange(reportActivity)
    activityTimer = setInterval(reportActivity, 10_000)
    activityTimer.unref()
    reportActivity()
  }
  return { start, stop }
}
