import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import { screenOf } from '../../../../apps/desktop/shared/device-kind'
import { MESSAGE_PREVIEW_EVENT } from '@gugu/session-core/session-record/message-preview'

type PreviewOptions = {
  preview: {
    resolveSessionId: (agent: string) => Promise<string | undefined>
    openPublisher: (topic: string) => unknown
  }
}

function loadDeviceRpcWiring() {
  const base = { dispose: vi.fn(), handlers: { session: vi.fn() } }
  const createSessionpageSessionDeviceRpcHandlers = vi.fn((_options?: PreviewOptions) => base)
  const passwordBetaRemoteHandlers = vi.fn(() => ({ vault: vi.fn() }))
  const device = { kind: 'desktop' }
  const readSessionpageOpenTarget = vi.fn<(_agent: string) => Promise<{ sessionId: string } | null>>().mockResolvedValue(null)
  const boundSessionIdByAgent = vi.fn(() => 'live')
  const state = { bridgeReady: true }
  const globals = {
    createLogger: () => ({ warn: vi.fn() }),
    loadEmdashBridge: () => state.bridgeReady ? { createSessionpageSessionDeviceRpcHandlers, passwordBetaRemoteHandlers } : null,
    readSessionpageOpenTarget,
    emdashAgentRegistry: { boundSessionIdByAgent },
    serverUpdateRpcHandlers: () => ({ upgrade: vi.fn() }),
    deviceActionsRuntime: () => ({ rpcHandlers: () => ({ action: vi.fn() }) }),
    tunnelRpcHandlers: () => ({ tunnel: vi.fn() }),
    desktopFiles: { handlers: vi.fn(() => ({ file: vi.fn() })) },
    process: { env: { GUGU_SERVER_MODE: '0' } },
    MESSAGE_PREVIEW_EVENT,
    screenOf: () => screenOf({ ...globals.process.env, GUGU_DEVICE_KIND: device.kind }),
    passwordWindowRelayHandlers: () => ({ relayed: vi.fn() }),
  }
  const source = readFileSync(new URL('../../../../apps/desktop/electron/sessionpage/primary-device-rpc-host.ts', import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const createHandlers = runInNewContext(`${outputText}\nexports.createPrimaryDeviceRpcHost(options)`, {
    require: () => globals,
    exports: {},
    process: globals.process,
    options: globals,
  }) as ((
    io?: { openTopicPublisher: (topic: string, event: string) => unknown },
  ) => typeof base) & { dispose: () => void }
  return { createHandlers, createSessionpageSessionDeviceRpcHandlers, passwordBetaRemoteHandlers, boundSessionIdByAgent, base, state, device, ...globals }
}

describe('primary device RPC wiring', () => {
  it('fails before composing handlers if the session bridge cannot load', () => {
    const f = loadDeviceRpcWiring()
    f.state.bridgeReady = false
    expect(() => f.createHandlers()).toThrow('任务页桥未加载,设备 RPC 的会话处理器装不上')
    expect(f.desktopFiles.handlers).not.toHaveBeenCalled()
  })

  it('uses realtime preview and resolves the persisted session first', async () => {
    const f = loadDeviceRpcWiring()
    const openTopicPublisher = vi.fn()
    const result = f.createHandlers({ openTopicPublisher })
    const options = f.createSessionpageSessionDeviceRpcHandlers.mock.calls[0]![0]!
    expect(Object.keys(result.handlers)).toEqual(['session', 'upgrade', 'action', 'tunnel', 'file', 'vault'])
    expect(f.desktopFiles.handlers).toHaveBeenCalledExactlyOnceWith('realtime')
    f.readSessionpageOpenTarget.mockResolvedValueOnce({ sessionId: 'persisted' })
    await expect(options.preview.resolveSessionId('agent')).resolves.toBe('persisted')
    expect(f.boundSessionIdByAgent).not.toHaveBeenCalled()
    await expect(options.preview.resolveSessionId('agent')).resolves.toBe('live')
    expect(f.boundSessionIdByAgent).toHaveBeenCalledExactlyOnceWith('agent')
    options.preview.openPublisher('topic')
    expect(openTopicPublisher).toHaveBeenCalledExactlyOnceWith('topic', MESSAGE_PREVIEW_EVENT)
  })

  // What a table holds for other computers (watched pictures, previews) closes with it, or with the app.
  it('disposes each table once, the ones still open at shutdown, and hands out none after that', () => {
    const f = loadDeviceRpcWiring()
    const first = f.createHandlers()
    f.createHandlers()
    first.dispose(); first.dispose()
    expect(f.base.dispose).toHaveBeenCalledTimes(1)
    f.createHandlers.dispose()
    expect(f.base.dispose).toHaveBeenCalledTimes(2)
    first.dispose(); f.createHandlers.dispose()
    expect(f.base.dispose).toHaveBeenCalledTimes(2)
    expect(() => f.createHandlers()).toThrow('Device RPC handlers are shut down')
  })

  it('keeps SSH dispatch independent of realtime and does not register a vault on servers', () => {
    const f = loadDeviceRpcWiring()
    f.process.env.GUGU_SERVER_MODE = '1'; f.device.kind = 'server'
    const result = f.createHandlers()
    expect(f.createSessionpageSessionDeviceRpcHandlers).toHaveBeenCalledExactlyOnceWith(undefined)
    expect(f.desktopFiles.handlers).toHaveBeenCalledExactlyOnceWith('ssh')
    expect(f.passwordBetaRemoteHandlers).not.toHaveBeenCalled()
    expect(result.handlers).not.toHaveProperty('vault')
    expect(result.handlers).not.toHaveProperty('relayed')
  })

  // The machine decides, not the process: an account's process on a computer is started as a server too, and its window has the vault.
  it('passes password requests on to the window in a computer\'s account process', () => {
    const f = loadDeviceRpcWiring()
    f.process.env.GUGU_SERVER_MODE = '1'
    const result = f.createHandlers()
    expect(result.handlers).toHaveProperty('relayed')
    expect(f.passwordBetaRemoteHandlers).not.toHaveBeenCalled()
  })
})
