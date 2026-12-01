import { listAgents } from '@gugu/core'
import { createLogger } from '../lib/logger'
import { createHostResumeHandler } from './host-resume'
export { installNativeSleepActivity } from './host-resume'

type SleepRecordBridge = Pick<typeof import('../sessionpage/emdash-main-bridge'), 'recordConfirmedDeviceSleep'>

export function createDesktopSleepRecorder(loadEmdashBridge: () => SleepRecordBridge | null) {
  return (sleep: Parameters<SleepRecordBridge['recordConfirmedDeviceSleep']>[0]): void => {
    try { loadEmdashBridge()?.recordConfirmedDeviceSleep(sleep) } catch (error) {
      createLogger('host-resume').error({ error }, 'confirmed sleep could not be recorded')
    }
  }
}

export function createAccountResumeHandler(deps: {
  kickInbox: (agentUserId: string, trigger: string) => void
  agentsWithInbox: (agentUserIds: string[]) => Promise<string[]>
  reconnect: () => Promise<void>
  reconcile: () => Promise<void>
  notifyCommands: () => void
}) {
  const log = createLogger('host-resume')
  return createHostResumeHandler({
    ...deps,
    pullUnread: async () => {
      const roster = (await listAgents()).flatMap(agent => agent.gugu_user_id ? [agent.gugu_user_id] : [])
      for (const agentUserId of await deps.agentsWithInbox(roster)) deps.kickInbox(agentUserId, 'host-resume')
    },
    observed: source => log.info({ source, pid: process.pid }, 'retained account resumed'),
    failed: (operation, err) => log.error({ operation, err }, 'resume reconciliation failed'),
  })
}

export function installNativeResumeSource(
  power: { on: (event: 'resume', callback: () => void) => unknown },
  foreground: () => void,
  resume: (source: string) => void,
): void {
  power.on('resume', () => { foreground(); resume('native-power') })
}
