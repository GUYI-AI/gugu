import { writeFileSync } from 'node:fs'
import { createLogger } from '../lib/logger'
import { stopOnLostLock } from '../process-exit'
import { EXIT_CONFIG, isSingleServerRun } from './server-exit'
import type * as ServerStartup from './server-startup'

type SessionActivityBridge = Pick<typeof import('../sessionpage/emdash-main-bridge'),
  'onSessionpageAuthorizationActivityChange' | 'sessionpageBootFailures' | 'sessionpageVersionSwitchActivity'>

export function createServerActivityHost({
  activityFile, stopping, loadEmdashBridge, reap, markServerReady, ownsHomeLock,
}: {
  activityFile: string
  stopping: () => boolean
  loadEmdashBridge: () => SessionActivityBridge | null
  reap: (label: string) => void
  markServerReady: typeof ServerStartup.markServerReady
  ownsHomeLock: typeof ServerStartup.ownsHomeLock
}) {
  // Already shipped watchdogs still read this PID-bound version and start time during the transition.
  const activityStartedAt = Date.now()
  let activityStopped = false
  const reportActivity = (): void => {
    if (activityStopped || stopping()) return
    stopOnLostLock({
      singleRun: isSingleServerRun,
      ownsHomeLock: () => ownsHomeLock(process.env.GUGU_SERVER_HOME!),
      logger: createLogger('server'),
      reap,
      exit: (code) => process.exit(code),
      exitCode: EXIT_CONFIG,
    })
    const activity = loadEmdashBridge()?.sessionpageVersionSwitchActivity?.()
    try {
      writeFileSync(activityFile, JSON.stringify({
        busy: activity?.busy ?? false,
        busyAgents: activity?.busyAgents,
        bootFailures: loadEmdashBridge()?.sessionpageBootFailures(),
        at: Date.now(),
        version: process.env.GUGU_TASK_HOST_VERSION ?? null,
        pid: process.pid,
        startedAt: activityStartedAt,
      }))
      if (isSingleServerRun()) markServerReady(process.env.GUGU_SERVER_HOME!)
    } catch (error) {
      createLogger('server').warn({ err: error }, '忙闲写不进去')
    }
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
    unsubscribeActivity = loadEmdashBridge()?.onSessionpageAuthorizationActivityChange?.(reportActivity)
    activityTimer = setInterval(reportActivity, 10_000)
    activityTimer.unref()
    reportActivity()
  }
  return { start, stop }
}
