import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

function setup(options: { devUrl?: string; devTools?: boolean; testMode?: boolean; themeBg?: string } = {}) {
  let state: Record<string, unknown> = { previous: 'preserved' }
  const window = {
    isDestroyed: vi.fn(() => false), setBackgroundColor: vi.fn(),
    loadURL: vi.fn(), webContents: { openDevTools: vi.fn() }, show: vi.fn(), focus: vi.fn(),
  }
  const dialog = { showMessageBox: vi.fn(async () => ({ response: 1 })) }
  const writeAppState = vi.fn((value: Record<string, unknown>) => { state = value })
  const globals = {
    windowAppearance: () => null,
    readAppState: () => state,
    writeAppState,
    tellHostPresentationChanged: vi.fn(),
    hostThemeColors: options.themeBg ? { '--em-background': options.themeBg } : undefined,
    BrowserWindow: { getAllWindows: () => [window] },
    mainWindow: window,
    IS_TEST_MODE: options.testMode ?? false,
    process: { env: { VITE_DEV_SERVER_URL: options.devUrl, GUGU_DEVTOOLS: options.devTools ? '1' : undefined } },
    dialog,
    hostCopy: () => ({ rendererCrash: { title: 'Crashed', detail: 'Crashes', reload: 'Reload', quit: 'Quit' } }),
    hostText: (text: string, { count }: { count: string }) => `${text}: ${count}`,
  }
  const source = readFileSync(new URL('../../../../apps/desktop/electron/main.ts', import.meta.url), 'utf8')
  const start = source.indexOf('const {\n  readWindowTone, windowBackground, syncWindowTone, loadMainWindowContents')
  const end = source.indexOf('const { maybeShowCloseToTrayHint,', start)
  if (start < 0 || end < 0) throw new Error('Missing main window presentation wiring')
  const helper = readFileSync(new URL('../../../../apps/desktop/electron/main-window-presentation.ts', import.meta.url), 'utf8')
  const compilerOptions = { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  const { outputText: helperJs } = ts.transpileModule(helper, { compilerOptions })
  const createMainWindowPresentation = runInNewContext(`${helperJs}\nexports.createMainWindowPresentation`, {
    process: globals.process, exports: {}, require: () => globals,
  })
  const { outputText } = ts.transpileModule(`${source.slice(start, end)}\n;({
    readWindowTone, syncWindowTone, loadMainWindowContents, askAfterRepeatedRendererCrashes, contentsRequested,
  })`, { compilerOptions })
  const presentation = runInNewContext(outputText, { ...globals, state: { mainWindow: window, hostThemeColors: globals.hostThemeColors }, createMainWindowPresentation }) as {
    readWindowTone: () => string
    syncWindowTone: (value: unknown) => void
    loadMainWindowContents: () => void
    contentsRequested: () => boolean
    askAfterRepeatedRendererCrashes: (count: number) => Promise<string>
  }
  return { ...globals, presentation }
}

describe('main window presentation', () => {
  it('defaults to light, persists a tone change once and updates every window on repeats', () => {
    const f = setup()
    expect(f.presentation.readWindowTone()).toBe('light')
    f.presentation.syncWindowTone('dark')
    f.presentation.syncWindowTone('dark')
    expect(f.writeAppState).toHaveBeenCalledExactlyOnceWith({ previous: 'preserved', windowTone: 'dark' })
    expect(f.tellHostPresentationChanged).toHaveBeenCalledTimes(1)
    expect(f.mainWindow.setBackgroundColor.mock.calls).toEqual([['#0f0f0f'], ['#0f0f0f']])
    f.presentation.syncWindowTone('invalid')
    expect(f.presentation.readWindowTone()).toBe('light')
    expect(f.mainWindow.setBackgroundColor).toHaveBeenLastCalledWith('#ffffff')
  })

  it("a theme pack's own --bg is the windows' background; a value Electron cannot take falls back to the tone's", () => {
    const themed = setup({ themeBg: '#0d1117' })
    themed.presentation.syncWindowTone('dark')
    expect(themed.mainWindow.setBackgroundColor).toHaveBeenLastCalledWith('#0d1117')
    const odd = setup({ themeBg: 'color-mix(in oklab, red, blue)' })
    odd.presentation.syncWindowTone('dark')
    expect(odd.mainWindow.setBackgroundColor).toHaveBeenLastCalledWith('#0f0f0f')
  })

  it('requests contents only for a live window and suppresses DevTools in test mode', () => {
    const f = setup({ devUrl: 'http://localhost:5173', devTools: true, testMode: true })
    f.mainWindow.isDestroyed.mockReturnValueOnce(true)
    f.presentation.loadMainWindowContents()
    expect(f.presentation.contentsRequested()).toBe(false)
    expect(f.mainWindow.loadURL).not.toHaveBeenCalled()
    f.presentation.loadMainWindowContents()
    expect(f.presentation.contentsRequested()).toBe(true)
    expect(f.mainWindow.loadURL).toHaveBeenCalledExactlyOnceWith('http://localhost:5173')
    expect(f.mainWindow.webContents.openDevTools).not.toHaveBeenCalled()
    const packaged = setup()
    packaged.presentation.loadMainWindowContents()
    expect(packaged.mainWindow.loadURL).toHaveBeenCalledExactlyOnceWith('gugu-app://app/index.html')
  })

  it('brings the window forward and quits only on the explicit crash-dialog choice', async () => {
    const f = setup()
    await expect(f.presentation.askAfterRepeatedRendererCrashes(4)).resolves.toBe('quit')
    expect(f.mainWindow.show.mock.invocationCallOrder[0]).toBeLessThan(f.dialog.showMessageBox.mock.invocationCallOrder[0])
    expect(f.mainWindow.focus.mock.invocationCallOrder[0]).toBeLessThan(f.dialog.showMessageBox.mock.invocationCallOrder[0])
    expect(f.dialog.showMessageBox).toHaveBeenCalledExactlyOnceWith(f.mainWindow, {
      type: 'error', message: 'Crashed', detail: 'Crashes: 4', buttons: ['Reload', 'Quit'], defaultId: 0, cancelId: -1,
    })
    f.dialog.showMessageBox.mockResolvedValueOnce({ response: -1 })
    await expect(f.presentation.askAfterRepeatedRendererCrashes(4)).resolves.toBe('reload')
  })
})
