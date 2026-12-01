import { app } from 'electron'
import { join } from 'path'
import { createLogger } from '../lib/logger'
import { supabase } from '../supabase'
import { createServerActivityHost } from './activity-host'
import { startServerUsageSync } from './usage-sync'
import type { ServerAuthProvider } from './server-auth'

type ServerSessionBridge = typeof import('../sessionpage/emdash-main-bridge')

interface DesktopServerBootDeps {
  sessionHostBoot: Promise<void> | undefined
  readonly serverAuth: ServerAuthProvider | null
  localDeviceId: () => Promise<string | null>
  loadEmdashBridge: () => ServerSessionBridge | null
  stopping: () => boolean
  reap: (label: string) => void
  bindActivity: (activity: ReturnType<typeof createServerActivityHost>) => void
}

export async function startDesktopServerRuntime(deps: DesktopServerBootDeps): Promise<void> {
  const { sessionHostBoot, localDeviceId, loadEmdashBridge, stopping, reap, bindActivity } = deps
  // 心跳 = 这个账号进程真的起来了(守护进程据此判新版本站稳):后端没起完、或起不来,❌ 先报心跳。
  if (!sessionHostBoot) throw new Error('Session backend boot was not started')
  await sessionHostBoot
  createLogger('server').info({ userData: app.getPath('userData'), signedInAs: deps.serverAuth?.signedInUserId() ?? null }, '咕咕 server 已启动')
  const usageLog = createLogger('server/usage-sync')
  app.once('will-quit', startServerUsageSync({
    userData: app.getPath('userData'),
    identity: async () => {
      const { serverAuth } = deps
      const auth = await serverAuth?.getAuth()
      const deviceId = await localDeviceId()
      const reason = !auth?.userId ? 'signed-out'
        : auth.userId !== process.env.GUGU_SERVER_ACCOUNT ? 'account-mismatch'
          : !deviceId ? 'device-unavailable' : null
      if (reason) { usageLog.info({ reason }, 'Usage sync deferred'); return null }
      return { userId: auth!.userId, deviceId: deviceId! }
    },
    snapshot: request => {
      const bridge = loadEmdashBridge()
      if (!bridge) throw new Error('Session backend unavailable for usage sync')
      return bridge.emdashRpcRouter.usage.localDaily(request)
    },
    client: supabase.schema('public'),
    report: (result, error) => error
      ? usageLog.warn({ reason: error instanceof Error ? error.name : 'unknown' }, 'Usage sync failed; next scheduled run will retry')
      : usageLog.info({ result }, 'Usage sync completed'),
  }))
  loadEmdashBridge()?.startSessionpageSearchBackfill(createLogger('search/backfill'))
  // Status and legacy readers retain this activity projection; the updater reads live session activity directly.
  // tmux 里的终端会话不随账号进程重启断,不拦换版(busyForVersionSwitch)。
  const activityFile = join(app.getPath('userData'), 'activity.json')
  const { markServerReady, ownsHomeLock } = await import('./server-startup')
  const activity = createServerActivityHost({
    activityFile, stopping, loadEmdashBridge, reap, markServerReady, ownsHomeLock,
  })
  bindActivity(activity)
  activity.start()
}
