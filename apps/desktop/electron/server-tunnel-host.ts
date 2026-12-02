// The account process owns the server endpoint and serves its current readiness through the open RPC.
import { app } from 'electron'
import type { DeviceRuntimeHost } from '@gugu/core'
import type { DeviceRpcHandlers } from '@gugu/core/cloud/deviceRpcResponder'
import { createLogger } from './lib/logger'
import { onTunnelRelayChange, REMOTE_TUNNEL_OPEN, resolveRelayEndpoint, TUNNEL_OPEN_RPC_TYPE } from '@gugu/core/cloud/remoteTunnel'
import { startTunnelEndpoint, type TunnelEndpoint } from './server/tunnel-endpoint'
import { findFrpc, frpcCandidates } from './server/frpc-runner'

/** 起隧道这件事:还在起 / 起好了 / 起不了(不是缺设备 id)都不再起;只有「还没有设备 id」那一种留给下一次。 */
let tunnelEndpointStart: Promise<void> | null = null
let tunnelEndpointSettled = false

function ensureServerTunnelEndpointStarted(SERVER_MODE: boolean, startServerTunnelEndpoint: () => Promise<void>): void {
  if (!SERVER_MODE || tunnelEndpointSettled || tunnelEndpointStart) return
  tunnelEndpointStart = startServerTunnelEndpoint().finally(() => { tunnelEndpointStart = null })
}

interface StartServerTunnelEndpointDeps {
  localDeviceId: () => Promise<string | null>
  deviceRuntimeHost: () => DeviceRuntimeHost | null
  setTunnelEndpoint: (endpoint: TunnelEndpoint) => void
  tunnelEndpointProblem: () => string
  setTunnelEndpointProblem: (problem: string) => void
}

async function runServerTunnelEndpointStart(deps: StartServerTunnelEndpointDeps): Promise<void> {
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

/**
 * 账号进程起来后起一次。起不成就把原因留着，别的电脑来要 tunnel.open 时如实答。
 * 开机认不出本机设备 id 时，设备运行时续上租约后可以再起。
 */
export function createServerTunnelHost({ SERVER_MODE, localDeviceId, deviceRuntimeHost }: {
  SERVER_MODE: boolean
  localDeviceId: () => Promise<string | null>
  deviceRuntimeHost: () => DeviceRuntimeHost | null
}) {
  let tunnelEndpoint: TunnelEndpoint | null = null
  let tunnelEndpointProblem = '远程隧道还在启动'

  function startServerTunnelEndpoint(): Promise<void> {
    return runServerTunnelEndpointStart({
      localDeviceId,
      deviceRuntimeHost,
      setTunnelEndpoint: (endpoint) => { tunnelEndpoint = endpoint },
      tunnelEndpointProblem: () => tunnelEndpointProblem,
      setTunnelEndpointProblem: (problem) => { tunnelEndpointProblem = problem },
    })
  }

  function tunnelRpcHandlers(): DeviceRpcHandlers {
    if (!SERVER_MODE) return {}
    return {
      [TUNNEL_OPEN_RPC_TYPE]: (payload, ctx) => {
        const handler = tunnelEndpoint?.rpcHandlers()[TUNNEL_OPEN_RPC_TYPE]
        return handler ? handler(payload, ctx) : { error: { code: 'tunnel_unavailable', message: tunnelEndpointProblem } }
      },
    }
  }

  return {
    ensureServerTunnelEndpoint: () => ensureServerTunnelEndpointStarted(SERVER_MODE, startServerTunnelEndpoint),
    tunnelRpcHandlers,
    currentEndpoint: () => tunnelEndpoint,
  }
}
