// Desktop-owned shutdown, split out of main.ts: the host legs (projection device, gugu MCP host, the native legs,
// mise, device actions, remote tunnel), then the local session index, the session page and remote open files, then
// platform access. main.ts keeps stopDesktopOwnedResources as a plain function declaration that builds the deps and
// returns this function's promise as is, so the steps, their awaits and their log lines run in the same order.
import type { DesktopGuguMcpHost } from './acp-engine-utils'
import type { DeviceActionsRuntime } from './device-actions/runtime'
import type { createProjectionDeviceRuntime } from './projection-device-runtime'
import type { TunnelEndpoint } from './server/tunnel-endpoint'
import type { HostLocalSessionSource } from './sessionpage/local-session-source'
import { killAllMiseProcessesSync } from './sessionpage/host-api/resources'
import { createLogger } from './lib/logger'
import { cleanupRemoteFileDirectory } from './remoteFileOpen'
import { droidDaemonSessionDelivery } from './sessionpage/droid-daemon-session-delivery'
import { opencodeServeAttachSessionDelivery } from './sessionpage/opencode-serve-attach-delivery'
import { disposeAllCodexAppServerSessions } from './sessionpage/codex-app-server-delivery'
import { releasePlatformModelsAtExit } from './sessionpage/sessionpage-platform-model'
import { liveTmuxSessionIds } from './sessionpage/detached-runtime'
import { runShutdownPhase, type ShutdownPhaseEvent } from './runtime-quit'

type EmdashBridgeModule = typeof import('./sessionpage/emdash-main-bridge')

/**
 * What the shutdown reads and writes in main.ts. The lets stay declared there: each is read through its getter at the
 * same point as before (some while the host legs start, the rest after an await), and the ones the shutdown clears
 * are written through their setters at the same moment.
 */
export interface DesktopOwnedShutdownDeps {
  /** main.ts `const projectionDeviceRuntime`. */
  projectionDeviceRuntime: ReturnType<typeof createProjectionDeviceRuntime>
  /** main.ts `const reportShutdownPhase`. */
  reportShutdownPhase: (event: ShutdownPhaseEvent) => void
  /** main.ts `const remoteFileOpenDirectories`: the same Set, cleared here. */
  remoteFileOpenDirectories: Set<string>
  /** main.ts `let localSessionActionDispatcher`: cleared when the gugu MCP host phase starts. */
  setLocalSessionActionDispatcher: (value: null) => void
  /** main.ts `let primaryGuguMcpHost`: read before and after the host's dispose. */
  primaryGuguMcpHost: () => DesktopGuguMcpHost | null
  setPrimaryGuguMcpHost: (value: null) => void
  /** Reads the existing instance without creating one. */
  deviceActionsRuntimeInstance: () => DeviceActionsRuntime | null
  /** main.ts `let closeTunnelMachines`. */
  closeTunnelMachines: () => (() => void) | null
  /** main.ts `let tunnelEndpoint`. */
  tunnelEndpoint: () => TunnelEndpoint | null
  /** main.ts `let sessionpageLocalSessionSource`: read, then cleared, in the local session index phase. */
  sessionpageLocalSessionSource: () => HostLocalSessionSource | null
  setSessionpageLocalSessionSource: (value: null) => void
  /** main.ts `let emdashBridge`: read after the host legs have settled. */
  emdashBridge: () => EmdashBridgeModule | null
}

export async function runDesktopOwnedShutdown(deps: DesktopOwnedShutdownDeps): Promise<void> {
  const { projectionDeviceRuntime, reportShutdownPhase, remoteFileOpenDirectories } = deps
  const hostResults = await Promise.allSettled([
    runShutdownPhase('projection-device', () => projectionDeviceRuntime.dispose(), reportShutdownPhase),
    runShutdownPhase(
      'gugu-mcp-host',
      async () => {
        deps.setLocalSessionActionDispatcher(null)
        const host = deps.primaryGuguMcpHost()
        await host?.dispose()
        if (deps.primaryGuguMcpHost() === host) deps.setPrimaryGuguMcpHost(null)
      },
      reportShutdownPhase,
    ),
    runShutdownPhase(
      'codex-app-servers',
      () => disposeAllCodexAppServerSessions(),
      reportShutdownPhase,
    ),
    // @@@5163 这一段是「Desktop 拥有的原生腿」的关停位,而它此前只列了 codex ——
    // 那是它写下时的实情。opencode serve/attach(#4607)与 droid daemon 之后各自又拉起一个
    // sidecar,却没被列进来;而优雅关停末尾是 `process.reallyExit()`,**绕过 will-quit 与
    // process 'exit' 钩子** ⇒ 那两条腿唯一的兜底也不会跑 ⇒ 进程留在用户机器上(实测:
    // 停掉 app 后 `opencode serve` ppid 变成 1,日积月累 45 个)。
    // ⇒ 每加一条原生腿就在这里加一段,❌ 不要指望进程级钩子替它收尾。
    runShutdownPhase(
      'opencode-serve-attach',
      () => opencodeServeAttachSessionDelivery.dispose(),
      reportShutdownPhase,
    ),
    runShutdownPhase(
      'droid-daemon',
      () => droidDaemonSessionDelivery.dispose(),
      reportShutdownPhase,
    ),
    // 首启 / 设置里装 agent 的 `mise install`(自成一组、没有时限):不收就在实例停掉后接着跑,还占着继承来的调试端口。
    runShutdownPhase('mise', killAllMiseProcessesSync, reportShutdownPhase),
    // #7199 Mac 小助手:同一条规矩,漏了它每重启一次就留一个孤儿。
    runShutdownPhase(
      'device-actions',
      () => deps.deviceActionsRuntimeInstance()?.dispose(),
      reportShutdownPhase,
    ),
    // 远程隧道的 frpc(两头各一条):server 模式经 SIGTERM 走上面的 killEnginesOnCrash,桌面走这里。
    runShutdownPhase(
      'remote-tunnel',
      async () => {
        deps.closeTunnelMachines()?.()
        deps.tunnelEndpoint()?.stop()
      },
      reportShutdownPhase,
    ),
  ])
  const hostFailures = hostResults
    .flatMap((result) => result.status === 'rejected' ? [result.reason] : [])
  const results = await Promise.allSettled([
    runShutdownPhase('local-session-index', async () => {
      const source = deps.sessionpageLocalSessionSource()
      deps.setSessionpageLocalSessionSource(null)
      deps.emdashBridge()?.setEmdashLocalSessionSource(null)
      await source?.dispose()
    }, reportShutdownPhase),
    runShutdownPhase('session-main', () => deps.emdashBridge()?.disposeEmdashModule() ?? Promise.resolve(), reportShutdownPhase),
    runShutdownPhase('remote-open-files', async () => {
      const directories = [...remoteFileOpenDirectories]
      remoteFileOpenDirectories.clear()
      await Promise.all(directories.map(cleanupRemoteFileDirectory))
    }, reportShutdownPhase),
  ])
  // @@@4467 宿主是平台令牌唯一的续期者,宿主走了令牌也得结清 —— 只留 tmux 里仍在跑、凭据不经宿主供给的会话的票
  // (账本标 detached,下次启动接回或结清)。排在 session-main 拆除之后:tmux 快照要反映拆除之后的真相
  // (被 terminate 的会话已经不在),否则会把正被杀掉的会话的票留下。没撤完的账本还在,下次启动结清。
  const platformAccess = await Promise.allSettled([
    runShutdownPhase('platform-access', async () => {
      const live = await liveTmuxSessionIds().catch((error: unknown) => {
        createLogger('sessionpage/platform-model').error({ err: error }, '退出时读不出 tmux 会话;候选票全部保留交给下次启动判定')
        return null
      })
      await releasePlatformModelsAtExit(live)
    }, reportShutdownPhase),
  ])
  const failures = [
    ...hostFailures,
    ...results.flatMap((result) => result.status === 'rejected' ? [result.reason] : []),
    ...platformAccess.flatMap((result) => result.status === 'rejected' ? [result.reason] : []),
  ]
  if (failures.length === 1) throw failures[0]
  if (failures.length > 1) throw new AggregateError(failures, 'desktop cleanup failed')
}

/**
 * #3884 退出意图一立(按下安装更新、退出),会话就不再起新引擎:停机随后就关咕咕 MCP 端口和运行时,这时起的引擎握手撞上
 * 关掉的端口,重启后那条会话显示「无法启动」(11-26 升级时两条定时任务的会话就是这样)。正在起的转成等下一个宿主登录再起,
 * 排着的输入原样留给它。
 */
export function holdSessionStartsForDesktopQuit(
  readSessionBridge: () => Pick<EmdashBridgeModule, 'beginSessionLifeHostQuit'> | null,
): void {
  try {
    readSessionBridge()?.beginSessionLifeHostQuit()
  } catch (error) {
    createLogger('shutdown').warn({ err: error }, 'session starts could not be held for the quit')
  }
}
