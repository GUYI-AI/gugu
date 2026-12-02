import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

type Rpc = (payload: unknown, context: unknown) => unknown
type Endpoint = { rpcHandlers: () => Record<string, Rpc> }
type StartDeps = {
  localDeviceId: () => Promise<string | null>
  setTunnelEndpoint: (endpoint: Endpoint) => void
  setTunnelEndpointProblem: (problem: string) => void
}

function setup(SERVER_MODE: boolean) {
  const localDeviceId = vi.fn<() => Promise<string | null>>(async () => null)
  const runServerTunnelEndpointStart = vi.fn(async (_deps: StartDeps) => {})
  const ensureServerTunnelEndpointStarted = vi.fn(({ SERVER_MODE, startServerTunnelEndpoint }: {
    SERVER_MODE: boolean; startServerTunnelEndpoint: () => Promise<void>
  }) => {
    if (SERVER_MODE) void startServerTunnelEndpoint()
  })
  const source = readFileSync(new URL('../../../../apps/desktop/electron/main.ts', import.meta.url), 'utf8')
  const start = source.indexOf('const serverTunnelHost = createServerTunnelHost(')
  const binding = 'const { ensureServerTunnelEndpoint, tunnelRpcHandlers } = serverTunnelHost'
  const end = source.indexOf(binding, start)
  if (start < 0 || end < 0) throw new Error('Missing server tunnel wiring')
  const { outputText } = ts.transpileModule(source.slice(start, end + binding.length), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const TUNNEL_OPEN_RPC_TYPE = 'tunnel.open'
  const helper = readFileSync(new URL('../../../../apps/desktop/electron/server-tunnel-host.ts', import.meta.url), 'utf8')
  const factoryStart = helper.indexOf('export function createServerTunnelHost(')
  if (factoryStart < 0) throw new Error('Missing server tunnel host factory')
  const { outputText: helperJs } = ts.transpileModule(helper.slice(factoryStart), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const createServerTunnelHost = runInNewContext(`${helperJs}\nexports.createServerTunnelHost`, {
    exports: {}, TUNNEL_OPEN_RPC_TYPE, runServerTunnelEndpointStart,
    ensureServerTunnelEndpointStarted: (serverMode: boolean, startServerTunnelEndpoint: () => Promise<void>) =>
      ensureServerTunnelEndpointStarted({ SERVER_MODE: serverMode, startServerTunnelEndpoint }),
  })
  const host = runInNewContext(`${outputText}\nserverTunnelHost`, {
    SERVER_MODE, localDeviceId, deviceRuntimeHost: null, createServerTunnelHost,
  }) as {
    ensureServerTunnelEndpoint: () => void
    tunnelRpcHandlers: () => Record<string, Rpc>
    currentEndpoint: () => Endpoint | null
  }
  return { ...host, localDeviceId, runServerTunnelEndpointStart, TUNNEL_OPEN_RPC_TYPE }
}

describe('server tunnel host wiring', () => {
  it('leaves a desktop process without a server-side RPC or endpoint start', () => {
    const f = setup(false)
    expect(f.tunnelRpcHandlers()).toEqual({})
    f.ensureServerTunnelEndpoint()
    expect(f.runServerTunnelEndpointStart).not.toHaveBeenCalled()
  })

  it('reads the current failure and endpoint from a previously registered RPC', async () => {
    const f = setup(true)
    const start = f.tunnelRpcHandlers()[f.TUNNEL_OPEN_RPC_TYPE]
    const payload = { target: 'request' }
    const context = { origin: 'peer' }
    expect(f.currentEndpoint()).toBeNull()
    expect(start(payload, context)).toEqual({ error: { code: 'tunnel_unavailable', message: '远程隧道还在启动' } })
    f.ensureServerTunnelEndpoint()
    const deps = f.runServerTunnelEndpointStart.mock.calls[0][0]
    expect(f.localDeviceId).not.toHaveBeenCalled()
    f.localDeviceId.mockResolvedValueOnce('device')
    await expect(deps.localDeviceId()).resolves.toBe('device')
    deps.setTunnelEndpointProblem('late bridge problem')
    expect(start(payload, context)).toEqual({ error: { code: 'tunnel_unavailable', message: 'late bridge problem' } })
    const forward = vi.fn(() => ({ opened: true }))
    const endpoint = { rpcHandlers: () => ({ [f.TUNNEL_OPEN_RPC_TYPE]: forward }) }
    deps.setTunnelEndpoint(endpoint)
    expect(f.currentEndpoint()).toBe(endpoint)
    expect(start(payload, context)).toEqual({ opened: true })
    expect(forward).toHaveBeenCalledExactlyOnceWith(payload, context)
  })
})
