import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import { MESSAGE_PREVIEW_EVENT } from '@gugu/session-core/session-record/message-preview'
import { deviceKind, isDesktopAccountProcess } from '../../../../apps/desktop/shared/device-kind'

type PreviewOptions = {
  preview: {
    resolveSessionId: (agent: string) => Promise<string | undefined>
    openPublisher: (topic: string) => unknown
  }
  projection: object
}

function loadDeviceRpcWiring() {
  const base = { dispose: vi.fn(), handlers: { session: vi.fn() } }
  const createSessionpageSessionDeviceRpcHandlers = vi.fn((_options?: PreviewOptions) => base)
  const passwordBetaRemoteHandlers = vi.fn(() => ({ vault: vi.fn() }))
  const readSessionpageOpenTarget = vi.fn<(_agent: string) => Promise<{ sessionId: string } | null>>().mockResolvedValue(null)
  const boundSessionIdByAgent = vi.fn(() => 'live')
  const state = { bridgeReady: true }
  const globals = {
    createLogger: () => ({ warn: vi.fn() }),
    loadEmdashBridge: () => state.bridgeReady ? { createSessionpageSessionDeviceRpcHandlers, passwordBetaRemoteHandlers } : null,
    projectionDeviceRuntime: { track: vi.fn((handlers: typeof base) => handlers), options: {} },
    readSessionpageOpenTarget,
    emdashAgentRegistry: { boundSessionIdByAgent },
    serverUpdateRpcHandlers: () => ({ upgrade: vi.fn() }),
    deviceActionsRuntime: () => ({ rpcHandlers: () => ({ action: vi.fn() }) }),
    tunnelRpcHandlers: () => ({ tunnel: vi.fn() }),
    desktopFiles: { handlers: vi.fn(() => ({ file: vi.fn() })) },
    process: { env: { GUGU_SERVER_MODE: '0', GUGU_DEVICE_KIND: 'desktop' } },
    deviceKind: (): string => deviceKind(globals.process.env),
    isDesktopAccountProcess: (): boolean => isDesktopAccountProcess(globals.process.env),
    windowDeviceRpc: vi.fn((types: string[]) => Object.fromEntries(types.map((type) => [type, vi.fn()]))),
    PASSWORD_AGENT_RPC: 'password.agent',
    PASSWORD_SAVE_CARD_RPC: 'password.save-card',
    MESSAGE_PREVIEW_EVENT,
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
  }) as (
    io?: { openTopicPublisher: (topic: string, event: string) => unknown },
  ) => typeof base
  return { createHandlers, createSessionpageSessionDeviceRpcHandlers, passwordBetaRemoteHandlers, boundSessionIdByAgent, base, state, ...globals }
}

describe('primary device RPC wiring', () => {
  it('fails before composing handlers if the session bridge cannot load', () => {
    const f = loadDeviceRpcWiring()
    f.state.bridgeReady = false
    expect(() => f.createHandlers()).toThrow('任务页桥未加载,设备 RPC 的会话处理器装不上')
    expect(f.desktopFiles.handlers).not.toHaveBeenCalled()
  })

  it('uses realtime preview and projection, resolves the persisted session first and keeps the base lifetime', async () => {
    const f = loadDeviceRpcWiring()
    const openTopicPublisher = vi.fn()
    const result = f.createHandlers({ openTopicPublisher })
    const options = f.createSessionpageSessionDeviceRpcHandlers.mock.calls[0]![0]!
    expect(options.projection).toBe(f.projectionDeviceRuntime.options)
    expect(result.dispose).toBe(f.base.dispose)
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

  it('keeps SSH dispatch independent of realtime and does not register a vault on servers', () => {
    const f = loadDeviceRpcWiring()
    f.process.env.GUGU_SERVER_MODE = '1'
    f.process.env.GUGU_DEVICE_KIND = 'server'
    const result = f.createHandlers()
    expect(f.createSessionpageSessionDeviceRpcHandlers).toHaveBeenCalledExactlyOnceWith(undefined)
    expect(f.desktopFiles.handlers).toHaveBeenCalledExactlyOnceWith('ssh')
    expect(f.passwordBetaRemoteHandlers).not.toHaveBeenCalled()
    expect(result.handlers).not.toHaveProperty('vault')
  })

  // The desktop's account process is the device a phone and the account's servers call; the vault stays in the window.
  it('hands a vault request to the window in the desktop account process', () => {
    const f = loadDeviceRpcWiring()
    f.process.env.GUGU_SERVER_MODE = '1'
    const result = f.createHandlers()
    expect(f.passwordBetaRemoteHandlers).not.toHaveBeenCalled()
    expect(f.windowDeviceRpc).toHaveBeenCalledExactlyOnceWith(['password.agent', 'password.save-card'])
    expect(Object.keys(result.handlers)).toEqual(expect.arrayContaining(['password.agent', 'password.save-card']))
  })
})
