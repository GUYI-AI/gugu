import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

function installForTest() {
  type Reader = (pids: number[]) => Promise<Map<number, number>>
  const startResourceMonitor = vi.fn<(_reader: () => Reader | null) => Promise<void>>(async () => {})
  const call = vi.fn(async () => ({ footprints: { '42': 4096, '81': 1024 } }))
  const macHelper = vi.fn<() => { call: typeof call } | null>(() => null)
  const ungrantedGroup = vi.fn(() => true)
  const connect = vi.fn(async () => ({ ok: true }))
  const getSettings = vi.fn(async () => ({ enabled: true }))
  const warn = vi.fn()
  const createLogger = () => ({ warn })
  const emdashBoot = Promise.withResolvers<void>()
  const source = readFileSync(new URL('../../../../apps/desktop/electron/main.ts', import.meta.url), 'utf8')
  const startup = source.indexOf('void startResourceMonitor(')
  const startupEnd = source.indexOf('\nfunction deviceActionsRuntime(', startup)
  const settings = source.indexOf("if (!(await appSettingsService.get('resourceMonitor')).enabled")
  const sync = source.lastIndexOf('void emdashBoot.then(', settings)
  const syncEnd = source.indexOf('\n    // session-life signs in', settings)
  expect(startup).toBeGreaterThanOrEqual(0)
  expect(startupEnd).toBeGreaterThan(startup)
  expect(sync).toBeGreaterThan(startupEnd)
  expect(syncEnd).toBeGreaterThan(settings)
  const { outputText } = ts.transpileModule(source.slice(startup, startupEnd) + source.slice(sync, syncEnd), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  })
  runInNewContext(outputText, {
    startResourceMonitor, deviceActionsRuntimeInstance: { macHelper },
    deviceActionsRuntime: () => ({ ungrantedGroup, connect }),
    emdashBoot: emdashBoot.promise, appSettingsService: { get: getSettings }, createLogger,
  })
  return { startResourceMonitor, macHelper, call, emdashBoot, getSettings, ungrantedGroup, connect, warn }
}

describe('desktop resource monitor wiring', () => {
  it('looks up the current native helper lazily and maps footprint bytes by numeric pid', async () => {
    const f = installForTest()
    expect(f.startResourceMonitor).toHaveBeenCalledOnce()
    const [reader] = f.startResourceMonitor.mock.calls[0]
    expect(f.macHelper).not.toHaveBeenCalled()
    expect(reader()).toBeNull()
    f.macHelper.mockReturnValue({ call: f.call })
    const bytes = await reader()?.([42, 81])
    expect(bytes?.size).toBe(2)
    expect(bytes?.get(42)).toBe(4096)
    expect(bytes?.get(81)).toBe(1024)
    expect(f.call).toHaveBeenCalledWith('process.footprint', { pids: [42, 81] }, { timeoutMs: 5_000 })
  })

  it.each([[true, true, 1], [false, true, 0], [true, false, 0]] as const)(
    'connects perf only if the monitor is enabled (%s) and access is ungranted (%s)', async (enabled, ungranted, connections) => {
      const f = installForTest()
      f.getSettings.mockResolvedValue({ enabled })
      f.ungrantedGroup.mockReturnValue(ungranted)
      expect(f.getSettings).not.toHaveBeenCalled()
      f.emdashBoot.resolve()
      await new Promise<void>(resolve => setImmediate(resolve))
      expect(f.getSettings).toHaveBeenCalledWith('resourceMonitor')
      expect(f.connect).toHaveBeenCalledTimes(connections)
      if (connections) expect(f.connect).toHaveBeenCalledWith('perf')
    },
  )
})
