import { createLogger } from '../lib/logger'
import {
  cacheString,
  registerExistingSessionpageAgents,
  SESSION_CACHE_KEY,
  unregisterForeignSessionpageAgents,
} from './emdash-agent-provisioning'
import type { createSessionInboxHost } from './inbox-host'
import { settleSessionOwners } from './session-owner-settle'

export function startSessionBootRoster({ emdash, emdashBoot, bootOwnerWithin, publish, kickInboxForAgent, log }: {
  emdash: Pick<typeof import('./emdash-main-bridge'), 'sessionBootTasks'>
  emdashBoot: Promise<void>
  bootOwnerWithin: (ms: number) => Promise<string | null>
  publish: (rehydration: Promise<void>) => void
  kickInboxForAgent: ReturnType<typeof createSessionInboxHost>['kickInboxForAgent']
  log: Pick<Console, 'log' | 'warn'>
}): void {
  // Wait for roster key migration before registration. Publish this promise now so boot deliveries wait.
  // #4277/#5025 Registration precedes owner lookup; foreign rows are removed once ownership is known.
  // Register after name migration or legacy roster keys leave cold sessions unwakeable. #4277/#5025 Owner lookup waited ~2.7 s for renderer readiness, so remove foreign rows after routing can proceed.
  // Sessions are settled to their own accounts before any binding is registered (session-owner-settle.ts).
  const sessionpageAgentRehydration = emdashBoot.then(() => settleSessionOwners(process.env)).then(() =>
    registerExistingSessionpageAgents(process.env, { ownerUserId: null, bootTasks: emdash.sessionBootTasks })
      .then((n) => {
        if (n > 0) log.log(`[sessionpage] re-registered ${n} persisted session-page agent binding(s)`)
      })
      .catch((err) => {
        log.warn(`[sessionpage] session-page agent re-registration failed: ${(err as Error).message}`)
        throw err
      }),
  )
  publish(sessionpageAgentRehydration)
  void sessionpageAgentRehydration.then(async () => {
    const ownerUserId = await bootOwnerWithin(60_000)
    if (!ownerUserId) return
    const released = await unregisterForeignSessionpageAgents(process.env, ownerUserId, emdash.sessionBootTasks)
    if (released > 0) createLogger('sessionpage/boot').info(
      { foreignRows: released },
      '#5025 归属已确定,已确认别家账号的行不占本机投递路由',
    )
  }).catch(err => createLogger('sessionpage/boot').warn(
    { err: (err as Error).message },
    '#5025 摘除其他账号的任务页绑定失败(下次开机重试)',
  ))
  // The cloud owns the message and cursor. Replaying the gap covers both offline periods and missed realtime events.
  // Sweep cloud inbox cursors once the persisted local roster is registered.
  void sessionpageAgentRehydration
    .then(async () => {
      const { listAgents } = await import('@gugu/core/local/state/agents')
      const { agentsForOwner } = await import('@gugu/core/local/state/agentOwner')
      const roster = agentsForOwner(await listAgents(process.env), await bootOwnerWithin(60_000))
      for (const agent of roster) {
        const taskId = cacheString(agent.cache, SESSION_CACHE_KEY)
        if (agent.gugu_user_id) emdash.sessionBootTasks.runSync('inbox-wake', taskId, () => kickInboxForAgent(agent.gugu_user_id, 'boot-scan', taskId))
      }
    })
    .catch((err) => createLogger('agent-inbox').warn({ err: (err as Error).message }, 'boot scan skipped'))
}
