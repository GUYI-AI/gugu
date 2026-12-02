import { app, session as electronSession } from 'electron'
import { eq } from 'drizzle-orm'
import { withDatabaseActivity } from '@main/db/maintenance-activity'
import { setHostIpc, type HostIpc } from '@main/lib/host-ipc'
import { setWorkspaceRestorer } from '@main/core/projects/utils'
import { workspaceBootstrapService } from './core/workspaces/workspace-bootstrap-service'
import { clearAgentAuthExpired, markAgentAuthExpired } from '@main/core/agent-config/runtime-process/host'
import type { AuthExpiryWriter } from '@main/core/agent-config/auth-expiry-from-turns'
import { agentHookService } from '@main/core/agent-hooks/agent-hook-service'
import { setAcpRuntimePorts } from '@main/core/acp/runtime-process/host'
import { revertPointStartedAt } from '@main/core/session-timeline/service'
import { setSubscriptionMigrationPreparation } from '@main/core/agents/harness-connections'
import { prepareSubscriptionMigration } from './core/sessions/subscription-migration'
import { setAgentScheduleDelivery } from './core/automations/actions/deliverToAgent'
import { messageSessionDeliveryFrom } from '@main/core/sessions/session-orchestration'
import { setProgramSurfaceBridge } from './core/extensions/extension-program-surface'
import { answerCall, registerExtensionBridge, stopPageWatches } from '@main/core/extensions/extension-bridge'
import { releaseSubscriptionsOf } from '@main/core/session-timeline/controller'
import { releasePlacementsOf } from '@main/core/sessions/first-turn-placement'
import { captureAgentHomeUpgradeProfile } from './core/extensions/first-run-record'
import { migrateAppInstallDirectory } from './migrations/app-install-directory'
import { firstRunAtBoot } from './core/extensions/first-run-apps'
import { installClearDataPolyfill } from '@main/app/session-clear-data-polyfill'
import { registerWebviewAttachPolicy } from '@main/app/webview-policy'
import { setupPreviewProtocol } from '@main/core/files/preview-protocol'
import { setSessionAcpSessionStopper } from '@main/core/sessions/session-workspace-manager'
import { db } from '@main/db/client'
import { sessions } from '@main/db/schema'
import { sessionLife } from '@main/core/sessions/session-life'
import { installExtensionBridgeRelay } from '@main/core/extensions/extension-bridge-relay'
import { guguNodeTarget, installGuguNode } from './core/pty/gugu-node'
import { log } from '@main/lib/logger'

export type SessionHostBootOptions = {
  hostIpc: HostIpc
  /** 只有 Electron 窗口宿主为 true:<webview> 准入、扩展桥、内置浏览器分区。无头宿主 false。 */
  browserFeatures: boolean
}

/**
 * ELECTRON-28 API GAP SHIM. The session backend's browser-webcontents-registry calls `Session.clearData(...)` — an
 * API added in Electron 37. On the host's Electron 28 it is `undefined`, so the in-app browser's "clear
 * browsing data" path would throw at runtime. We feature-detect it once and, if absent, install a
 * best-effort polyfill on the Session PROTOTYPE mapping `clearData` onto the Electron-28 primitives
 * `clearStorageData` + `clearCache`.
 *
 * ADDITIVE + app-global-safe: Electron 28 genuinely lacks `clearData`, and the host never calls it, so
 * adding the method to the shared prototype can only enable the session backend's path — it cannot change host
 * behavior. Shims RUNTIME behavior WITHOUT editing the calling site (the typecheck side is handled by
 * emdash-ambient.d.ts). The one accepted degradation is LOUD.
 */
function installSessionClearDataShim(): void {
  if (installClearDataPolyfill(electronSession.defaultSession)) {
    log.warn(
      '[sessionpage] Session.clearData absent (Electron < 37) — installed best-effort polyfill ' +
        '(clearStorageData + clearCache). The in-app browser data-clear degrades gracefully; some ' +
        'site-data types may be over/under-cleared until the host upgrades Electron.',
    )
  }
}

export function prepareSessionHost(options: SessionHostBootOptions, HEADLESS_SERVER: boolean) {
  options = { ...options, hostIpc: withDatabaseActivity(options.hostIpc) }
  setHostIpc(options.hostIpc)
  setWorkspaceRestorer((projectId, workspaceId) =>
    workspaceBootstrapService.ensureWorkspaceSetupForWorkspace(projectId, workspaceId)
  )
  const authExpiryWriter: AuthExpiryWriter = {
    mark: markAgentAuthExpired,
    clear: clearAgentAuthExpired,
    log: (message, detail) => log.warn(message, detail),
  }
  agentHookService.setAuthExpiryWriter(authExpiryWriter)
  setAcpRuntimePorts({ authExpiryWriter, revertBoundary: revertPointStartedAt })
  setSubscriptionMigrationPreparation(prepareSubscriptionMigration)
  setAgentScheduleDelivery(messageSessionDeliveryFrom)
  setProgramSurfaceBridge({ answerCall, stopPageWatches })
  // 经网络连进来的线(别的电脑、手机)开的时间线 / 会话列表订阅,线断了一并拆:寿命跟着连接走,❌ 另设保活。
  options.hostIpc.onConnectionClosed?.(releaseSubscriptionsOf)
  // #2558 一条线断了,它正在放的首轮附件不会再放完:那几句照已放好的发出,❌ 一直等。
  options.hostIpc.onConnectionClosed?.(releasePlacementsOf)
  const { ipcMain } = options.hostIpc
  const { browserFeatures } = options
  const migrateAgentHomes = browserFeatures || HEADLESS_SERVER
  const priorProfile = migrateAgentHomes && captureAgentHomeUpgradeProfile(app.getPath('userData'))
  // 首启默认组(161 10-15):这个 profile 是不是第一次启动,只有在任何东西建出 App 的记录目录之前才看得出来 —— 所以最先。
  // 只归桌面和咕咕 server(first-run-apps.ts `firstRunAtBoot`):网页版的无头宿主不记、不装。
  const firstRun = firstRunAtBoot(browserFeatures)
  firstRun.noteProfile(app.getPath('userData'))
  migrateAppInstallDirectory(app.getPath('userData'))
  // --- Electron-28 API gap shim FIRST — before any code path can touch a Session (index.ts:0). ---
  if (browserFeatures) installSessionClearDataShim()

  // --- Webview admission control (#2374). Idempotent: the host installs it as soon as it loads
  // this module (main.ts), because a policy that only exists once an optional boot succeeds would
  // turn deny-by-default into allow-by-default exactly when something has already gone wrong.
  // Repeated here so any caller of this entry gets it regardless of how it was reached.
  if (browserFeatures) registerWebviewAttachPolicy()

  // --- 网页预览的文件供给(#6156)。scheme 在宿主 main.ts 里早于 app ready 注册,handler 装在
  // 这儿,因为只有到这一步才拿得到工作区。无头宿主没有 protocol,所以跟着 browserFeatures 走。
  if (browserFeatures) setupPreviewProtocol()

  // --- The half of the bridge that ANSWERS (#2374). Every `window.gugu.*` call is an
  // `ipcRenderer.invoke` on this channel, so without this line the handler does not exist and
  // EVERY call fails with「No handler registered for 'gugu-ext:call'」—— which is exactly what
  // shipped: the function was defined and never called, so no extension could read a file, set
  // its title, or learn its own context. It went unnoticed because a surface that can draw its
  // own HTML still LOOKS fine, and the examples' empty states ("这个工作副本里没有 .sql 文件")
  // are the same words they print when every call fails. ❌ 别把「面画出来了」当成「桥通了」。
  if (browserFeatures) registerExtensionBridge()

  // @@@4467 任务结束的**第二条腿**:PTY 会话归 SessionMount 自己 destroyAll,ACP 会话活在 ACP worker 里,
  // 只认它自己的 stopSession —— 而平台令牌的结清正挂在那个 stop 上(runtime 停记录 → 通知宿主 release →
  // 删 0600 settings 文档 + 清续期定时器)。少这条腿,归档在用户眼里结束了,凭证还留在盘上。
  // 由组合根接线(与 setEmdashPlatform* 那批同形):session-main 的中心件不该静态引 ACP host 的模块级 scope。
  // ⚠️ worker 没起就什么都不做:那意味着一条 ACP 会话都不存在,把它叫醒等于收尾自己制造出要收的东西。
  setSessionAcpSessionStopper(async ({ sessionId }, mode) => {
    const [row] = await db
      .select({ runtime: sessions.runtime })
      .from(sessions)
      .where(eq(sessions.id, sessionId))
      .limit(1)
    // Archive already went through session-life (archiveOneLocked) before the workspace is torn down.
    if (row?.runtime !== 'acp' || mode === 'archive') return
    await sessionLife().interrupt(sessionId, { k: 'interrupt', reason: 'user-stop' })
  })

  // --- The half of the bridge that acts (#2374). Installed here rather than beside the attach
  // policy because it is not a gate: with it missing, an allowed action throws「host is not
  // installed」and the extension is told it failed. ❌ 别把它挪到能静默缺席的地方。
  if (browserFeatures) installExtensionBridgeRelay()

  // --- 咕咕自带的 Node 摆上 agent 的 PATH(gugu-node.ts):早于任何会话起来。装不上只少了这一样,响亮记一笔、不挡启动。
  try {
    const target = guguNodeTarget(process.env, process.execPath)
    installGuguNode(target)
    log.info('gugu-node installed', target)
  } catch (error) {
    log.warn('gugu-node could not be installed: agents here get no gugu-node to run scripts with', { error: String(error) })
  }
  return { ipcMain, firstRun, migrateAgentHomes, priorProfile, browserFeatures }
}
