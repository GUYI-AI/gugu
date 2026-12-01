// The server's end of the remote tunnel, split out of main.ts: starting it once the account process is up, and again
// when the device id becomes known. main.ts keeps ensureServerTunnelEndpoint and startServerTunnelEndpoint as function
// declarations that build the deps at call time and call these, so every caller gets what it got before.
import { app } from 'electron'
import type { DeviceRuntimeHost } from '@gugu/core'
import { createLogger } from './lib/logger'
import { onTunnelRelayChange, REMOTE_TUNNEL_OPEN, resolveRelayEndpoint } from '@gugu/core/cloud/remoteTunnel'
import { startTunnelEndpoint, type TunnelEndpoint } from './server/tunnel-endpoint'
import { findFrpc, frpcCandidates } from './server/frpc-runner'

/** 起隧道这件事:还在起 / 起好了 / 起不了(不是缺设备 id)都不再起;只有「还没有设备 id」那一种留给下一次。 */
let tunnelEndpointStart: Promise<void> | null = null
let tunnelEndpointSettled = false

/** What ensureServerTunnelEndpoint reads in main.ts. */
export interface EnsureServerTunnelEndpointDeps {
  /** main.ts `const SERVER_MODE`. */
  SERVER_MODE: boolean
  /** main.ts's startServerTunnelEndpoint (a function declaration), called here where the old body called it. */
  startServerTunnelEndpoint: () => Promise<void>
}

export function ensureServerTunnelEndpointStarted(deps: EnsureServerTunnelEndpointDeps): void {
  const { SERVER_MODE, startServerTunnelEndpoint } = deps
  if (!SERVER_MODE || tunnelEndpointSettled || tunnelEndpointStart) return
  tunnelEndpointStart = startServerTunnelEndpoint().finally(() => { tunnelEndpointStart = null })
}

/**
 * What startServerTunnelEndpoint reads and writes in main.ts. The two lets it writes stay declared there, because
 * tunnelRpcHandlers and the shutdown path read them.
 */
export interface StartServerTunnelEndpointDeps {
  /** main.ts `const localDeviceId`, declared after this function: a thunk, read when the body gets there. */
  localDeviceId: () => Promise<string | null>
  /** main.ts `let deviceRuntimeHost`: read each time the relay changes. */
  deviceRuntimeHost: () => DeviceRuntimeHost | null
  /** main.ts `let tunnelEndpoint`: set once the endpoint is up. */
  setTunnelEndpoint: (endpoint: TunnelEndpoint) => void
  /** main.ts `let tunnelEndpointProblem`: written, then read back for the log line. */
  tunnelEndpointProblem: () => string
  setTunnelEndpointProblem: (problem: string) => void
}

export async function runServerTunnelEndpointStart(deps: StartServerTunnelEndpointDeps): Promise<void> {
  const { localDeviceId, deviceRuntimeHost, setTunnelEndpoint, tunnelEndpointProblem, setTunnelEndpointProblem } = deps
  const log = createLogger('server/tunnel')
  // 认出设备 id 之前什么都不开(❌ 先开 ssh 监听、再发现没有 id 而丢下一个开着的端口)。
  const deviceId = await localDeviceId()
  if (!deviceId) {
    setTunnelEndpointProblem('远程隧道起不来:这台机器还没有设备 id(连上咕咕云后会自己起)')
    log.warn({}, tunnelEndpointProblem())
    return
  }
  tunnelEndpointSettled = true
  if (!REMOTE_TUNNEL_OPEN) return
  const relay = resolveRelayEndpoint(process.env)
  if (!relay) {
    setTunnelEndpointProblem('这个版本的咕咕 server 没有配远程隧道的中转')
    log.warn({}, tunnelEndpointProblem())
    return
  }
  const frpcBinary = findFrpc(frpcCandidates({
    env: process.env,
    platform: process.platform,
    arch: process.arch,
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    appPath: app.getAppPath(),
  }))
  if (!frpcBinary) {
    setTunnelEndpointProblem('咕咕 server 的安装包里缺 frpc')
    log.error({}, tunnelEndpointProblem())
    return
  }
  const accountUserId = process.env.GUGU_SERVER_ACCOUNT
  if (!accountUserId) {
    setTunnelEndpointProblem('账号进程不知道自己是谁(GUGU_SERVER_ACCOUNT)')
    log.error({}, tunnelEndpointProblem())
    return
  }
  try {
    setTunnelEndpoint(await startTunnelEndpoint({
      dataDir: app.getPath('userData'),
      accountUserId,
      deviceId: async () => deviceId,
      relay,
      frpcBinary,
      log: { info: (message, fields) => log.info(fields ?? {}, message), warn: (message, fields) => log.warn(fields ?? {}, message) },
    }))
    // 中转通 / 断:当场跑一轮心跳,别的电脑据 capabilities.tunnel_relay 决定开不开终端那条路(❌ 等下一个 30 秒)。
    onTunnelRelayChange(() => {
      void deviceRuntimeHost()?.tickOnce().catch((error: unknown) => log.warn({ err: String(error) }, 'heartbeat after tunnel relay change failed'))
    })
  } catch (error) {
    setTunnelEndpointProblem(`远程隧道起不来:${(error as Error).message}`)
    log.error({ err: error }, tunnelEndpointProblem())
  }
}
