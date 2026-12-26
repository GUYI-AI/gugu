import { readFileSync } from 'node:fs'
import { posix } from 'node:path'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

function setup() {
  const logger = { info: vi.fn(), warn: vi.fn() }
  const app = { getPath: () => 'server-user-data', once: vi.fn() }
  const localDeviceId = vi.fn<() => Promise<string | null>>().mockResolvedValue('device')
  const getAuth = vi.fn<() => Promise<{ userId: string } | null>>().mockResolvedValue({ userId: 'account' })
  const serverAuth = { getAuth, signedInUserId: () => 'account' }
  const stopUsage = vi.fn()
  const startServerUsageSync = vi.fn((_input: {
    identity: () => Promise<{ userId: string; deviceId: string } | null>
    snapshot: (request: object) => unknown
  }) => stopUsage)
  const usageLocalDaily = vi.fn(() => ({ data: 'usage' }))
  const bridge = {
    startSessionpageSearchBackfill: vi.fn(),
    emdashRpcRouter: { usage: { localDaily: usageLocalDaily } },
  }
  const loadEmdashBridge = vi.fn<() => typeof bridge | null>().mockReturnValue(bridge)
  const startActivity = vi.fn()
  const stopActivity = vi.fn()
  const createServerActivityHost = vi.fn(() => ({ start: startActivity, stop: stopActivity }))
  const markServerReady = vi.fn()
  const ownsHomeLock = vi.fn()
  const globals = {
    app, serverAuth, startServerUsageSync, localDeviceId, loadEmdashBridge, createServerActivityHost,
    createLogger: () => logger, supabase: { schema: vi.fn(() => 'public-client') },
    process: { env: { GUGU_SERVER_ACCOUNT: 'account' } },
    dataPath: posix.join,
    signalExit: { stopping: vi.fn() },
    killEnginesOnCrash: vi.fn(),
    startServerActivity: vi.fn(),
    stopServerActivity: vi.fn(),
  }
  const source = readFileSync(new URL('../../../../apps/desktop/electron/desktop-ready-stages.ts', import.meta.url), 'utf8')
  const start = source.indexOf('    return startDesktopServerRuntime({')
  const end = source.indexOf('\n  }', start)
  if (start < 0 || end < 0) throw new Error('Missing server startup wiring')
  const { outputText } = ts.transpileModule(`(async () => {\n${source.slice(start, end)}\n})()`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const helper = readFileSync(new URL('../../../../apps/desktop/electron/server/desktop-server-boot.ts', import.meta.url), 'utf8')
  const { outputText: helperJs } = ts.transpileModule(helper, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const startDesktopServerRuntime = runInNewContext(`${helperJs}\nexports.startDesktopServerRuntime`, {
    process: globals.process, exports: {}, require: () => ({ ...globals, markServerReady, ownsHomeLock }),
  })
  const run = (sessionHostBoot?: Promise<void>): Promise<void> => runInNewContext(outputText, {
    ...globals, sessionHostBoot, startDesktopServerRuntime,
    server: { serverAuth, localDeviceId, stopping: globals.signalExit.stopping, reap: globals.killEnginesOnCrash, bindActivity: vi.fn() },
  })
  return { run, ...globals, logger, getAuth, stopUsage, startActivity, stopActivity, usageLocalDaily, markServerReady, ownsHomeLock, bridge }
}

describe('server startup wiring', () => {
  it('waits for session boot before starting usage, search, and server activity in order', async () => {
    const f = setup()
    let finishBoot!: () => void
    const starting = f.run(new Promise<void>(resolve => { finishBoot = resolve }))
    expect(f.startServerUsageSync).not.toHaveBeenCalled()
    expect(f.startActivity).not.toHaveBeenCalled()
    finishBoot()
    await starting
    expect(f.app.once).toHaveBeenCalledExactlyOnceWith('will-quit', f.stopUsage)
    expect(f.createServerActivityHost).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      activityFile: 'server-user-data/activity.json', markServerReady: f.markServerReady, ownsHomeLock: f.ownsHomeLock,
    }))
    expect(f.startServerUsageSync.mock.invocationCallOrder[0]).toBeLessThan(f.bridge.startSessionpageSearchBackfill.mock.invocationCallOrder[0])
    expect(f.bridge.startSessionpageSearchBackfill.mock.invocationCallOrder[0]).toBeLessThan(f.startActivity.mock.invocationCallOrder[0])
    await expect(f.run()).rejects.toThrow('Session backend boot was not started')
    expect(f.startServerUsageSync).toHaveBeenCalledTimes(1)
  })

  it('reads the current server account and device for each usage sync', async () => {
    const f = setup()
    await f.run(Promise.resolve())
    const [usage] = f.startServerUsageSync.mock.calls[0]
    expect(await usage.identity()).toEqual({ userId: 'account', deviceId: 'device' })
    f.getAuth.mockResolvedValueOnce(null)
    f.getAuth.mockResolvedValueOnce({ userId: 'other-account' })
    expect(await usage.identity()).toBeNull()
    expect(await usage.identity()).toBeNull()
    f.localDeviceId.mockResolvedValueOnce(null)
    expect(await usage.identity()).toBeNull()
    expect(f.logger.info.mock.calls.slice(-3).map(([fields]) => fields)).toEqual([
      { reason: 'signed-out' }, { reason: 'account-mismatch' }, { reason: 'device-unavailable' },
    ])
    expect(usage.snapshot({ days: 1 })).toEqual({ data: 'usage' })
    f.loadEmdashBridge.mockReturnValue(null)
    expect(() => usage.snapshot({ days: 1 })).toThrow('Session backend unavailable for usage sync')
  })
})
