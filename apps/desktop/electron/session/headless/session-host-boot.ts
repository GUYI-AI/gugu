// @@@task-web-host: Electron runs as Node so native modules keep its ABI.
// Install the Electron shim before importing any host module; static imports could run before the hook.
// The host entry owns the wiring callbacks and this module owns their order.
import Module from 'node:module'
import * as electronShim from './electron-shim'
import type { HostIpc } from '../main/lib/host-ipc'

/** 宿主树交进来的各步都在替身装好之后才 import 宿主模块。 */
type HeadlessSessionHostSteps = {
  /** 在任何东西碰网络之前(替身已就位,出口模块可以 import electron)。 */
  installEgress: () => Promise<void>
  /** Before anything opens session data: the account lock it takes on an account's directory (session-data-dir.ts). */
  wireAccountDirectoryLock: () => Promise<void>
  /** 资源库 → MCP「咕咕提供」: hand the host's own tool listers to the session backend before boot. */
  wireProvidedTools: () => Promise<void>
  /** Use the host's existing account realtime connection for App subscriptions. */
  wireAppCloudRealtime: () => Promise<void>
  /** @@@task-shell-port (#5012) 会话身份:浏览器交登录态,宿主给每条会话开咕咕账号并绑上(分享 / 寻址的前提)。 */
  wireIdentity: (hostIpc: HostIpc) => Promise<{ dispose(): void }>
}

type ModuleLoader = (request: string, ...rest: unknown[]) => unknown
// 宿主的 logger 要在钩子装好之后才能 import(它 import electron.app),钩子前的两处只能写 stderr。
const stderr = (line: string): void => void process.stderr.write(`${line}\n`)

function installElectronShim(): void {
  const moduleInternals = Module as unknown as { _load: ModuleLoader }
  const originalLoad = moduleInternals._load
  // 替身没覆盖的成员:访问到就响亮记一笔(带成员名),再返回 undefined —— 随后的 TypeError 才有据可查。
  // (第一次真跑就是这样撞出 electron-updater 要 autoUpdater 的。)
  const warnedMembers = new Set<PropertyKey>()
  const shimWithLoudMisses = new Proxy(electronShim as Record<PropertyKey, unknown>, {
    get(target, key) {
      if (key in target || key === '__esModule' || key === 'default' || typeof key !== 'string') {
        return Reflect.get(target, key)
      }
      if (!warnedMembers.has(key)) {
        warnedMembers.add(key)
        stderr(`[headless] electron.${key} 未在 electron-shim.ts 覆盖 —— 某个模块在用它,补上替身`)
      }
      return undefined
    },
  })
  moduleInternals._load = function patchedLoad(this: unknown, request: string, ...rest: unknown[]) {
    if (request === 'electron') return shimWithLoudMisses
    return originalLoad.call(this, request, ...rest)
  }
}

/** 开机:钉替身 → 出口 → 懒加载(WS 服务、boot)→ 「咕咕提供」工具 → logger → user data 读数 → 起 WS → boot → 身份 → 就绪。只调一次。 */
export async function startHeadlessSessionHost(host: HeadlessSessionHostSteps): Promise<void> {
  installElectronShim()
  // Its data directory first, before anything can write under it (electron-shim.ts userDataDir).
  electronShim.resolvedUserData()
  await host.installEgress()
  await host.wireAccountDirectoryLock()
  const { startSessionHostWsServer } = await import('../main/host-ws/server')
  const { bootSessionHostCore, disposeEmdashModule, setSessionMessageRouter } = await import('../main/embedded-boot')
  await host.wireProvidedTools()
  await host.wireAppCloudRealtime()
  const { log } = await import('../main/lib/logger')

  // 咕咕壳(main.ts)在 boot 前给任务宿主接的十几个融合钩子里,只有这一个是 boot 硬要求的:
  // 会话页 agent 发给咕咕聊天的消息由它投递。web 形态里咕咕壳在浏览器、宿主没有咕咕身份,
  // 这条投递还没接线 → 返回 not-ready(消息留在 outbox 等宿主就绪),❌ 假 accepted。
  let warnedRouter = false
  setSessionMessageRouter(async (sessionId) => {
    if (!warnedRouter) {
      warnedRouter = true
      log.warn('[session-host] 会话页→咕咕聊天的投递在 web 形态尚未接线,消息留在 outbox', {
        sessionId,
      })
    }
    return { status: 'not-ready' as const }
  })

  // @@@5080 这一行是「和桌面版共不共一份会话」的唯一可见读数。origin 三态:
  //   desktop-pointer      = 跟桌面壳同一份(owner 要的那个「只是换个视窗」)
  //   GUGU_TASK_HOST_USER_DATA = 被显式指定(e2e / 隔离实例)
  //   standalone-default   = 这台机器没跑过桌面壳,自己一份
  // ❌ 别把它降级成 debug:少了它,「为什么还是两份数据」就只能靠猜。
  const userData = electronShim.resolvedUserData()
  log.info(`[session-host] user data: ${userData.path} (origin=${userData.origin})`)

  const server = await startSessionHostWsServer({
    host: process.env.GUGU_TASK_HOST_BIND,
    port: process.env.GUGU_TASK_HOST_PORT ? Number(process.env.GUGU_TASK_HOST_PORT) : undefined,
    token: process.env.GUGU_TASK_HOST_TOKEN,
  })
  await bootSessionHostCore({ hostIpc: server.hostIpc, browserFeatures: false })
  const identity = await host.wireIdentity(server.hostIpc)

  const wsUrl = `ws://${server.host}:${server.port}/`
  // 浏览器要的两样东西:宿主地址 + token。打印成可直接拼进地址栏的 hash 形式。
  // 这两行是给人/启动脚本看的运行状态(探针按 `[task-host] ready` 判就绪),走 stdout 不走日志。
  process.stdout.write(
    `[session-host] ready — session page backend serving on ${wsUrl}\n` +
      `[session-host] open the web app with: #sessionHost=${encodeURIComponent(wsUrl)}&sessionHostToken=${server.token}\n`,
  )

  let shuttingDown = false
  const shutdown = (signal: string) => {
    if (shuttingDown) return
    shuttingDown = true
    log.info(`[session-host] ${signal} — shutting down`)
    identity.dispose()
    void disposeEmdashModule()
      .catch((error: unknown) => log.error('[session-host] dispose failed', error))
      .then(() => server.close())
      .finally(() => process.exit(0))
  }
  process.on('SIGINT', () => shutdown('SIGINT'))
  process.on('SIGTERM', () => shutdown('SIGTERM'))
}
