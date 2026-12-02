import { sessionBootTasks } from './core/boot-tasks'
import { installActivityCollector } from '@main/core/activity/collector'
import { openLink } from './core/extensions/gugu-links'
import { ensurePreinstalledApps } from './core/extensions/preinstalled-apps'
import type { firstRunAtBoot } from './core/extensions/first-run-apps'
import { autoUpdateAtBoot } from './core/extensions/auto-update-apps'
import { encryptedAppSecretsStore } from '@main/core/secrets/encrypted-app-secrets-store'
import { syncExtensionBackgrounds } from '@main/core/extensions/extension-background'
import { noteDatabaseActivity } from '@main/db/maintenance-activity'
import { agentStatusWriter } from '@main/core/agent-status/agent-status-writer'
import { setAgentNotificationOpener } from './core/agent-hooks/notification'
import { installRunIntervalRecorder } from '@main/core/usage/run-interval-recorder'
import { installIdleReclaim } from '@main/core/sessions/install-idle-reclaim'
import { installDeferredMessageDelivery } from '@main/core/sessions/session-deferred-messages'
import { sessionLife } from '@main/core/sessions/session-life'
import { searchService } from '@main/core/search/search-service'
import { workspaceFileIndexService } from '@main/core/search/workspace-file-index-service'
import { migrateLegacyBrowserPartitionDirs } from '@main/core/browser/browser-partition-cleanup'
import { projectSettingsService } from '@main/core/projects/settings/project-settings-service'
import { mcpLibraryService } from '@main/core/mcp-library/service'
import { prSyncScheduler } from '@main/core/pull-requests/pr-sync-scheduler'
import { automationsService } from '@main/core/automations/automations-service'
import { appService } from '@main/core/app/service'
import { appSettingsService } from '@main/core/settings/settings-service'
import { settleTerminalEnabled } from '@main/core/settings/terminal-visibility'
import { upgradeProjectPinsToSidebarOnce } from '@main/core/sessions/sidebar-pin-upgrade'
import { applyKeyboardSettings } from '@main/core/settings/keyboard-settings'
import { setBrowserCorsRelaxationSettings } from '@main/core/browser/browser-profile-session'
import { promptLibraryService } from '@main/core/prompt-library/service'
import { agentHookService } from '@main/core/agent-hooks/agent-hook-service'
import { initializeAcpRuntimeProcess } from '@main/core/acp/controller'
import { initializeAgentConfigRuntimeProcess } from '@main/core/agent-config/controller'
import { acpAgentStatusBridge } from '@main/core/acp/agent-status-bridge'
import { setConnectionConfigRootResolver, setSessionStatusFeed } from '@main/core/session-timeline/service'
import { connectionConfigRoot } from '@main/core/agents/harness-connections'
import { setSessionCancel, setSessionWake } from '@main/core/session-timeline/write-bridge'
import { sessionEvents } from '@main/core/sessions/session-events'
import type { SessionScope } from '@shared/core/sessions/sessionEvents'
import { setGuguToolsOffReader } from './core/mcp-library/gugu-tools-off'
import { log } from '@main/lib/logger'

export function prepareSessionHostApps(
  browserFeatures: boolean,
  firstRun: Pick<ReturnType<typeof firstRunAtBoot>, 'start'>,
  sweepExtensionSessionLeftovers: () => void,
): void {
  searchService.initialize()
  workspaceFileIndexService.initialize()
  // 分区改名后的目录搬迁:必须赶在任何浏览器会话打开之前(下面注册 RPC 之前)同步做完,见函数注释。
  if (browserFeatures) migrateLegacyBrowserPartitionDirs()

  // #6387 上一次运行的会话都已随进程结束:只清它们冻结的扩展副本。App 数据只随明确卸载清除。
  // 放在任何会话启动之前,才保证清的都是没人在用的。
  try {
    sweepExtensionSessionLeftovers()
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
    syncExtensionBackgrounds()
  } catch (e: unknown) {
    // 说出来而不是让 app 起不来:一个扩展的后台起不来,不该连累整个会话页。
    log.warn('extensions: failed to start backgrounds', { error: e })
  }

  // 首启默认组(owner 10-16「为什么会有安装这一步,而不是一启动就装好了」):新 profile 的那几个 gugu 自己的 App,main 一起来
  // 就在后台从下载站装,和登录并行 —— ❌ 等(boot 不等它),❌ 弹任何东西;没装完的下次启动接着装(first-run-apps.ts)。
  firstRun.start()
  // 市场 App 自动更新(owner 10-19,照 VS Code):起来就去下载站取一次目录,之后每次取回来变了都更新一遍(auto-update-apps.ts)。
  autoUpdateAtBoot(browserFeatures)

  // 这里不做遥测初始化:原有的 PostHog 埋点(56 个事件)2026-09-10 整套拆除 ——
  // owner:「他是个美国人的服务吗?感觉我很多软件用户是国内的,这种数据外流可能不安全」。
  // 那条管子默认是开的,只差构建时传一个 key 就会往美国发;所以是拆,不是藏开关。
}

export async function initializeSessionHostSettings(setStopActivityCollector: (stop: () => void) => void): Promise<void> {
  // --- Eager service .initialize()/.start() block (index.ts:146-156). ---
  projectSettingsService.initialize()
  prSyncScheduler.initialize()
  setStopActivityCollector(installActivityCollector())
  automationsService.start()
  appService.initialize()
  await appSettingsService.initialize()
  // 「终端」开关还没定值(升级上来的第一次启动)就按老用户迁移规则算一次写回,渲染层与新会话都读这一份。
  await settleTerminalEnabled().catch((e: unknown) => log.warn('terminal setting: migration failed; it stays off until set', { error: e }))
  // #2548 一张表侧栏的第一次启动:项目里置顶的会话一并固定到左侧栏(标记守着,只一次)。失败不拦启动:标记没写,下次启动重来。
  try {
    upgradeProjectPinsToSidebarOnce()
  } catch (e) {
    log.error('sidebar pin upgrade failed; it runs again on the next start', { error: e })
  }
  applyKeyboardSettings(await appSettingsService.get('keyboard'))
  setBrowserCorsRelaxationSettings(await appSettingsService.get('browser'))
  await promptLibraryService.initialize()
}

type SessionHostServicePorts = {
  browserFeatures: boolean
  presenceReconciliation: Promise<unknown>
  installSessionsGoneFeed(): void
  onSessionsGone(listener: (scope: SessionScope) => void): () => void
  installPlatformCheckpointFeed(): void
  installExtensionAgentChangeFeed(): void
  onAgentStatus: NonNullable<Parameters<typeof setSessionStatusFeed>[0]>
  ensureEmdashSession: NonNullable<Parameters<typeof setSessionWake>[0]>
  cancelEmdashTurn: NonNullable<Parameters<typeof setSessionCancel>[0]>
}

export function connectSessionHostServices({
  browserFeatures, presenceReconciliation, installSessionsGoneFeed, onSessionsGone,
  installPlatformCheckpointFeed, installExtensionAgentChangeFeed, onAgentStatus,
  ensureEmdashSession, cancelEmdashTurn,
}: SessionHostServicePorts): void {
  // 写入者先于任何事件来源就位:它订 hook 总线,births / 收残 / 回收都经它(spec agent-status-writer)。
  setAgentNotificationOpener(openLink)
  agentStatusWriter.initialize(agentHookService)
  installSessionsGoneFeed()
  onSessionsGone((scope) => {
    agentStatusWriter.forget(scope)
    sessionBootTasks.clearTask('sessionId' in scope ? scope.sessionId : scope.projectId)
  })
  agentStatusWriter.on('agent:status', ({ sessionId, reading }) => {
    noteDatabaseActivity()
    if (reading.status === 'idle' && reading.detail === 'done') sessionBootTasks.clearTask(sessionId)
  })
  agentHookService.initialize().catch((e: unknown) => {
    log.error('Failed to start agent event service:', e)
  })

  // --- Wire surface #2: ACP + agent-config runtime workers (index.ts:159-165). ---
  initializeAcpRuntimeProcess().catch((e: unknown) => {
    log.error('Failed to start ACP runtime process:', e)
  })
  initializeAgentConfigRuntimeProcess().catch((e: unknown) => {
    log.error('Failed to start agent-config runtime process:', e)
  })
  acpAgentStatusBridge.initialize()
  installPlatformCheckpointFeed()
  // #6334 用量页的运行时长底账:同一条 'agent:status' 输出的第二个订阅者,外加每分钟一次与
  // agent_status 列的对账(补上不经过那条事件的状态写入:出生即 working、restart)。
  installRunIntervalRecorder({ agentStatus: agentStatusWriter, sessionEvents })
  // 附带(defer:推迟到对方下次进入运行中时再送):同一条输出的又一个订阅者 —— 会话进入运行中那一刻,把挂着的附带按普通发送投出去。
  // RPC and the first usable host path do not wait for presence I/O. Only deferred delivery
  // must read the corrected snapshot (or the retained stored reading after the scan's deadline).
  void presenceReconciliation.then(() => {
    sessionBootTasks.runSync('deferred-install', '', () => installDeferredMessageDelivery(agentStatusWriter, {
      enqueue: ({ sessionId, messageId, text }) => sessionLife().enqueue({ sessionId, messageId, text, kind: 'session-direct' }).state,
    }))
  })
  // spec idle-reclaim:同一条输出的第三个订阅者 —— 空闲满 10 分钟、不在屏上的会话停掉进程,任务放回重启后的样子。
  installIdleReclaim({ agentStatus: agentStatusWriter })
  // @@@4068 — same funnel, second consumer: tell extension surfaces that an agent moved.
  // Subscribed here rather than inside the bridge because a static import of agentHookService
  // there would drag the conversation/DB stack into the bridge's module graph — the reason
  // `listAgents` imports its reader lazily. Must run AFTER the same two initializers above.
  if (browserFeatures) installExtensionAgentChangeFeed()
  // 手机端「跨页提醒」与会话列表的实时状态,读的是同一条 tap ——
  // ❌ 不再自造第二份「事件 → 状态」的推导(#3961 的教训:同形拷贝各改各的,
  // 于是有一份永远是旧的)。注入而不是 import:session-timeline 那条链被本模块 import,
  // 反向直接引会成环。必须在上面两个初始化之后,否则订到的是一条还没活的频道。
  // ⚠️ 不跟着 browserFeatures 走:那道开关管的是浏览器 tab 扩展面,
  // 而手机看管页的状态与它无关 —— 挂上去等于「没开扩展就看不到 agent 在跑」。
  setSessionStatusFeed(onAgentStatus)
  // 跑在非原生订阅连接上的 Claude 会话,记录在连接自己的配置根里:交给时间线服务去那里找(同样是注入,免得成环)。
  setConnectionConfigRootResolver(connectionConfigRoot)
  // 手机端往一条**已经不活**的 ACP 会话里回话时,先按桌面端同一条「唤醒」把引擎拉起来。
  // 同样是注入(write-bridge 被本模块经 session-timeline 引着,反向 import 成环)。
  setSessionWake(ensureEmdashSession)
  // 手机端的「停止」= 桌面端删忙 agent 用的同一条取消口(ACP cancel / 终端腿中断键),❌ 不另写一份。
  setSessionCancel(cancelEmdashTurn)
  // 资源库 → MCP 关掉的内置工具组:咕咕那台 server 每次有客户端连上都现读这一份。
  setGuguToolsOffReader(() => mcpLibraryService.guguToolsOff())

  // 这里原先是旧账号体系的会话恢复 + 「OAuth 拿到的 GitHub token 落库」那条登记。
  // 整条链只有那套账号自己的登录服务能触发,咕咕里进不去 —— 2026-09-10 连同子系统一起拆。
  // 咕咕现在接 GitHub 只有两条路:gh CLI 导入、设备码流程,都不经过这里。
  // ⚠️ 库里可能存着 credentialSource='emdash_oauth' 的老账号行,**读的那一侧照旧认它**。
  //
  // 拆子系统要把它留下的东西一起收干净:那套账号把会话令牌加密存在 app_secrets 的
  // `emdash-account-token` 下。代码没了,那一行还在 —— 一份谁也不会再用、也没人会去清的凭据。
  // 一条按主键的 DELETE,没有就是空操作。
  void encryptedAppSecretsStore.deleteSecret('emdash-account-token').catch((e: unknown) => {
    log.warn('failed to drop the retired account token', e)
  })
}
