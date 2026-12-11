// Wire session bridges and shared MCP, then start the device runtime with the current desktop or server host.
import type { BrowserWindow } from 'electron'
import {
  createDeviceRuntimeHostLoop,
  type DeviceCapabilities,
  type DeviceRuntimeHost,
  type DeviceRuntimeIdentityClient,
  type RuntimeAuthProvider,
} from '@gugu/core'
import { createLogger, switchLogFileForOwner } from './lib/logger'
import { makeIdentityClient, supabase } from './supabase'
import { runDueScheduledTasksForOwner } from './scheduled-tasks-runner'
import { createDesktopDeviceCommandWakeSubscription } from './device-command-wake'
import { createDesktopOwnedAgentChangesSubscription } from './owned-agent-changes'
import { createDesktopDeviceRpcSubscription } from './device-rpc-responder'
import { deviceRpcAskerLimitsFromEnv } from './device-rpc-askers'
import { storedCliSkills } from './sessionpage/host-api/session-state'
import { refreshAgentNamingFacts } from './sessionpage/emdash-agent-provisioning'
import { settleResidualPlatformModelAccess } from './model-access'
import { platformRelaySessionsRestored } from './sessionpage/sessionpage-platform-model'
import { liveTmuxSessionIds } from './sessionpage/detached-runtime'
import { platformWebSearchForSession } from './sessionpage/sessionpage-platform-search'
import {
  setSessionIntegrationBridge,
  setSessionIntegrationSkillBridge,
  browserUseAppInstalled,
  setBrowserUseApp,
  setSessionWebSearchBridge,
} from './capability-bundle'
import type { GuguMcpHostPersistence } from './gugu-mcp-host'
import { createDesktopGuguMcpHost, type AcpMcpServer, type DesktopGuguMcpHost } from './acp-engine-utils'
import type { ServerAuthProvider } from './server/server-auth'

type EmdashBridgeModule = typeof import('./sessionpage/emdash-main-bridge')
type HostLoopOptions = Parameters<typeof createDeviceRuntimeHostLoop>[0]
type DeviceRpcSubscriptionOptions = Parameters<typeof createDesktopDeviceRpcSubscription>[0]

/** What the body reads and writes in main.ts. The lets it reads stay declared there, so every reader sees them as before. */
interface DeviceRuntimeStartDeps {
  /** main.ts `const SERVER_MODE`. */
  SERVER_MODE: boolean
  /** main.ts `let mainWindow`: read on entry and again at the end, as before. */
  mainWindow: () => BrowserWindow | null
  desktopAuthProvider: () => RuntimeAuthProvider
  /** main.ts `let primaryGuguMcpHost`: created here when still empty. */
  primaryGuguMcpHost: () => DesktopGuguMcpHost | null
  setPrimaryGuguMcpHost: (host: DesktopGuguMcpHost) => void
  stableMcpPersistence: (name: string) => GuguMcpHostPersistence
  integrationMcpServersFor: (grantKey: string, subjectId: string) => Promise<AcpMcpServer[]>
  /** main.ts `const integrationMcpLogger`. */
  integrationMcpLogger: ReturnType<typeof createLogger>
  loadEmdashBridge: () => EmdashBridgeModule | null
  /** main.ts `let deviceRuntimeHost`: created here when still empty, then started now or when the window has loaded. */
  deviceRuntimeHost: () => DeviceRuntimeHost | null
  setDeviceRuntimeHost: (host: DeviceRuntimeHost) => void
  ensureServerTunnelEndpoint: () => void
  /** main.ts `let watchOwnerConnections`: read each time the lease is renewed. */
  watchOwnerConnections: () => (() => void) | null
  /** main.ts `let desktopClosureBootReady`: read each time the host asks whether an owner may work. */
  desktopClosureBootReady: () => boolean
  desktopClosureHost: () => { isPaused: (owner: string) => Promise<boolean> }
  /** main.ts `let adoptCloudTaskNames`: read each time the owned agents change. */
  adoptCloudSessionNames: () => (() => Promise<void>) | null
  createPrimaryDeviceRpcHandlers: NonNullable<DeviceRpcSubscriptionOptions['createHandlers']>
  /** A reader asked for a file this device keeps (`files.upload`, its payload as the channel delivered it). */
  uploadHeldFile: (request: unknown) => void
  /** main.ts declares `const heartbeatRowSources` after this function: read where the spread stood. */
  heartbeatRowSources: () => Pick<HostLoopOptions, 'sessionDigest' | 'deviceActions'>
  /** main.ts `const deviceLabelOption`. */
  deviceLabelOption: { label?: () => string }
  localCapabilitiesOnce: () => Promise<DeviceCapabilities>
  /** device-heartbeat-host's per-owner resolver: the host asks it for this computer's device id. */
  localDeviceId: HostLoopOptions['resolveDeviceId']
  createDeviceSessionpageBridge: () => NonNullable<HostLoopOptions['runtimeBridge']>
  onLocalAgentRosterRemoved: NonNullable<HostLoopOptions['onAgentRosterRemoved']>
  claimFreeCreditsForOwner: (provider: RuntimeAuthProvider, ownerUserId: string) => Promise<void>
  /** main.ts `let emdashBridge`: read when the owner is established. */
  emdashBridge: () => EmdashBridgeModule | null
  showAuthExpiredNotification: (message: string) => Promise<void>
  /** main.ts `let serverAuth`: read where the old code read it. */
  serverAuth: () => ServerAuthProvider | null
  serverDeviceRemovedHandler: (auth: ServerAuthProvider) => (message: string) => void
}

function startDeviceRuntime(deps: DeviceRuntimeStartDeps): void {
  const {
    SERVER_MODE, mainWindow, desktopAuthProvider, primaryGuguMcpHost, setPrimaryGuguMcpHost, stableMcpPersistence,
    integrationMcpServersFor, integrationMcpLogger, loadEmdashBridge, deviceRuntimeHost, setDeviceRuntimeHost,
    ensureServerTunnelEndpoint, watchOwnerConnections, desktopClosureBootReady, desktopClosureHost, adoptCloudSessionNames,
    createPrimaryDeviceRpcHandlers, uploadHeldFile, heartbeatRowSources, deviceLabelOption, localCapabilitiesOnce, localDeviceId,
    createDeviceSessionpageBridge, onLocalAgentRosterRemoved, claimFreeCreditsForOwner, emdashBridge,
    showAuthExpiredNotification, serverAuth, serverDeviceRemovedHandler,
  } = deps
  if (!mainWindow() && !SERVER_MODE) return
  const hostAuthProvider = desktopAuthProvider()
  if (primaryGuguMcpHost() == null) setPrimaryGuguMcpHost(createDesktopGuguMcpHost(stableMcpPersistence('gugu-mcp')))
  // 一个收口:任何一家拿得到咕咕自己那台 MCP,就同样拿得到已连接的集成(见 setSessionIntegrationBridge)。
  setSessionIntegrationBridge(integrationMcpServersFor)
  setSessionWebSearchBridge(platformWebSearchForSession)
  // #7210 连上的官方命令行带的 skills,同一个收口:会话要能开,读不出来只让它们缺席、在日志里说出来。
  setSessionIntegrationSkillBridge(() =>
    storedCliSkills(
      (message) => integrationMcpLogger.warn({ message }, 'integration skill left out of the session'),
    ).catch((error: unknown) => {
      integrationMcpLogger.warn({ error: (error as Error).message }, 'integration skills skipped for this session')
      return []
    }),
  )
  // #7199 浏览器只有 Browser Use App 一条路:会话开场读这台机器装没装它(Codex 的浏览器插件;server 上还有开场提示,见 setBrowserUseApp)。
  setBrowserUseApp({
    server: SERVER_MODE,
    installed: () => {
      const emdash = loadEmdashBridge()
      if (!emdash) throw new Error('the session page is unavailable, so the installed Apps cannot be read')
      return browserUseAppInstalled(emdash.emdashAppPrograms())
    },
  })
  if (deviceRuntimeHost() == null) setDeviceRuntimeHost(createDeviceRuntimeHostLoop({
    env: process.env,
    // 续上租约 = 这一轮认出了设备 id、写上了心跳:开机时没起成的远程隧道(那时还没有设备 id)在这里起。
    onRuntimeLeaseRenewed: () => { ensureServerTunnelEndpoint(); watchOwnerConnections()?.() },
    authProvider: hostAuthProvider,
    ownerWorkAllowed: async owner => SERVER_MODE || desktopClosureBootReady() && !await desktopClosureHost().isPaused(owner),
    makeIdentityClient: (accessToken) =>
      makeIdentityClient(accessToken) as unknown as DeviceRuntimeIdentityClient,
    subscribeCommandWake: createDesktopDeviceCommandWakeSubscription({ supabase }),
    subscribeOwnedAgentChanges: createDesktopOwnedAgentChangesSubscription({
      supabase,
      warn: message => createLogger('device-runtime').warn({}, message),
    }),
    onOwnedAgentsChanged: async () => {
      void adoptCloudSessionNames()?.()
      try {
        const auth = await hostAuthProvider.getAuth()
        if (auth?.accessToken && auth.userId) refreshAgentNamingFacts(auth)
      } catch (error) {
        createLogger('sessionpage/provision').warn({ error: String(error) }, 'Owned agents changed: naming facts auth unavailable')
      }
    },
    // 会话页会话时间线只挂**主账号**这条频道:任务本地库是这个桌面实例自己的库,
    // 而多账号 host 的频道属于另一个人的 device id —— 给它装等于把本机会话开给别的账号读写。
    // ⚠️ 经桥拿,❌ 别静态 import `session-timeline/device-rpc`:那会把整条链一起打进
    // electron main 的 rollup,于是同一份模块在两个 bundle 里各有一份实例。读侧(只读磁盘)
    // 看不出问题,写侧要的运行时状态(session message router、conversation provider 手里的 pty)
    // 只装在桥那一份里 ⇒ 手机发消息恒报 `no session message router is installed`。
    subscribeDeviceRpc: createDesktopDeviceRpcSubscription({
      supabase,
      createHandlers: (io) => createPrimaryDeviceRpcHandlers(io),
      askerLimits: deviceRpcAskerLimitsFromEnv(process.env),
      ...(!SERVER_MODE ? { codexSignIn: {
        currentOwner: async () => {
          const auth = await hostAuthProvider.getAuth()
          if (!auth?.accessToken || !desktopClosureBootReady() || await desktopClosureHost().isPaused(auth.userId)) return null
          return auth.userId
        },
        run: input => {
          const bridge = loadEmdashBridge()
          if (!bridge) throw new Error('codex_device_sign_in_unavailable')
          return bridge.runRemoteCodexDeviceLogin(input)
        },
      } } : {}),
      broadcastEvents: { 'files.upload': (_deviceId, message) => uploadHeldFile((message as { payload?: unknown } | null)?.payload) },
    }),
    ...heartbeatRowSources(),
    // server 首次注册报的名字(deviceLabelOption):经远程 SSH 装上的报人填的 SSH 别名 / 主机(登录时记在 connect-via.json);
    // 没有就报空名,库里的 BEFORE INSERT 触发器按这个账号同平台已有设备取不撞号的 `Linux 1` / `Mac 2`
    // (gugu_devices_default_label)。服务器的 hostname 多是 `ip-172-31-…` 这类认不出的串,不拿它当默认名。
    // 之后的心跳改不动名字(preserve 触发器),只有用户在界面上改名才改。桌面沿用 hostname。
    ...deviceLabelOption,
    // 心跳带的终端 / 运行时清单用这份一次探测的结果:不传的话每 30 秒的心跳都在主进程里再起十来个子进程
    // 探一遍(which tmux / codex …),每次 spawn 都同步卡住 PTY 所在的事件循环。
    capabilities: localCapabilitiesOnce,
    resolveDeviceId: localDeviceId,
    runtimeBridge: createDeviceSessionpageBridge(),
    onAgentRosterRemoved: onLocalAgentRosterRemoved,
    // #4277 日志按账号分文件:owner 一确立,主进程与会话页两份日志都切到 logs/users/<id>/。
    onOwnerEstablished: (ownerUserId) => {
      switchLogFileForOwner(ownerUserId)
      void claimFreeCreditsForOwner(hostAuthProvider, ownerUserId)
      // @@@4467 上一轮退出(或中途撤销失败)没结清的平台票,在属主身份就绪时结清。会话页的平台票只由主账号签发。
      // #6264 等开机认回(还在 tmux 里跑的那几张已改记本进程)落定,再结清其余的 —— 顺序反了,结清会把正在用的票撤掉。
      void platformRelaySessionsRestored()
        .then(() => settleResidualPlatformModelAccess(hostAuthProvider, liveTmuxSessionIds)).then((result) => {
        const log = createLogger('sessionpage/platform-model')
        if (result.failed.length) log.error({ ownerUserId, ...result }, '上一轮残留平台票结清失败,账本保留,下次启动再试')
        else log.info({ ownerUserId, ...result }, '上一轮残留平台票结清')
      }, (error: unknown) => {
        createLogger('sessionpage/platform-model').error({ ownerUserId, err: error }, '上一轮残留平台票结清失败')
      })
      const sessionLog = emdashBridge()?.setSessionpageLogFileOwner(ownerUserId)
      if (sessionLog && !sessionLog.includes(ownerUserId)) {
        createLogger('logger').warn({ ownerUserId, sessionLog }, '#4277 任务页日志没能切到账号文件,继续写原文件')
      }
    },
    runScheduledTasks: (ctx) => runDueScheduledTasksForOwner(ctx),
    warn: (message) => console.warn(message),
    onAuthExpired: (message) => { void showAuthExpiredNotification(message) },
    ...(serverAuth() ? { onDeviceRemoved: serverDeviceRemovedHandler(serverAuth()!) } : {}),
  }))
  // The server's auth lives in main, so its runtime can start without waiting for a window.
  const start = () => { deviceRuntimeHost()?.start() }
  if (SERVER_MODE || !mainWindow()) start()
  else mainWindow()!.webContents.once('did-finish-load', start)
}

export function createDeviceRuntimeStarter(readDeps: () => DeviceRuntimeStartDeps): () => void {
  return () => startDeviceRuntime(readDeps())
}
