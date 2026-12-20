import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

function install(serverMode: boolean, closureReady = true, kind: 'server' | 'desktop' = 'server') {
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
  const callWindow = vi.fn(async (): Promise<unknown> => ({ result: [] }))
  class PasswordAccountNotShownError extends Error {}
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
    deviceKind: () => kind, callWindow, PASSWORD_WINDOW_CALL: 'password-window', WINDOW_ACCOUNT_NOT_SHOWN: 'not-shown', PasswordAccountNotShownError,
    process: { env: serverMode ? { GUGU_SERVER_MODE: '1' } : {} },
    mainWindow: null, SERVER_MODE: serverMode, desktopClosureBootReady: closureReady,
    desktopClosureHost: () => ({ isSealed }),
    createPasswordBetaPolicyReader, powerMonitor, appPresence,
    subscribeDesktopOwnerBroadcast: vi.fn(), supabase: {},
    makeIdentityClient: vi.fn(() => ({ rpc })),
    app: { getPath: () => 'user-data' },
  }
  const source = readFileSync(new URL('../../../../apps/desktop/electron/sessionpage-ready-stages.ts', import.meta.url), 'utf8')
  const start = source.indexOf('    installDesktopPasswordVaultHost({')
  const end = source.indexOf('\n  }\n', start)
  if (start < 0 || end < 0) throw new Error('Missing password vault host wiring')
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
  runInNewContext(outputText, { ...globals, state: globals, installDesktopPasswordVaultHost })
  return { ...globals, rpc, call, callWindow, isSealed, unsubscribePresence }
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

  // The desktop's own account process (accounts in their own processes): only the window of this computer keeps the
  // vault, asked over its link with this account named; its refusal for another account reaches the Agent as itself.
  it('asks the window of this computer over its own link (the window knows the account by it) when it is the desktop\'s account process', async () => {
    const f = install(true, true, 'desktop')
    const host = f.emdash.createServerPasswordAgent.mock.calls[0][0]
    expect(f.emdash.installPasswordBetaHost).not.toHaveBeenCalled()
    expect(await host.desktops()).toEqual(['this-device'])
    expect(f.crossMachine).not.toHaveBeenCalled()
    expect(await host.call('this-device', { op: 'list' }, new AbortController().signal)).toEqual({ result: [] })
    expect(f.callWindow).toHaveBeenCalledExactlyOnceWith('password-window', { op: 'list' })
    expect(f.call).not.toHaveBeenCalled()
    f.callWindow.mockRejectedValueOnce(Object.assign(new Error('window said no'), { code: 'not-shown' }))
    await expect(host.call('this-device', { op: 'list' }, new AbortController().signal)).rejects.toBeInstanceOf(f.PasswordAccountNotShownError)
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
