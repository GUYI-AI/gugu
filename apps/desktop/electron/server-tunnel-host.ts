// The account process owns the server endpoint and serves its current readiness through the open RPC.
import { app } from 'electron'
import type { DeviceRuntimeHost } from '@gugu/core'
import { backend } from '@gugu/core/cloud/backend'
import type { DeviceRpcHandlers } from '@gugu/core/cloud/deviceRpcResponder'
import { egress } from '@gugu/core/shared/egress'
import { createLogger } from './lib/logger'
import {
  onTunnelRelayChange, parseRelayUrl, REMOTE_TUNNEL_OPEN, resolveRelayEndpoint, TUNNEL_OPEN_RPC_TYPE, type RelayEndpoint,
} from '@gugu/core/cloud/remoteTunnel'
import { probeServer } from '../shared/own-server'
import { startTunnelEndpoint, type TunnelEndpoint } from './server/tunnel-endpoint'
import { findFrpc, frpcCandidates } from './server/frpc-runner'

/** 起隧道这件事:还在起 / 起好了 / 起不了(不是缺设备 id)都不再起;只有「还没有设备 id」那一种留给下一次。 */
let tunnelEndpointStart: Promise<void> | null = null
let tunnelEndpointSettled = false

/**
 * 这台机器连的后端用哪个中转:包里写了就用它;没写就问后端的 server-info(与登录页同一问),自建后端不用为中转单独出包。
 * undefined = 后端这次没答上来,下一次续租再问。
 */
async function relayOfBackend(): Promise<RelayEndpoint | null | undefined> {
  const built = resolveRelayEndpoint(process.env)
  if (built) return built
  const { url } = backend()
  if (!url) return null
  const answer = await probeServer(url, (input, init) => egress.fetch(input, init))
  if (answer.ok) return parseRelayUrl(answer.server.relay)
  return answer.fault === 'old' || answer.fault === 'no-gugu' ? null : undefined
}

/** 启动失败时由 tunnel.open 报原因，没设备 id 时等设备运行时续上租约再试。 */
export function createServerTunnelHost({ SERVER_MODE, localDeviceId, deviceRuntimeHost }: {
  SERVER_MODE: boolean
  localDeviceId: () => Promise<string | null>
  deviceRuntimeHost: () => DeviceRuntimeHost | null
}) {
  let tunnelEndpoint: TunnelEndpoint | null = null
  let tunnelEndpointProblem = '远程隧道还在启动'

  async function startServerTunnelEndpoint(remoteTunnelOpen: boolean): Promise<void> {
    const log = createLogger('server/tunnel')
    const report = (level: 'warn' | 'error', message: string) => {
      tunnelEndpointProblem = message
      log[level]({}, message)
    }
    // 先认设备 id，避免隧道无主时遗留开放的 SSH 监听。
    const deviceId = await localDeviceId()
    if (!deviceId) return report('warn', '远程隧道起不来:这台机器还没有设备 id(连上咕咕云后会自己起)')
    if (!remoteTunnelOpen) { tunnelEndpointSettled = true; return }
    const relay = await relayOfBackend()
    if (relay === undefined) return report('warn', '远程隧道起不来:还没从后端问到用哪个中转')
    tunnelEndpointSettled = true
    if (!relay) return report('warn', '这套后端没有配远程隧道的中转')
    const frpcBinary = findFrpc(frpcCandidates({
      env: process.env,
      platform: process.platform,
      arch: process.arch,
      isPackaged: app.isPackaged,
      resourcesPath: process.resourcesPath,
      appPath: app.getAppPath(),
    }))
    if (!frpcBinary) return report('error', '咕咕 server 的安装包里缺 frpc')
    const accountUserId = process.env.GUGU_SERVER_ACCOUNT
    if (!accountUserId) return report('error', '账号进程不知道自己是谁(GUGU_SERVER_ACCOUNT)')
    try {
      tunnelEndpoint = await startTunnelEndpoint({
        dataDir: app.getPath('userData'),
        accountUserId,
        deviceId: async () => deviceId,
        relay,
        frpcBinary,
        log: { info: (message, fields) => log.info(fields ?? {}, message), warn: (message, fields) => log.warn(fields ?? {}, message) },
      })
      // 中转状态变化时立刻更新给其它设备的 capabilities.tunnel_relay。
      // Other devices gate the terminal on this capability. Waiting for the next 30-second heartbeat would leave their route stale.
      onTunnelRelayChange(() => {
        void deviceRuntimeHost()?.tickOnce().catch((error: unknown) => log.warn({ err: String(error) }, 'heartbeat after tunnel relay change failed'))
      })
    } catch (error) {
      tunnelEndpointProblem = `远程隧道起不来:${(error as Error).message}`
      log.error({ err: error }, tunnelEndpointProblem)
    }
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
    ensureServerTunnelEndpoint() {
      if (!SERVER_MODE || tunnelEndpointSettled || tunnelEndpointStart) return
      tunnelEndpointStart = startServerTunnelEndpoint(REMOTE_TUNNEL_OPEN).finally(() => { tunnelEndpointStart = null })
    },
    tunnelRpcHandlers,
    currentEndpoint: () => tunnelEndpoint,
  }
}
