import * as path from 'node:path'
import { createHash } from 'node:crypto'
import { app } from 'electron'
import { appKey } from '@shared/extensions/app-identity'
import type { ExtensionManifest, ExtensionMcpServerContribution } from '@shared/extensions/manifest'
import type { AppPicture } from '@shared/extensions/extension-check'
import { appAgentRoster, appLocalSessionAgent, runAppInstallForSession } from '../session-extension-services'
import { log } from '@main/lib/logger';
import { appSourcesRoot, appDataRoot, appsService } from './apps-root'
import { appProgramRegistry, stopAllAppPrograms, type AppPrograms } from './app-programs'
import { bundleContentDigest, ensureSessionSnapshot, pruneSessionSnapshots, sessionSnapshotDir } from './app-session-snapshot'
import { installAppBridgeRelay, requestAppInstallConsent, setAppHostWindowChannel as configureAppHostWindowChannel, type AppHostWindowChannel } from './app-bridge-relay'
import { pushAppStateToAllSurfaces, pushContextToAllSurfaces } from './app-bridge'
import { runAppAgentAction } from './app-agent-actions'
import { askInstallInSession } from './consent-in-session'
import { checkAppSurface } from './app-check'
import { lookGalleryPicture } from './app-look-picture'
import { ensurePreinstalledApps } from './preinstalled-apps'
import { stopAllAppBackgrounds, syncAppBackgrounds } from './app-background'
import { autoUpdateAtBoot } from './auto-update-apps'

export { installAppBridgeRelay, type AppHostWindowChannel }
export const appHostShutdown = { stopBackgrounds: stopAllAppBackgrounds, stopPrograms: stopAllAppPrograms }

// @@@2374 — 扩展的宿主动作(改标题/角标、开浏览器 tab、报错、投进对话)最后一步必须回到宿主
// 那个渲染器。宿主的 renderer 通道住在 main.js 里,会话页这一侧 import 不到它——相对 import
// 只会把那个模块**再打一份**进本 bundle,而那一份的窗口永远是 null。所以走注入。
export function setAppHostWindowChannel(channel: AppHostWindowChannel | null): void {
  configureAppHostWindowChannel(channel, {
    pushAppState: pushAppStateToAllSurfaces,
    pushContext: pushContextToAllSurfaces,
  })
}

/**
 * @@@2374 — `gugu_session` app_* 的动作分派。宿主(main.ts)只会把它当成一个不透明的
 * 函数递给 MCP 层:扩展目录与其服务住在会话页这一侧,宿主不该为了装一个工具去
 * 深引会话页的模块图。
 */
/** D-31 Who asks an install, for its sheet: the agent of that session, by its name here and its id (its face). */
async function requesterOf(sessionId: string): Promise<{ name: string; agentUserId: string | null }> {
  const agent = await appLocalSessionAgent(sessionId, process.env).catch(() => null)
  return { name: agent?.name ?? 'Agent', agentUserId: agent?.gugu_user_id ?? null }
}

export function createHostAppManagement(headlessServer: boolean) {
  async function runEmdashAppAction(
    action: unknown,
    caller: { sessionId?: string; workspaceRoot?: () => Promise<string | null>; hasApp?: (appId: string) => Promise<boolean>; signal?: AbortSignal } = {},
  ): Promise<unknown> {
    const sessionId = caller.sessionId
    const perform = (signal?: AbortSignal) => runAppAgentAction(action, {
      // D-31: an agent's install is asked as an approval in its session — wherever the person follows it — and here too.
      requestInstallConsent: sessionId
        ? async (request) => askInstallInSession(sessionId, request, await requesterOf(sessionId), undefined, signal)
        : requestAppInstallConsent,
      headless: headlessServer,
      // A Gugu server has no window to tell of an install (161 10-15: it installs Apps too): nothing to wait on there.
      ...(headlessServer ? { notifyInstalledChanged: async () => undefined } : {}),
      // 摩擦单 F5: the App run as a hidden page with the context a real open gives it, read back, closed.
      checkSurface: checkAppSurface,
      appSourcesRoot,
      ...(caller.workspaceRoot ? { callerWorkspaceRoot: caller.workspaceRoot } : {}),
      ...(caller.sessionId ? { callerSessionId: caller.sessionId } : {}),
      // The same id `getContext().session.agentId` names that session's agent by.
      ...(sessionId ? { callerAgent: async () => (await appAgentRoster(process.env)).get(sessionId) ?? null } : {}),
      ...(caller.hasApp ? { callerHasApp: caller.hasApp } : {}),
    })
    if (!sessionId) return perform(caller.signal)
    return runAppInstallForSession(sessionId, caller.signal, perform)
  }

  /** F14 (L7-b) Whether app_check can run here: its hidden page needs a window, and a Gugu server has none. */
  const emdashAppCheckAvailable = () => !headlessServer

  return { runEmdashExtensionAction: runEmdashAppAction, emdashExtensionCheckAvailable: emdashAppCheckAvailable }
}

/**
 * #6387 每个已装扩展带来的 MCP 程序与 skill 目录,不论它此刻能不能给 agent 用 —— 能不能只由
 * `appProgramRegistry.agentToolsRefusal` 判:会话开场只取被允许的(#6615),catalog 要看得见被停用 / 撤权的才说得出原因。
 */
export function emdashAppAgentContributions(): {
  extensionId: string
  name: string
  apiVersion: number
  networkHosts: string[]
  instructions?: string
  /** The manifest as installed: what an agent's app_search filters and shows (app-search.ts). */
  manifest: ExtensionManifest
  /** Switched on in 「App」: an agent's app_search says a switched-off one is there, and who switches it on. */
  enabled: boolean
  rootDir: string
  dataDir: string
  digest: string
  settings: Record<string, string | boolean>
  settingsInvalid?: true
  disclosure: 'full' | 'progressive'
  servers: ExtensionMcpServerContribution[]
  skillsDir: string | null
}[] {
  const service = appsService()
  return service
    .list()
    .extensions.map(({ manifest, rootDir: installedDir }) => {
      // 程序从这一版的副本起、技能从这里读:装、升、卸都是 rename 安装目录,程序 ❌ 能以它为 cwd(Windows 上 EBUSY)。
      // 不能给 agent 用的扩展既不起程序也不给技能,不冻结副本。副本与程序的版本都按包的内容认:同一版本号重装了
      // 新代码,就是新副本、新程序(10-06)。
      const bundleDigest = bundleContentDigest(installedDir)
      let settings: Record<string, string | boolean> = {}
      let settingsInvalid: true | undefined
      try { settings = service.settings(manifest.id) }
      catch (error) {
        settingsInvalid = true
        log.warn('App configuration is invalid; its programs are left out', { extensionId: manifest.id, error })
      }
      const rootDir = appProgramRegistry.agentToolsRefusal(manifest.id)
        ? installedDir
        : ensureSessionSnapshot(installedDir, sessionSnapshotDir(app.getPath('userData'), manifest.id, bundleDigest))
      return {
        extensionId: manifest.id,
        name: manifest.name,
        apiVersion: manifest.apiVersion,
        networkHosts: service.grantedHosts(manifest.id),
        ...(manifest.contributes.instructions ? { instructions: manifest.contributes.instructions } : {}),
        manifest,
        enabled: service.isEnabled(manifest.id),
        rootDir,
        dataDir: appDataRoot(manifest.id),
        digest: createHash('sha256').update(bundleDigest).update(JSON.stringify(settings)).digest('hex'),
        settings,
        ...(settingsInvalid ? { settingsInvalid } : {}),
        disclosure: service.disclosure(manifest.id),
        servers: (manifest.contributes.mcpServers ?? []).map((server) => ({ ...server })),
        skillsDir: manifest.contributes.skills ? path.join(rootDir, manifest.contributes.skills) : null,
      }
    })
}

/** #6615 The programs the extension gateway calls: run by gugu, shared by every session. */
export function emdashAppPrograms(): AppPrograms {
  return appProgramRegistry
}

/**
 * D-30 「给哪些 agent」 for an App installed here, read live (an App installed mid-session is asked about too): the places on
 * this computer the person gave it at (null: never chose, so every agent), and its identity, which the chats' rows name it by
 * (null without one: it reaches agents only through this computer's places).
 */
export function emdashAppGiven(appId: string): { app: string | null; here: string[] | null } {
  const service = appsService()
  const identity = service.identityOf(appId)
  return { app: identity ? appKey(identity) : null, here: identity ? service.givenHere(identity) : null }
}

/** The picture guide apps-ui shows: this build's look, drawn in a hidden page (only where app_check can run). */
export function emdashLookPicture(): Promise<AppPicture> {
  return lookGalleryPicture()
}

export function prepareAppHostAtBoot(browserFeatures: boolean, firstRun: { start(): void }): void {
  // #6387 上一次运行的会话都已随进程结束:只清它们冻结的扩展副本。App 数据只随明确卸载清除。
  // 放在任何会话启动之前,才保证清的都是没人在用的。
  try {
    const { extensions: apps } = appsService().list()
    pruneSessionSnapshots(app.getPath('userData'), new Map(apps.map(({ manifest, rootDir }) => [manifest.id, bundleContentDigest(rootDir)])))
  } catch (e: unknown) {
    log.warn('extensions: failed to sweep session leftovers', { error: e })
  }

  // 预装 App(工作区等)随包带来,每次启动按这一版装一遍(preinstalled-apps.ts)。放在后台拉起之前:
  // 预装 App 若声明了 background,也要在下面那一步被拉起来。
  try {
    ensurePreinstalledApps()
  } catch (e: unknown) {
    log.warn('extensions: failed to install preinstalled Apps', { error: e })
  }

  // 已启用且声明了 background 的扩展,在这里就把后台拉起来 —— ❌ 不能等第一个 tab 打开。
  // 「跨会话共享的活实例」的意思正是它不依赖任何 tab:番茄钟要在你还没打开它那一格的时候
  // 就已经在走。放在这里而不是更早,是因为它要读扩展目录与启用名单,那两样属于已 boot 的服务。
  try {
    syncAppBackgrounds()
  } catch (e: unknown) {
    // 说出来而不是让 app 起不来:一个扩展的后台起不来,不该连累整个会话页。
    log.warn('extensions: failed to start backgrounds', { error: e })
  }

  // 首启默认组(owner 10-16「为什么会有安装这一步,而不是一启动就装好了」):新 profile 的那几个 gugu 自己的 App,main 一起来
  // 就在后台从下载站装,和登录并行 —— ❌ 等(boot 不等它),❌ 弹任何东西;没装完的下次启动接着装(first-run-apps.ts)。
  firstRun.start()
  // 市场 App 自动更新(owner 10-19,照 VS Code):起来就去下载站取一次目录,之后每次取回来变了都更新一遍(auto-update-apps.ts)。
  autoUpdateAtBoot(browserFeatures)
}
