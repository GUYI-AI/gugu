import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

function install(serverMode: boolean, closureReady = true) {
  const emdash = {
    createServerPasswordAgent: vi.fn((_host: {
      desktops: () => Promise<string[]>
      ownerId: () => Promise<string | null>
      thisDevice: () => Promise<string>
      call: (device: string, payload: object, signal: AbortSignal) => Promise<unknown>
    }) => 'server-agent'),
    installPasswordBetaHost: vi.fn(),
    passwordBetaAgent: 'desktop-agent',
  }
  const getSessionpageAuth = vi.fn<() => Promise<{ userId: string; accessToken: string } | null>>()
    .mockResolvedValue({ userId: 'owner', accessToken: 'test-access' })
  const localDeviceId = vi.fn<() => Promise<string | null>>().mockResolvedValue('this-device')
  const bindPasswordBetaAgent = vi.fn()
  const isSealed = vi.fn(async () => false)
  const listDeviceRows = vi.fn(async () => [
    { kind: 'desktop', this_machine: false, online: false, device_id: 'offline' },
    { kind: 'desktop', this_machine: true, online: true, device_id: 'self' },
    { kind: 'server', this_machine: false, online: true, device_id: 'another-server' },
    { kind: 'desktop', this_machine: false, online: true, device_id: 'online' },
  ])
  const crossMachine = vi.fn(() => ({ listDeviceRows }))
  const rpc = vi.fn(async () => ({ data: 'round-trip', error: null }))
  const call = vi.fn()
  const getSystemIdleState = vi.fn(() => 'unknown')
  const unsubscribePresence = vi.fn()
  const powerMonitor = { getSystemIdleState, on: vi.fn(), removeListener: vi.fn() }
  const appPresence = { subscribe: vi.fn(() => unsubscribePresence) }
  const createPasswordBetaPolicyReader = vi.fn(() => 'policy-reader')
  const globals = {
    deviceActionsRuntime: vi.fn(),
    notifyPasswordVault: vi.fn(),
    emdash, getSessionpageAuth, localDeviceId, bindPasswordBetaAgent, crossMachine,
    crossMachineRequester: { call }, PASSWORD_AGENT_RPC: 'password-agent',
    process: { env: serverMode ? { GUGU_SERVER_MODE: '1' } : {} },
    mainWindow: null, SERVER_MODE: serverMode, desktopClosureBootReady: closureReady,
    desktopClosureHost: () => ({ isSealed }),
    createPasswordBetaPolicyReader, powerMonitor, appPresence,
    subscribeDesktopOwnerBroadcast: vi.fn(), supabase: {},
    makeIdentityClient: vi.fn(() => ({ rpc })),
    app: { getPath: () => 'user-data' },
  }
  const source = readFileSync(new URL('../../../../apps/desktop/electron/main.ts', import.meta.url), 'utf8')
  const anchor = source.indexOf('    const getSessionpageAuth = mainAccount.sessionpageAuth')
  const start = source.indexOf('    installDesktopPasswordVaultHost({', anchor)
  const end = source.indexOf('    sessionpageArchival =', start)
  if (anchor < 0 || start < 0 || end < 0) throw new Error('Missing password vault host wiring')
  const { outputText } = ts.transpileModule(source.slice(start, end), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const helper = readFileSync(new URL('../../../../apps/desktop/electron/password-vault/desktop-host-wiring.ts', import.meta.url), 'utf8')
  const { outputText: helperJs } = ts.transpileModule(helper, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const installDesktopPasswordVaultHost = runInNewContext(`${helperJs}\nexports.installDesktopPasswordVaultHost`, {
    process: globals.process, exports: {}, require: () => globals,
  })
  runInNewContext(outputText, { ...globals, installDesktopPasswordVaultHost })
  return { ...globals, rpc, call, isSealed, unsubscribePresence }
}

describe('password vault host wiring', () => {
  it('uses the server agent with eligible desktop rows in online-first order', async () => {
    const f = install(true)
    const host = f.emdash.createServerPasswordAgent.mock.calls[0][0]
    expect(f.bindPasswordBetaAgent).toHaveBeenCalledExactlyOnceWith('server-agent')
    expect(f.emdash.installPasswordBetaHost).not.toHaveBeenCalled()
    expect(await host.desktops()).toEqual(['online', 'offline'])
    expect(await host.ownerId()).toBe('owner')
    f.getSessionpageAuth.mockResolvedValue(null)
    expect(await host.ownerId()).toBeNull()
    expect(await host.thisDevice()).toBe('this-device')
    f.localDeviceId.mockResolvedValue(null)
    await expect(host.thisDevice()).rejects.toThrow('not registered')
    const signal = new AbortController().signal
    await host.call('online', { kind: 'mock' }, signal)
    expect(f.call).toHaveBeenCalledExactlyOnceWith('online', 'password-agent', { kind: 'mock' }, { timeoutMs: 20_000, signal })
  })

  it('keeps a sealed account out of the desktop vault and subscribes and unsubscribes native presence', async () => {
    const f = install(false)
    const host = f.emdash.installPasswordBetaHost.mock.calls[0][0]
    expect(f.bindPasswordBetaAgent).toHaveBeenCalledExactlyOnceWith('desktop-agent')
    expect(f.emdash.createServerPasswordAgent).not.toHaveBeenCalled()
    expect(f.createPasswordBetaPolicyReader).toHaveBeenCalledExactlyOnceWith(f.getSessionpageAuth)
    expect(await host.account()).toBe('owner')
    f.isSealed.mockResolvedValue(true)
    expect(await host.account()).toBeNull()
    expect(await host.rpc('mock-rpc', {})).toBe('round-trip')
    expect(f.makeIdentityClient).toHaveBeenCalledExactlyOnceWith('test-access')
    expect(host.presence()).toBe('idle')
    f.powerMonitor.getSystemIdleState.mockReturnValue('locked')
    expect(host.presence()).toBe('locked')
    const listener = vi.fn()
    const dispose = host.atMachine(listener)
    expect(f.powerMonitor.on).toHaveBeenCalledExactlyOnceWith('unlock-screen', listener)
    dispose()
    expect(f.unsubscribePresence).toHaveBeenCalledTimes(1)
    expect(f.powerMonitor.removeListener).toHaveBeenCalledExactlyOnceWith('unlock-screen', listener)
  })

  it('defers the closure lookup until closure boot is ready', async () => {
    const f = install(false, false)
    const host = f.emdash.installPasswordBetaHost.mock.calls[0][0]
    expect(await host.account()).toBe('owner')
    expect(f.isSealed).not.toHaveBeenCalled()
  })
})
