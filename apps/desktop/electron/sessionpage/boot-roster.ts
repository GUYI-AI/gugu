import { createLogger } from '../lib/logger'
import {
  cacheString,
  registerExistingSessionpageAgents,
  SESSION_CACHE_KEY,
  unregisterForeignSessionpageAgents,
} from './emdash-agent-provisioning'
import type { createSessionInboxHost } from './inbox-host'

interface SessionBootRosterDeps {
  emdash: Pick<typeof import('./emdash-main-bridge'), 'sessionBootTasks'>
  emdashBoot: Promise<void>
  bootOwnerWithin: (ms: number) => Promise<string | null>
  publish: (rehydration: Promise<void>) => void
  kickInboxForAgent: ReturnType<typeof createSessionInboxHost>['kickInboxForAgent']
  log: Pick<Console, 'log' | 'warn'>
}

export function startSessionBootRoster(deps: SessionBootRosterDeps): void {
  const { emdash, emdashBoot, bootOwnerWithin, publish, kickInboxForAgent, log } = deps
  // 开机重注册读名册,而名册的键名是 boot 里那段名字迁移改的(embedded-boot.ts runSessionNamingOnce):
  // 先读就读到旧键,一条也登记不上,冷会话从此唤不醒。所以和下面的收残一样排在 boot 之后。
  // 路由等的就是这份 promise(waitUntilReady),它在 boot 开始的这一刻就换上,boot 期间的投递等着,
  // ❌ 掉到原生引擎去 spawn。
  // #4277/#5025 重注册**不等**归属:真问一次归属要等渲染进程就绪(真机实测约 2.7s),让路由多等那 2.7s
  // 不值。所以先按老行为全注册,再在归属定下来之后把别家的行摘掉(见下)。
  const sessionpageAgentRehydration = emdashBoot.then(() =>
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
  void sessionpageAgentRehydration.catch(() => undefined)
  // 补偿:归属一确定就把明确属于别的账号的行摘掉。不挂在路由的关键路径上。
  void sessionpageAgentRehydration
    .then(() => bootOwnerWithin(60_000))
    .then((ownerUserId) => (ownerUserId ? unregisterForeignSessionpageAgents(process.env, ownerUserId, emdash.sessionBootTasks) : 0))
    .then((released) => {
      if (released > 0)
        createLogger('sessionpage/boot').info(
          { foreignRows: released },
          '#5025 归属已确定,已确认别家账号的行不占本机投递路由',
        )
    })
    .catch((err) => {
      createLogger('sessionpage/boot').warn(
        { err: (err as Error).message },
        '#5025 摘除其他账号的任务页绑定失败(下次开机重试)',
      )
    })
  // S2b:没有本机投递 sweep 了 —— 聊天消息的耐久层在云端(消息本体+游标)。
  // 触发④(开机扫):persisted owner 重注册完成后,对本机 roster 逐 agent 读游标差,兜住离线期与 realtime 掉线。
  void sessionpageAgentRehydration
    .then(async () => {
      const { listAgents } = await import('@gugu/core/local/state/agents')
      const { agentsForOwner } = await import('@gugu/core/local/state/agentOwner')
      // #4277 只扫当前账号(与老行)的 agent —— 别家的行这个账号拉不到,只会扫出一行 400。
      const roster = agentsForOwner(await listAgents(process.env), await bootOwnerWithin(60_000))
      for (const agent of roster) {
        const taskId = cacheString(agent.cache, SESSION_CACHE_KEY) ?? ''
        if (agent.gugu_user_id) emdash.sessionBootTasks.runSync('inbox-wake', taskId, () => kickInboxForAgent(agent.gugu_user_id, 'boot-scan', taskId))
      }
    })
    .catch((err) => createLogger('agent-inbox').warn({ err: (err as Error).message }, 'boot scan skipped'))
}
