import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import type { AccountWindowCalls } from '../../../../apps/desktop/electron/account-ready'

function setup(SERVER_MODE: boolean) {
  const invalidate = vi.fn()
  const error = vi.fn()
  const createLogger = vi.fn(() => ({ error }))
  const provider = { label: 'server provider' }
  const createServerAuthProvider = vi.fn((_options: {
    supabaseUrl: string; anonKey: string; onAuthExpired: (message: string) => void
  }) => provider)
  const setTimeout = vi.fn((_run: () => void, _delay: number) => {})
  const getSupabaseUrl = vi.fn(() => 'https://test.invalid')
  const getSupabaseAnonKey = vi.fn(() => 'test-key')
  const process = { pid: 72, kill: vi.fn() }
  const SERVER_LOGIN_ACTION = 'signed-out-help'
  const serveAccountWindowCalls = vi.fn((_calls: AccountWindowCalls) => {})
  const powerMonitor = { emit: vi.fn() }
  const announceVoiceCallHere = vi.fn(async () => true)
  const recordDeviceSleep = vi.fn()
  const globals = {
    serveAccountWindowCalls, powerMonitor, announceVoiceCallHere, recordDeviceSleep,
    SERVER_MODE, createServerAuthProvider, getSupabaseUrl, getSupabaseAnonKey, SERVER_LOGIN_ACTION,
    createLogger, projectionDeviceRuntime: { invalidate }, process, setTimeout, stopAccountProcess: vi.fn(), serveAccountAuth: vi.fn(), readAuth: vi.fn(),
  }
  const source = readFileSync(new URL('../../../../apps/desktop/electron/main.ts', import.meta.url), 'utf8')
  const start = source.indexOf('if (SERVER_MODE) {\n  state.serverAuth =')
  const end = source.indexOf('const rendererAccountKnown =', start)
  if (start < 0 || end < 0) throw new Error('Missing server authentication wiring')
  const { outputText } = ts.transpileModule(`
    const state = { authProvider: null, serverAuth: null }
    const mainAccount = { adoptSource: (source) => { state.authProvider = source } }
    ${source.slice(start, end)}
    ;state
  `, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } })
  const helper = readFileSync(new URL('../../../../apps/desktop/electron/server/desktop-server-boot.ts', import.meta.url), 'utf8')
  const { outputText: helperJs } = ts.transpileModule(helper, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const createDesktopServerAuth = runInNewContext(`${helperJs}\nexports.createDesktopServerAuth`, {
    exports: {}, require: () => globals, process, setTimeout,
  })
  const bindings = runInNewContext(outputText, { ...globals, createDesktopServerAuth }) as { authProvider: unknown; serverAuth: unknown }
  return { ...globals, ...bindings, provider, invalidate, error }
}

describe('desktop server authentication wiring', () => {
  it('keeps server authentication uninitialized in the desktop process', () => {
    const f = setup(false)
    expect(f.authProvider).toBeNull()
    expect(f.serverAuth).toBeNull()
    expect(f.createServerAuthProvider).not.toHaveBeenCalled()
    expect(f.getSupabaseUrl).not.toHaveBeenCalled()
    expect(f.serveAccountWindowCalls).not.toHaveBeenCalled()
  })

  // The account process hosts the sessions; the window hears the computer and passes it on.
  it('takes the window\'s calls: a voice call, a sleep, and a wake on its own power monitor', async () => {
    const f = setup(true)
    const [calls] = f.serveAccountWindowCalls.mock.calls[0]
    await expect(calls.announceVoiceCall({ sessionId: 's', active: true, callId: 'c', prompt: 'p' })).resolves.toBe(true)
    expect(f.announceVoiceCallHere).toHaveBeenCalledExactlyOnceWith('s', true, 'c', 'p')
    const sleep = { since: 1, until: 2, source: 'native-power' as const }
    calls.deviceSlept(sleep)
    expect(f.recordDeviceSleep).toHaveBeenCalledExactlyOnceWith(sleep)
    calls.hostResumed()
    expect(f.powerMonitor.emit).toHaveBeenCalledExactlyOnceWith('resume')
  })

  it('adopts the provider and invalidates device projections before the delayed expiry exit', () => {
    const f = setup(true)
    expect(f.authProvider).toBe(f.provider)
    expect(f.serverAuth).toBe(f.provider)
    const [options] = f.createServerAuthProvider.mock.calls[0]
    expect(options).toMatchObject({ supabaseUrl: 'https://test.invalid', anonKey: 'test-key' })
    expect(f.invalidate).not.toHaveBeenCalled()
    expect(f.setTimeout).not.toHaveBeenCalled()
    options.onAuthExpired('expired')
    expect(f.invalidate).toHaveBeenCalledTimes(1)
    expect(f.createLogger).toHaveBeenCalledExactlyOnceWith('server/auth')
    expect(f.error).toHaveBeenCalledExactlyOnceWith({ message: 'expired' }, '登录已失效,需要重新登录:signed-out-help')
    expect(f.invalidate.mock.invocationCallOrder[0]).toBeLessThan(f.error.mock.invocationCallOrder[0])
    expect(f.error.mock.invocationCallOrder[0]).toBeLessThan(f.setTimeout.mock.invocationCallOrder[0])
    const [exit, delay] = f.setTimeout.mock.calls[0]
    expect(delay).toBe(1_000)
    expect(f.stopAccountProcess).not.toHaveBeenCalled()
    exit()
    expect(f.stopAccountProcess).toHaveBeenCalledOnce()
    expect(f.process.kill).not.toHaveBeenCalled()
  })
})
