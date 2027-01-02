import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import { parseRelayUrl } from '@gugu/core/cloud/remoteTunnel'

type Rpc = (payload: unknown, context: unknown) => unknown
type Endpoint = { rpcHandlers: () => Record<string, Rpc> }

function setup(SERVER_MODE: boolean, built: object | null = {}) {
  const localDeviceId = vi.fn<() => Promise<string | null>>(async () => null)
  const source = readFileSync(new URL('../../../../apps/desktop/electron/main.ts', import.meta.url), 'utf8')
  const start = source.indexOf('const serverTunnelHost = createServerTunnelHost(')
  const binding = 'const { ensureServerTunnelEndpoint, tunnelRpcHandlers } = serverTunnelHost'
  const end = source.indexOf(binding, start)
  if (start < 0 || end < 0) throw new Error('Missing server tunnel wiring')
  const { outputText } = ts.transpileModule(source.slice(start, end + binding.length), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const TUNNEL_OPEN_RPC_TYPE = 'tunnel.open'
  const forward = vi.fn<Rpc>(() => ({ opened: true }))
  const endpoint: Endpoint = { rpcHandlers: () => ({ [TUNNEL_OPEN_RPC_TYPE]: forward }) }
  const startTunnelEndpoint = vi.fn(async (_input: { deviceId(): Promise<string | null> }) => endpoint)
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
  const probeServer = vi.fn<(url: string) => Promise<unknown>>()
  const modules: Record<string, unknown> = {
    electron: { app: { isPackaged: false, getAppPath: () => '/app', getPath: () => '/account' } },
    './lib/logger': { createLogger: () => log },
    '@gugu/core/cloud/remoteTunnel': {
      TUNNEL_OPEN_RPC_TYPE, REMOTE_TUNNEL_OPEN: true,
      resolveRelayEndpoint: () => built, parseRelayUrl, onTunnelRelayChange: vi.fn(),
    },
    '@gugu/core/cloud/backend': { backend: () => ({ url: 'https://gugu.example.com' }) },
    '@gugu/core/shared/egress': { egress: { fetch: vi.fn() } },
    '../shared/own-server': { probeServer },
    './server/tunnel-endpoint': { startTunnelEndpoint },
    './server/frpc-runner': { findFrpc: () => '/frpc', frpcCandidates: () => [] },
  }
  const helper = readFileSync(new URL('../../../../apps/desktop/electron/server-tunnel-host.ts', import.meta.url), 'utf8')
  const { outputText: helperJs } = ts.transpileModule(helper, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const createServerTunnelHost = runInNewContext(`${helperJs}\nexports.createServerTunnelHost`, {
    exports: {}, require: (id: string) => modules[id],
    process: { env: { GUGU_SERVER_ACCOUNT: 'owner' }, platform: 'linux', arch: 'x64' },
  })
  const host = runInNewContext(`${outputText}\nserverTunnelHost`, {
    SERVER_MODE, localDeviceId, state: { deviceRuntimeHost: null }, createServerTunnelHost,
  }) as {
    ensureServerTunnelEndpoint: () => void
    tunnelRpcHandlers: () => Record<string, Rpc>
    currentEndpoint: () => Endpoint | null
  }
  return { ...host, localDeviceId, startTunnelEndpoint, endpoint, forward, TUNNEL_OPEN_RPC_TYPE, probeServer }
}

describe('server tunnel host wiring', () => {
  it('leaves a desktop process without a server-side RPC or endpoint start', () => {
    const f = setup(false)
    expect(f.tunnelRpcHandlers()).toEqual({})
    f.ensureServerTunnelEndpoint()
    expect(f.localDeviceId).not.toHaveBeenCalled()
    expect(f.startTunnelEndpoint).not.toHaveBeenCalled()
  })

  it('reads the current failure and endpoint from a previously registered RPC', async () => {
    const f = setup(true)
    const start = f.tunnelRpcHandlers()[f.TUNNEL_OPEN_RPC_TYPE]
    const payload = { target: 'request' }
    const context = { origin: 'peer' }
    expect(f.currentEndpoint()).toBeNull()
    expect(start(payload, context)).toEqual({ error: { code: 'tunnel_unavailable', message: '远程隧道还在启动' } })
    f.ensureServerTunnelEndpoint()
    f.ensureServerTunnelEndpoint()
    await vi.waitFor(() => expect(start(payload, context)).toEqual({
      error: { code: 'tunnel_unavailable', message: '远程隧道起不来:这台机器还没有设备 id(连上咕咕云后会自己起)' },
    }))
    expect(f.localDeviceId).toHaveBeenCalledTimes(1)
    expect(f.startTunnelEndpoint).not.toHaveBeenCalled()
    f.localDeviceId.mockResolvedValueOnce('device')
    f.ensureServerTunnelEndpoint()
    await vi.waitFor(() => expect(f.currentEndpoint()).toBe(f.endpoint))
    const [endpointInput] = f.startTunnelEndpoint.mock.calls[0]
    await expect(endpointInput.deviceId()).resolves.toBe('device')
    f.ensureServerTunnelEndpoint()
    expect(f.localDeviceId).toHaveBeenCalledTimes(2)
    expect(start(payload, context)).toEqual({ opened: true })
    expect(f.forward).toHaveBeenCalledExactlyOnceWith(payload, context)
  })

  it('returns the eventual endpoint start error from the registered RPC', async () => {
    const f = setup(true)
    const open = f.tunnelRpcHandlers()[f.TUNNEL_OPEN_RPC_TYPE]
    f.localDeviceId.mockResolvedValueOnce('device')
    f.startTunnelEndpoint.mockRejectedValueOnce(new Error('late bridge problem'))
    f.ensureServerTunnelEndpoint()
    await vi.waitFor(() => expect(open({ target: 'request' }, { origin: 'peer' })).toEqual({
      error: { code: 'tunnel_unavailable', message: '远程隧道起不来:late bridge problem' },
    }))
  })

  it('does not ask the backend when the build states a relay', async () => {
    const f = setup(true, { serverAddr: 'built.example.com' })
    f.localDeviceId.mockResolvedValueOnce('device')
    f.ensureServerTunnelEndpoint()
    await vi.waitFor(() => expect(f.currentEndpoint()).toBe(f.endpoint))
    expect(f.probeServer).not.toHaveBeenCalled()
  })

  it('uses the relay its backend declares, asking again until the backend answers', async () => {
    const f = setup(true, null)
    const open = () => f.tunnelRpcHandlers()[f.TUNNEL_OPEN_RPC_TYPE]({}, {})
    f.localDeviceId.mockResolvedValue('device')
    f.probeServer.mockResolvedValueOnce({ ok: false, fault: 'silent' })
    f.ensureServerTunnelEndpoint()
    await vi.waitFor(() => expect(open()).toEqual({
      error: { code: 'tunnel_unavailable', message: '远程隧道起不来:还没从后端问到用哪个中转' },
    }))
    f.probeServer.mockResolvedValueOnce({ ok: true, server: { relay: 'frp+wss://secret@gugu.example.com' } })
    f.ensureServerTunnelEndpoint()
    await vi.waitFor(() => expect(f.currentEndpoint()).toBe(f.endpoint))
    expect(f.probeServer.mock.calls[1]![0]).toBe('https://gugu.example.com')
    expect(f.startTunnelEndpoint.mock.calls[0]![0]).toMatchObject({
      relay: { serverAddr: 'gugu.example.com', serverPort: 443, token: 'secret', protocol: 'wss' },
    })
  })

  it('stops asking a backend that declares no relay', async () => {
    const f = setup(true, null)
    f.localDeviceId.mockResolvedValue('device')
    f.probeServer.mockResolvedValue({ ok: true, server: {} })
    f.ensureServerTunnelEndpoint()
    await vi.waitFor(() => expect(f.tunnelRpcHandlers()[f.TUNNEL_OPEN_RPC_TYPE]({}, {})).toEqual({
      error: { code: 'tunnel_unavailable', message: '这套后端没有配远程隧道的中转' },
    }))
    f.ensureServerTunnelEndpoint()
    expect(f.probeServer).toHaveBeenCalledTimes(1)
    expect(f.startTunnelEndpoint).not.toHaveBeenCalled()
  })
})
