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

// The server boots on this shim and main's file reads ask `net.isOnline()` after a failed request: missing, every such
// read failed with "electron.net.isOnline is not a function" in place of its own error.
describe('headless electron shim: net', () => {
  it('has every net member main uses', async () => {
    const { net } = await import('./electron-shim')
    const root = path.join(import.meta.dirname, '..', '..')
    const used = new Set<string>()
    for (const file of readdirSync(root, { recursive: true, encoding: 'utf8' })) {
      if (!file.endsWith('.ts') || file.endsWith('.test.ts')) continue
      const source = readFileSync(path.join(root, file), 'utf8')
      if (!/import\s*\{[^}]*\bnet\b[^}]*\}\s*from\s*'electron'/.test(source)) continue
      for (const match of source.matchAll(/\bnet\.([A-Za-z]+)/g)) used.add(match[1])
    }
    expect(used).toContain('isOnline')
    expect([...used].filter((member) => typeof (net as Record<string, unknown>)[member] !== 'function')).toEqual([])
  })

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
