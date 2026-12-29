import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import { RELAUNCH_EXIT_WATCHDOG_MS } from '../../../../apps/desktop/shared/account-switch'

function setup(dev = false, devRelaunchFile?: string) {
  const relaunchLogger = { warn: vi.fn(), info: vi.fn(), error: vi.fn() }
  const app = { relaunch: vi.fn(), quit: vi.fn() }
  const process = { env: { VITE_DEV_SERVER_URL: dev ? 'http://localhost:5173' : undefined, GUGU_DEV_RELAUNCH_FILE: devRelaunchFile }, pid: 19, kill: vi.fn(), argv: ['/gugu', '--flag'] }
  const writeFileSync = vi.fn()
  const unref = vi.fn()
  const setImmediate = vi.fn((_run: () => void) => {})
  const setTimeout = vi.fn((_run: () => void, _delay: number) => ({ unref }))
  const ipcMain = { handle: vi.fn((_channel: string, _run: () => unknown) => {}) }
  const globals = { relaunchLogger, app, process, setImmediate, setTimeout, ipcMain, writeFileSync, RELAUNCH_EXIT_WATCHDOG_MS }
  const source = readFileSync(new URL('../../../../apps/desktop/electron/main.ts', import.meta.url), 'utf8')
  const start = source.indexOf("ipcMain.handle('app:relaunch'")
  const end = source.indexOf('registerSessionpageShellIpcHandlers({', start)
  if (start < 0 || end < 0) throw new Error('Missing app relaunch route')
  const { outputText } = ts.transpileModule(source.slice(start, end), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const helper = readFileSync(new URL('../../../../apps/desktop/electron/desktop-relaunch.ts', import.meta.url), 'utf8')
  const { outputText: helperJs } = ts.transpileModule(helper, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const scheduleDesktopRelaunch = runInNewContext(`${helperJs}\nexports.scheduleDesktopRelaunch`, {
    ...globals, exports: {}, require: () => globals,
  })
  runInNewContext(outputText, { ...globals, scheduleDesktopRelaunch })
  const [channel, request] = ipcMain.handle.mock.calls[0]
  return { ...globals, channel, request, unref }
}

describe('desktop relaunch route', () => {
  it('acknowledges the IPC before relaunch and arms an unreferenced watchdog after quit', () => {
    const f = setup()
    expect(f.channel).toBe('app:relaunch')
    expect(f.request()).toBeUndefined()
    expect(f.app.relaunch).not.toHaveBeenCalled()
    expect(f.app.quit).not.toHaveBeenCalled()
    expect(f.setTimeout).not.toHaveBeenCalled()
    f.setImmediate.mock.calls[0][0]()
    expect(f.app.relaunch.mock.invocationCallOrder[0]).toBeLessThan(f.app.quit.mock.invocationCallOrder[0])
    expect(f.app.quit.mock.invocationCallOrder[0]).toBeLessThan(f.setTimeout.mock.invocationCallOrder[0])
    expect(f.relaunchLogger.warn).not.toHaveBeenCalled()
    const [watchdog, delay] = f.setTimeout.mock.calls[0]
    expect(delay).toBe(12_000)
    expect(f.unref).toHaveBeenCalledTimes(1)
    expect(f.process.kill).not.toHaveBeenCalled()
    watchdog()
    expect(f.process.kill).toHaveBeenCalledExactlyOnceWith(19, 'SIGKILL')
  })

  it('reports the dev server limitation and still takes the regular quit path', () => {
    const f = setup(true)
    f.request()
    f.setImmediate.mock.calls[0][0]()
    expect(f.relaunchLogger.warn).toHaveBeenCalledExactlyOnceWith({}, expect.stringContaining('vite dev server'))
    expect(f.app.relaunch).toHaveBeenCalledTimes(1)
    expect(f.app.quit).toHaveBeenCalledTimes(1)
  })

  it('asks the dev launcher for a new run instead of opening a window without its dev server', () => {
    const f = setup(true, '/relaunch/requested')
    f.request()
    f.setImmediate.mock.calls[0][0]()
    expect(f.writeFileSync).toHaveBeenCalledExactlyOnceWith('/relaunch/requested', '')
    expect(f.app.relaunch).not.toHaveBeenCalled()
    expect(f.app.quit).toHaveBeenCalledTimes(1)
    expect(f.relaunchLogger.warn).not.toHaveBeenCalled()
  })

  it('ignores the dev launcher file in a packaged app', () => {
    const f = setup(false, '/relaunch/requested')
    f.request()
    f.setImmediate.mock.calls[0][0]()
    expect(f.writeFileSync).not.toHaveBeenCalled()
    expect(f.app.relaunch).toHaveBeenCalledTimes(1)
  })
})
