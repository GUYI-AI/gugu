import * as path from 'node:path'
import { createHash } from 'node:crypto'
import { app } from 'electron'
import { appKey } from '@shared/extensions/app-identity'
import type { ExtensionManifest, ExtensionMcpServerContribution } from '@shared/extensions/manifest'
import type { ExtensionPicture } from '@shared/extensions/extension-check'
import { agentIdsBySession, localAgentForSession } from '@main/core/sessionpage/sessionpage-session-agent'
import { log } from '@main/lib/logger'
import { appSourcesRoot, extensionDataRoot, extensionsService } from './extensions-root'
import { extensionPrograms, type ExtensionPrograms } from './extension-programs'
import { bundleContentDigest, ensureSessionSnapshot, pruneSessionSnapshots, sessionSnapshotDir } from './extension-session-snapshot'
import { requestExtensionInstallConsent } from './extension-bridge-relay'
import { runExtensionAgentAction } from './extension-agent-actions'
import { askInstallInSession } from './consent-in-session'
import { checkExtensionSurface } from './extension-check'
import { lookGalleryPicture } from './extension-look-picture'

/**
 * @@@2374 — `gugu_session` app_* 的动作分派。宿主(main.ts)只会把它当成一个不透明的
 * 函数递给 MCP 层:扩展目录与其服务住在会话页这一侧,宿主不该为了装一个工具去
 * 深引会话页的模块图。
 */
/** D-31 Who asks an install, for its sheet: the agent of that session, by its name here and its id (its face). */
async function requesterOf(sessionId: string): Promise<{ name: string; agentUserId: string | null }> {
  const agent = await localAgentForSession(sessionId, process.env).catch(() => null)
  return { name: agent?.name ?? 'Agent', agentUserId: agent?.gugu_user_id ?? null }
}

export function createHostExtensionApps(headlessServer: boolean) {
  async function runEmdashExtensionAction(
    action: unknown,
    caller: { sessionId?: string; workspaceRoot?: () => Promise<string | null>; hasApp?: (extensionId: string) => Promise<boolean>; signal?: AbortSignal } = {},
  ): Promise<unknown> {
    const sessionId = caller.sessionId
    const perform = (signal?: AbortSignal) => runExtensionAgentAction(action, {
      // D-31: an agent's install is asked as an approval in its session — wherever the person follows it — and here too.
      requestInstallConsent: sessionId
        ? async (request) => askInstallInSession(sessionId, request, await requesterOf(sessionId), undefined, signal)
        : requestExtensionInstallConsent,
      headless: headlessServer,
      // A Gugu server has no window to tell of an install (161 10-15: it installs Apps too): nothing to wait on there.
      ...(headlessServer ? { notifyInstalledChanged: async () => undefined } : {}),
      // 摩擦单 F5: the App run as a hidden page with the context a real open gives it, read back, closed.
      checkSurface: checkExtensionSurface,
      appSourcesRoot,
      ...(caller.workspaceRoot ? { callerWorkspaceRoot: caller.workspaceRoot } : {}),
      ...(caller.sessionId ? { callerSessionId: caller.sessionId } : {}),
      // The same id `getContext().session.agentId` names that session's agent by.
      ...(sessionId ? { callerAgent: async () => (await agentIdsBySession(process.env)).get(sessionId) ?? null } : {}),
      ...(caller.hasApp ? { callerHasApp: caller.hasApp } : {}),
    })
    if (!sessionId) return perform(caller.signal)
    const { runHumanTool, humanToolPending } = await import('../asks/human-tool-wait')
    return runHumanTool<unknown>(sessionId, 'app_install', caller.signal, perform, humanToolPending)
  }

  /** F14 (L7-b) Whether app_check can run here: its hidden page needs a window, and a Gugu server has none. */
  function emdashExtensionCheckAvailable(): boolean {
    return !headlessServer
  }

  return { runEmdashExtensionAction, emdashExtensionCheckAvailable }
}

/**
 * #6387 每个已装扩展带来的 MCP 程序与 skill 目录,不论它此刻能不能给 agent 用 —— 能不能只由
 * `extensionPrograms.agentToolsRefusal` 判:会话开场只取被允许的(#6615),catalog 要看得见被停用 / 撤权的才说得出原因。
 */
export function emdashExtensionAgentContributions(): {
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
  const service = extensionsService()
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
      const rootDir = extensionPrograms.agentToolsRefusal(manifest.id)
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
        dataDir: extensionDataRoot(manifest.id),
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
export function emdashExtensionPrograms(): ExtensionPrograms {
  return extensionPrograms
}

/**
 * D-30 「给哪些 agent」 for an App installed here, read live (an App installed mid-session is asked about too): the places on
 * this computer the person gave it at (null: never chose, so every agent), and its identity, which the chats' rows name it by
 * (null without one: it reaches agents only through this computer's places).
 */
export function emdashAppGiven(extensionId: string): { app: string | null; here: string[] | null } {
  const service = extensionsService()
  const identity = service.identityOf(extensionId)
  return { app: identity ? appKey(identity) : null, here: identity ? service.givenHere(identity) : null }
}

/** The picture guide apps-ui shows: this build's look, drawn in a hidden page (only where app_check can run). */
export function emdashLookPicture(): Promise<ExtensionPicture> {
  return lookGalleryPicture()
}

/** #6387 Frozen bundle copies only; missing installed bundles never authorize deleting App data. */
export function sweepExtensionSessionLeftovers(): void {
  const { extensions } = extensionsService().list()
  const userData = app.getPath('userData')
  pruneSessionSnapshots(userData, new Map(extensions.map(({ manifest, rootDir }) => [manifest.id, bundleContentDigest(rootDir)])))
}
