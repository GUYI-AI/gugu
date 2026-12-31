// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { applyDesktopApplicationIcon } from '../../../../apps/desktop/electron/application-icon'

const host = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
  windows: [] as object[],
  setAppUserModelId: vi.fn(),
}))
vi.mock('electron', () => ({
  app: {
    isPackaged: true, getAppPath: () => 'C:\\Apps\\Example\\resources\\app', getPath: () => 'C:\\Users\\a',
    setAppUserModelId: host.setAppUserModelId, on: vi.fn(),
    getFileIcon: async () => ({ isEmpty: () => false }),
  },
  BrowserWindow: { getAllWindows: () => host.windows },
  ipcMain: { handle: vi.fn() },
  nativeImage: { createFromPath: () => ({ isEmpty: () => false }) },
  shell: {},
}))
vi.mock('node:fs', () => ({
  mkdirSync: vi.fn(),
  readFileSync: () => JSON.stringify({
    name: 'example', productName: 'Example', guguWindowsAppId: 'org.example.app', description: 'Example client',
  }),
}))
vi.mock('../../../../apps/desktop/electron/app-state', () => ({
  readStateFile: () => host.state,
  writeStateFile: (_file: string, state: Record<string, unknown>) => { host.state = state },
}))
vi.mock('../../../../apps/desktop/electron/desktop-tray-host', () => ({ setWindowsTrayIcon: vi.fn() }))
vi.mock('../../../../apps/desktop/electron/windows-application-shortcuts', () => ({ updateWindowsApplicationShortcuts: vi.fn() }))
vi.mock('../../../../apps/desktop/electron/lib/logger', () => ({ createLogger: () => ({ error: vi.fn() }) }))
vi.mock('../../../../apps/desktop/shared/application-icons.json', () => ({ default: { icons: [{ id: 'alpha' }] } }))

const original = { platform: process.platform, execPath: process.execPath, resourcesPath: process.resourcesPath }
const define = (values: Record<string, unknown>) => {
  for (const [key, value] of Object.entries(values)) Object.defineProperty(process, key, { value, configurable: true })
}

beforeEach(() => {
  define({ platform: 'win32', execPath: 'C:\\Apps\\Example\\example.exe', resourcesPath: 'C:\\Apps\\Example\\resources' })
  vi.stubEnv('LOCALAPPDATA', 'C:\\Users\\a\\AppData\\Local')
  vi.stubEnv('GUGU_USER_DATA_DIR', '')
})
afterEach(() => { define(original); vi.unstubAllEnvs() })

it('paints the last choice before any window exists, and forgets it once the account returns to stock', async () => {
  await applyDesktopApplicationIcon('alpha')
  expect(host.state).toEqual({ icons: ['alpha'], current: 'alpha' })

  vi.resetModules()
  host.setAppUserModelId.mockClear()
  const restarted = await import('../../../../apps/desktop/electron/application-icon')
  const startup = restarted.applyDesktopApplicationIcon()
  // Synchronous: the first window is created straight after this call.
  expect(host.setAppUserModelId).toHaveBeenCalledWith('org.example.app')
  await startup

  await restarted.applyDesktopApplicationIcon('default')
  expect(host.state).toEqual({ icons: [] })
})
