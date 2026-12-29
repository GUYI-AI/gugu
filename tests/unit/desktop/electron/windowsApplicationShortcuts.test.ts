import type { ShortcutDetails } from 'electron'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { shouldChangeShortcut, updateWindowsApplicationShortcuts } from '../../../../apps/desktop/electron/windows-application-shortcuts'

const exe = 'C:\\Apps\\Example\\example.exe'
const install = {
  exe, appId: 'org.example.app', description: 'Example client', productName: 'Example Desktop',
}
const previous = 'C:\\Apps\\Example\\resources\\application-icons\\previous.ico'
const next = 'C:\\Apps\\Example\\resources\\application-icons\\next.ico'
const link: ShortcutDetails = {
  appUserModelId: install.appId, target: exe, cwd: 'C:\\Apps\\Example', description: install.description,
  args: '', icon: exe, iconIndex: 0,
}

describe('Windows application shortcut ownership', () => {
  it('accepts the installed link or a previously applied icon, including one removed in an update', () => {
    expect(shouldChangeShortcut({ ...link, target: exe.toUpperCase() }, install, false, [], next)).toBe(true)
    expect(shouldChangeShortcut({ ...link, icon: previous }, install, false, [previous], next)).toBe(true)
    expect(shouldChangeShortcut({ ...link, icon: next }, install, true, [next], next)).toBe(false)
  })

  it('recognizes Explorer pins without an explicit icon or description only in pin locations', () => {
    const pin = { ...link, icon: '', description: '' }
    expect(shouldChangeShortcut(pin, install, true, [], next)).toBe(true)
    expect(shouldChangeShortcut(pin, install, false, [], next)).toBe(false)
  })

  it('restores a recorded change to the executable and leaves user icons untouched', () => {
    const other = 'C:\\Local\\Example.ico'
    for (const pinned of [false, true]) {
      expect(shouldChangeShortcut({ ...link, icon: previous }, install, pinned, [previous], exe)).toBe(true)
      expect(shouldChangeShortcut({ ...link, icon: other }, install, pinned, [previous], exe)).toBe(false)
      expect(shouldChangeShortcut({ ...link, icon: other }, install, pinned, [], next)).toBe(false)
      expect(shouldChangeShortcut(link, install, pinned, [previous], exe)).toBe(false)
    }
  })

  const protectedLinks: Partial<ShortcutDetails>[] = [
    { appUserModelId: '' }, { appUserModelId: 'org.example.app.beta' },
    { target: 'D:\\Apps\\Example\\example.exe' }, { target: exe + '.other' },
    { args: '--profile=personal' }, { args: ' ' }, { cwd: 'D:\\Work' }, { description: 'Custom' },
    { icon: 'D:\\Personal.ico' }, { iconIndex: 1 }, { icon: previous },
  ]
  it.each(protectedLinks)('leaves a different identity, launch or user customization intact (%o)', changes => {
    for (const pinned of [true, false]) {
      expect(shouldChangeShortcut({ ...link, ...changes }, install, pinned, [], next)).toBe(false)
    }
  })
})

const { files, log } = vi.hoisted(() => ({
  files: { lstat: vi.fn(), realpath: vi.fn(), readdir: vi.fn() },
  log: { info: vi.fn(), warn: vi.fn() },
}))
vi.mock('node:fs/promises', () => files)
vi.mock('../../../../apps/desktop/electron/lib/logger', () => ({ createLogger: () => log }))

describe('Windows shortcut diagnostics', () => {
  const desktop = 'C:\\Users\\PrivateUser\\Desktop'
  const roaming = 'C:\\Users\\PrivateUser\\Roaming'
  const directory = { isDirectory: () => true }
  const file = { isFile: () => true, nlink: 1 }
  const secret = 'C:\\Users\\PrivateUser\\PrivateName.ico'

  beforeEach(() => {
    vi.clearAllMocks()
    files.realpath.mockImplementation(async (path: string) => path)
    files.readdir.mockResolvedValue([])
    files.lstat.mockImplementation(async (path: string) => {
      if (path.endsWith('example.lnk')) throw Object.assign(new Error(secret), { code: 'ENOENT' })
      return path.endsWith('.lnk') ? file : directory
    })
  })

  it('reports each failure before aggregation and still updates an independent link', async () => {
    const changed = new Set<string>()
    const read = vi.fn((path: string) => {
      if (path.startsWith(desktop + '\\')) throw Object.assign(new Error(secret), { code: secret })
      return { ...link, icon: changed.has(path) ? next : exe }
    })
    const write = vi.fn((path: string) => {
      if (path.includes('StartMenu')) changed.add(path)
      return !path.includes('Programs')
    })
    const result = updateWindowsApplicationShortcuts(
      { readShortcutLink: read, writeShortcutLink: write }, install, desktop, roaming, [], next,
    )
    const errors = [
      { area: 'desktop', candidate: 'product', operation: 'read-link' },
      { area: 'programs', candidate: 'product', operation: 'write-rejected' },
      { area: 'taskbar', candidate: 'product', operation: 'verification-mismatch' },
    ]
    await expect(result).rejects.toMatchObject({ name: 'AggregateError', errors })
    expect(write).toHaveBeenCalledTimes(3)
    expect(changed.size).toBe(1)
    expect(log.warn.mock.calls.map(([detail]) => detail)).toEqual(errors)
    expect(JSON.stringify(log.warn.mock.calls)).not.toContain('Private')
  })

  it('aggregates directory errors with a safe system code and continues checking other locations', async () => {
    files.readdir.mockRejectedValueOnce(Object.assign(new Error(secret), { code: 'EACCES' }))
    const read = vi.fn(() => ({ ...link, icon: next }))
    const result = updateWindowsApplicationShortcuts(
      { readShortcutLink: read, writeShortcutLink: vi.fn(() => false) }, install, desktop, roaming, [], next,
    )
    const error = { area: 'implicit', operation: 'list-directory', code: 'EACCES' }
    await expect(result).rejects.toMatchObject({ errors: [error] })
    expect(log.warn).toHaveBeenCalledWith(error, expect.any(String))
    expect(read).toHaveBeenCalledTimes(4)
    expect(JSON.stringify(log.warn.mock.calls)).not.toContain('Private')
  })

  it('records why a directory was skipped without resolving or disclosing a non-local path', async () => {
    files.realpath.mockImplementation(async (path: string) => path.endsWith('Programs') ? secret : path)
    const read = vi.fn(() => ({ ...link, args: '--separate' }))
    const write = vi.fn(() => true)
    await updateWindowsApplicationShortcuts(
      { readShortcutLink: read, writeShortcutLink: write }, install, '\\\\host\\PrivateName', roaming, [], next,
    )
    expect(files.lstat).not.toHaveBeenCalledWith('\\\\host\\PrivateName')
    expect(log.info.mock.calls.map(([detail]) => detail)).toEqual([
      { area: 'desktop', reason: 'non-local' }, { area: 'programs', reason: 'redirected' },
    ])
    expect(JSON.stringify(log.info.mock.calls)).not.toContain('Private')
    expect(write).not.toHaveBeenCalled()
  })
})
