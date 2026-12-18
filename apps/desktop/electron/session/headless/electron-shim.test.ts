import { mkdtempSync, existsSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// file-logger 靠 app.setAppLogsPath 是否存在决定要不要落文件;无头替身必须提供它,否则宿主日志静默丢失。
describe('headless electron shim: app logs path', () => {
  let userData: string
  beforeEach(() => {
    userData = mkdtempSync(path.join(tmpdir(), 'gugu-headless-'))
    process.env.GUGU_TASK_HOST_USER_DATA = userData
  })
  afterEach(() => {
    delete process.env.GUGU_TASK_HOST_USER_DATA
    rmSync(userData, { recursive: true, force: true })
  })

  it('exposes setAppLogsPath and serves it back through getPath("logs")', async () => {
    const { app } = await import('./electron-shim')
    expect(typeof (app as { setAppLogsPath?: unknown }).setAppLogsPath).toBe('function')
    const target = path.join(userData, 'custom-logs')
    app.setAppLogsPath(target)
    expect(app.getPath('logs')).toBe(target)
    expect(existsSync(target)).toBe(true)
  })

  it('defaults to <userData>/logs when called without an argument', async () => {
    const { app } = await import('./electron-shim')
    app.setAppLogsPath()
    expect(app.getPath('logs')).toBe(path.join(app.getPath('userData'), 'logs'))
  })
})

// The shim does not guess where the app is: a cwd guess sent an account process's agent installs to a directory
// without the bundled resources. The launcher says the app path, version and whether it is a packaged desktop.
describe('headless electron shim: launcher facts', () => {
  afterEach(() => { vi.unstubAllEnvs() })

  it('refuses to answer what the launcher did not say', async () => {
    vi.stubEnv('GUGU_TASK_HOST_APP_PATH', '')
    vi.stubEnv('GUGU_TASK_HOST_VERSION', '')
    vi.stubEnv('GUGU_TASK_HOST_PACKAGED', '')
    const { app } = await import('./electron-shim')
    expect(() => app.getAppPath()).toThrow('GUGU_TASK_HOST_APP_PATH is not set')
    expect(() => app.getVersion()).toThrow('GUGU_TASK_HOST_VERSION is not set')
    expect(() => app.isPackaged).toThrow('GUGU_TASK_HOST_PACKAGED is not set')
    vi.stubEnv('GUGU_TASK_HOST_PACKAGED', 'yes')
    expect(() => app.isPackaged).toThrow('must be 0 or 1')
  })

  it('answers with what the launcher said', async () => {
    vi.stubEnv('GUGU_TASK_HOST_APP_PATH', '/opt/Gugu/resources/app.asar')
    vi.stubEnv('GUGU_TASK_HOST_VERSION', '9.8.7')
    vi.stubEnv('GUGU_TASK_HOST_PACKAGED', '1')
    const { app } = await import('./electron-shim')
    expect(app.getAppPath()).toBe('/opt/Gugu/resources/app.asar')
    expect(app.getVersion()).toBe('9.8.7')
    expect(app.isPackaged).toBe(true)
    vi.stubEnv('GUGU_TASK_HOST_PACKAGED', '0')
    expect(app.isPackaged).toBe(false)
  })
})

// No image decoder headless: every image is empty and encodes to nothing, so no caller takes the input bytes for its own
// encoding (an upload's preview, a shrunk image, a dropped HEIC saved as .png).
describe('headless electron shim: nativeImage', () => {
  it('reads every image as empty and hands no bytes back', async () => {
    const { nativeImage } = await import('./electron-shim')
    const image = nativeImage.createFromBuffer(Buffer.from([1, 2, 3]))
    expect(image.isEmpty()).toBe(true)
    expect(image.toPNG().length).toBe(0)
    expect(image.toJPEG().length).toBe(0)
    expect(image.resize({ width: 32, height: 32, quality: 'best' }).isEmpty()).toBe(true)
  })
})

// What main reads off `electron`, by export and member, in every file outside tests. Imports by name (aliases too),
// `import * as`, and `await import('electron')`, in either quote. A local declared with the same name (a parameter `app`,
// a `const session = …`) shadows the import in that file, so a shadowed name is not read there. Not read: `require`, a
// default import, and members read after an export is passed into a function.
function electronMembersUsed(root: string): Map<string, string[]> {
  const used = new Map<string, string[]>()
  for (const file of readdirSync(root, { recursive: true, encoding: 'utf8' })) {
    if (!file.endsWith('.ts') || file.endsWith('.test.ts') || file.endsWith('.d.ts') || file.includes('test-support')) continue
    for (const key of electronMembersIn(readFileSync(path.join(root, file), 'utf8'))) used.set(key, [...(used.get(key) ?? []), file])
  }
  return used
}

function electronMembersIn(text: string): Set<string> {
  const used = new Set<string>()
  const from = String.raw`from\s*['"]electron['"]`
  // Comments and string literals name members they do not read (a command id 'app.navigateBack', a host '.gugu-app.invalid').
  const source = text
    .replace(/\/\*[\s\S]*?\*\/|(?<![:'"`\\])\/\/.*$/gm, '')
    .replace(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/g, literal => /^['"]electron['"]$/.test(literal) ? literal : "''")
  const locals = new Map<string, string>()
  const named = (list: string, separator: RegExp) => {
    for (const part of list.split(',').map(item => item.trim()).filter(item => item && !item.startsWith('type '))) {
      const [exported, local = exported] = part.split(separator).map(item => item.trim())
      locals.set(local, exported)
    }
  }
  for (const match of source.matchAll(new RegExp(String.raw`import\s*\{([^}]*)\}\s*${from}`, 'g'))) named(match[1], /\s+as\s+/)
  for (const match of source.matchAll(/\{([^}]*)\}\s*=\s*await\s+import\(\s*['"]electron['"]\s*\)/g)) named(match[1], /\s*:\s*/)
  const namespaces = [
    ...source.matchAll(new RegExp(String.raw`import\s+\*\s+as\s+(\w+)\s+${from}`, 'g')),
    ...source.matchAll(/(?:const|let)\s+(\w+)\s*=\s*await\s+import\(\s*['"]electron['"]\s*\)/g),
  ].map(match => match[1])
  // Without the imports themselves: `const { app } = await import('electron')` declares no local that shadows it.
  const body = source.replace(/^\s*import\b[^;]*?['"][^'"]+['"];?\s*$/gms, '')
    .replace(/(?:const|let)\s*(?:\{[^}]*\}|\w+)\s*=\s*await\s+import\(\s*['"]electron['"]\s*\)/g, '')
  // Shadowed by a declaration of its own name: `const app = …`, `const { app } = …`, a function or class of that name, or a
  // parameter (`(app) =>`, `app =>`, `function f(app)`). Passing it on (`fn(app)`) is a read, not a shadow.
  const parameters = [
    ...body.matchAll(/\(([^()]*)\)\s*(?::[^=;{}]*)?=>/g),
    ...body.matchAll(/\bfunction\b[^(]*\(([^)]*)\)/g),
  ].map(match => match[1])
  const shadowed = (name: string) => new RegExp(String.raw`\b(?:const|let|var|function|class)\s+${name}\b|\b(?:const|let|var)\s*\{[^}]*\b${name}\b[^}]*\}\s*=|(?<![\w.])${name}\s*=>`).test(body)
    || parameters.some(list => new RegExp(String.raw`(?:^|[,{]\s*)${name}\s*(?:[:,=?)}]|$)`).test(list.trim()))
  for (const [local, exported] of locals) {
    if (shadowed(local)) continue
    for (const match of body.matchAll(new RegExp(String.raw`(?<![\w.])${local}\.(\w+)`, 'g'))) used.add(`${exported}.${match[1]}`)
  }
  for (const namespace of namespaces) {
    for (const match of body.matchAll(new RegExp(String.raw`(?<![\w.])${namespace}\.(\w+)\.(\w+)`, 'g'))) used.add(`${match[1]}.${match[2]}`)
  }
  return used
}

// Read only in a renderer (preloads): no shim stands in for them.
const RENDERER_ONLY = new Set(['ipcRenderer', 'contextBridge', 'webUtils'])
/**
 * Members main reads that a shim lacks, each on a path a server never takes. Keep the reason with the entry: an entry
 * whose path a server can reach is a gap to fill on the shim instead.
 */
const WINDOW_ONLY: Record<string, string> = {
  'app.configureWebAuthn': 'Touch ID passkeys: mac-webauthn-host.ts returns first under GUGU_SERVER_MODE',
  'webContents.fromFrame': 'Touch ID passkeys: mac-webauthn-host.ts returns first under GUGU_SERVER_MODE',
  'app.userAgentFallback': 'browser-user-agent-bootstrap.ts sets it only outside GUGU_SERVER_MODE; only main.ts loads it',
  'nativeImage.createFromBitmap': 'the tray: desktop-ready-stages.ts starts it in launchDesktop, never on a server',
  'nativeImage.createFromPath': 'the tray: desktop-ready-stages.ts starts it in launchDesktop, never on a server',
  'screen.getDisplayMatching': 'the main window (not created under SERVER_MODE) and App surfaces (app-surface-host.ts throws first under GUGU_SERVER_MODE)',
  'screen.screenToDipRect': 'App surfaces: appSurfaceScreen throws first under GUGU_SERVER_MODE (app-surface-host.ts)',
  'shell.trashItem': 'device actions: a server builds no action families (device-actions/runtime.ts)',
  'powerMonitor.getSystemIdleTime': 'install-database-maintenance.ts asks whether it is a function before calling it',
}

function shimGaps(shim: Record<string, unknown>, used: Map<string, string[]>): string[] {
  const gaps: string[] = []
  for (const key of used.keys()) {
    const [exported, member] = key.split('.')
    if (RENDERER_ONLY.has(exported) || key in WINDOW_ONLY) continue
    const object = shim[exported] as Record<string, unknown> | undefined
    // `in` first: a getter answers only inside the process that has its launcher facts (app.isPackaged). The server's
    // app is a proxy whose extras only its get trap knows.
    if (object === undefined || !(member in object) && Reflect.get(object, member) === undefined) gaps.push(`${key} (${used.get(key)![0]})`)
  }
  return gaps.sort()
}

// The server boots main on these shims. A member main reads that a shim lacks fails where it is read, as the server's
// file reads did: they ask `net.isOnline()` after a failed request, and failed with "electron.net.isOnline is not a
// function" in place of their own error.
describe('electron shims: every member main reads', () => {
  const root = path.join(import.meta.dirname, '..', '..')
  const used = electronMembersUsed(root)

  it('finds what main reads, through every way main imports electron', () => {
    expect(used.has('net.isOnline')).toBe(true)
    expect(used.has('app.getPath')).toBe(true)
    // main.ts passes app on (`watchDesktopChildProcesses(app, …)`): an argument is no shadow, its own reads still count.
    expect(used.get('app.setAboutPanelOptions')).toContain('main.ts')
  })

  it('reads every way main imports electron, and only a declaration shadows it', () => {
    expect([...electronMembersIn(`import { app as host } from "electron"\nhost.quit()`)]).toEqual(['app.quit'])
    expect([...electronMembersIn(`const { app } = await import('electron')\napp.quit()`)]).toEqual(['app.quit'])
    expect([...electronMembersIn(`const electron = await import('electron')\nelectron.app.quit()`)]).toEqual(['app.quit'])
    expect([...electronMembersIn(`import { app } from 'electron'\nwatch(app)\napp.quit()`)]).toEqual(['app.quit'])
    expect([...electronMembersIn(`import { app } from 'electron'\nconst f = (app: App) => app.quit()`)]).toEqual([])
  })

  it('the server shim has every member main reads', async () => {
    const shim = (await import('../../server/server-electron-shim')).default as Record<string, unknown>
    expect(shimGaps(shim, used)).toEqual([])
  })

  it('the headless shim has every member the session code it hosts reads', async () => {
    const shim = await import('./electron-shim') as Record<string, unknown>
    const hosted = new Map([...used].map(([key, files]) => [key, files.filter(file => file.startsWith('session' + path.sep))] as const)
      .filter(([, files]) => files.length > 0))
    expect(shimGaps(shim, hosted)).toEqual([])
  })

  it('lists only members that are still read and missing from a shim', async () => {
    const shims = [(await import('../../server/server-electron-shim')).default, await import('./electron-shim')] as Record<string, unknown>[]
    for (const key of Object.keys(WINDOW_ONLY)) {
      const [exported, member] = key.split('.')
      expect(used.has(key), key).toBe(true)
      const missing = shims.some(shim => {
        const object = (shim[exported] ?? {}) as object
        return !(member in object) && Reflect.get(object, member) === undefined
      })
      expect(missing, key).toBe(true)
    }
  })
})

describe('headless electron shim: net', () => {
  it('is online while an interface other than loopback or link-local has an address', async () => {
    const os = await import('node:os')
    const { net } = await import('./electron-shim')
    const nic = (address: string, internal = false) => ({ address, internal, family: address.includes(':') ? 'IPv6' : 'IPv4' })
    const interfaces = vi.spyOn(os.default, 'networkInterfaces')
    interfaces.mockReturnValue({ lo: [nic('127.0.0.1', true), nic('::1', true)], eth0: [nic('169.254.3.4'), nic('fe80::1')] } as never)
    expect(net.isOnline()).toBe(false)
    interfaces.mockReturnValue({ lo: [nic('127.0.0.1', true)], eth0: [nic('192.168.1.20')] } as never)
    expect(net.isOnline()).toBe(true)
    interfaces.mockRestore()
  })
})

// The server boots on this shim: every session hook main installs must exist on it (regressed in 7dec44fdf4, where the
// preview protocol's claim on the default session's onBeforeRequest threw and the server exited at boot).
describe('headless electron shim: session hooks main installs', () => {
  it('has every webRequest hook the main process uses', async () => {
    const { session } = await import('./electron-shim')
    const root = path.join(import.meta.dirname, '..', '..')
    const used = new Set<string>()
    for (const file of readdirSync(root, { recursive: true, encoding: 'utf8' })) {
      if (!file.endsWith('.ts') || file.endsWith('.test.ts')) continue
      for (const match of readFileSync(path.join(root, file), 'utf8').matchAll(/webRequest\.(on[A-Za-z]+)/g)) used.add(match[1])
    }
    expect(used.size).toBeGreaterThan(0)
    const hooks = session.defaultSession.webRequest as Record<string, unknown>
    expect([...used].filter((hook) => typeof hooks[hook] !== 'function')).toEqual([])
  })

  it('setupPreviewProtocol installs on the headless default session without throwing', async () => {
    vi.resetModules()
    vi.doMock('electron', () => import('./electron-shim'))
    const { setupPreviewProtocol } = await import('../main/core/files/preview-protocol')
    expect(() => setupPreviewProtocol()).not.toThrow()
    vi.doUnmock('electron')
  })
})

// The desktop's account process: its key comes from the window and stays in memory; no key file is read or written.
describe('headless electron shim: a host-supplied secret key', () => {
  let userData: string
  beforeEach(() => {
    vi.resetModules()
    userData = mkdtempSync(path.join(tmpdir(), 'gugu-headless-key-'))
    process.env.GUGU_TASK_HOST_USER_DATA = userData
  })
  afterEach(() => {
    delete process.env.GUGU_TASK_HOST_USER_DATA
    rmSync(userData, { recursive: true, force: true })
  })

  it('encrypts with the given key and writes no key file', async () => {
    const { safeStorage, useHostSecretKey } = await import('./electron-shim')
    const key = Buffer.alloc(32, 7)
    useHostSecretKey(key)
    const sealed = safeStorage.encryptString('secret')
    expect(safeStorage.decryptString(sealed)).toBe('secret')
    expect(existsSync(path.join(userData, 'task-host-secret.key'))).toBe(false)
    vi.resetModules()
    const again = await import('./electron-shim')
    again.useHostSecretKey(Buffer.alloc(32, 7))
    expect(again.safeStorage.decryptString(sealed)).toBe('secret')
  })

  it('refuses a key of the wrong size and a second key', async () => {
    const { useHostSecretKey } = await import('./electron-shim')
    expect(() => useHostSecretKey(Buffer.alloc(16))).toThrow('32 bytes')
    useHostSecretKey(Buffer.alloc(32, 1))
    expect(() => useHostSecretKey(Buffer.alloc(32, 2))).toThrow('already in use')
  })
})
