import { app } from 'electron'
import { join } from 'path'
import { getSupabaseAnonKey, getSupabaseUrl } from '@gugu/core/cloud/config'
import { SERVER_LOGIN_ACTION } from '@gugu/core/cloud/remoteTunnel'
import { createLogger } from '../lib/logger'
import { supabase } from '../supabase'
import { createServerActivityHost } from './activity-host'
import { startServerUsageSync } from './usage-sync'
import { createServerAuthProvider, type ServerAuthProvider } from './server-auth'
import { killAccountTmuxServer } from './server-layout'

interface DesktopServerBootDeps {
  sessionHostBoot: Promise<void> | undefined
  readonly serverAuth: ServerAuthProvider | null
  localDeviceId: () => Promise<string | null>
  loadEmdashBridge: () => typeof import('../sessionpage/emdash-main-bridge') | null
  stopping: () => boolean
  reap: (label: string) => void
  bindActivity: (activity: ReturnType<typeof createServerActivityHost>) => void
}

export async function startDesktopServerRuntime(deps: DesktopServerBootDeps): Promise<void> {
  const { sessionHostBoot, localDeviceId, loadEmdashBridge, stopping, reap, bindActivity } = deps
  // The updater relies on readiness after the Session backend starts.
  if (!sessionHostBoot) throw new Error('Session backend boot was not started')
  await sessionHostBoot
  createLogger('server').info({ userData: app.getPath('userData'), signedInAs: deps.serverAuth?.signedInUserId() ?? null }, '咕咕 server 已启动')
  const usageLog = createLogger('server/usage-sync')
  app.once('will-quit', startServerUsageSync({
    userData: app.getPath('userData'),
    identity: async () => {
      const userId = (await deps.serverAuth?.getAuth())?.userId
      const deviceId = await localDeviceId()
      const account = process.env.GUGU_SERVER_ACCOUNT
      if (userId && userId === account && deviceId) return { userId, deviceId }
      const reason = !userId ? 'signed-out' : userId !== account ? 'account-mismatch' : 'device-unavailable'
      usageLog.info({ reason }, 'Usage sync deferred')
      return null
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
  // Older status readers still use this projection. The updater reads live activity; tmux survives account restart and does not block version switches.
  const activityFile = join(app.getPath('userData'), 'activity.json')
  const { markServerReady, ownsHomeLock } = await import('./server-startup')
  const activity = createServerActivityHost({ activityFile, stopping, loadEmdashBridge, reap, markServerReady, ownsHomeLock })
  bindActivity(activity)
  activity.start()
}

function stopServerAccount(): void {
  // Windows process.kill terminates immediately and skips the server's sign-out cleanup.
  if (process.platform === 'win32' && process.listenerCount('SIGTERM')) process.emit('SIGTERM')
  else process.kill(process.pid, 'SIGTERM')
}

// #6264 Stop the removed account and its own tmux server; leave other accounts running.
export function serverDeviceRemovedHandler(auth: ServerAuthProvider): (message: string) => void {
  return (message) => {
    createLogger('server/auth').warn({ message }, '这台机器已被账号主人从「设置 → 设备」移除,退出这个账号的登录')
    void auth.revokeAndSignOut()
      // Device removal also ends this account's tmux agents and terminals. Signing out alone would leave them running in the background.
      .finally(() => killAccountTmuxServer(process.env))
      .finally(() => { setTimeout(stopServerAccount, 500) })
  }
}

export function createDesktopServerAuth(invalidateProjection: () => void): ServerAuthProvider {
  return createServerAuthProvider({
    supabaseUrl: getSupabaseUrl(), anonKey: getSupabaseAnonKey(),
    onAuthExpired: (message) => {
      invalidateProjection()
      createLogger('server/auth').error({ message }, `登录已失效,需要重新登录:${SERVER_LOGIN_ACTION}`)
      // Once this account's auth is gone, the supervisor leaves it stopped until the user signs in again.
      setTimeout(stopServerAccount, 1_000)
    },
  })
}
