// @vitest-environment node
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { applyInstalledServer, applyMacServerHint, installedOrigin, installedServerPath } from '../../../../apps/desktop/electron/installed-server'

let dir: string, path: string
const origin = 'https://team.example'
const connect = vi.fn(async (url: string) => ({ ok: true as const, server: { url, anonKey: 'test-only' } }))
const retry = vi.fn(async (_invalid: boolean) => false)

beforeEach(() => {
  vi.clearAllMocks()
  dir = mkdtempSync(join(tmpdir(), 'installed-origin-'))
  path = join(dir, 'server.txt')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

it('only takes the installer file from the platform user directory', () => {
  expect(installedServerPath('win32', 'local', 'config')).toBe(join('local', 'gugu-partner', 'server.txt'))
  expect(installedServerPath('linux', 'local', 'config')).toBe(join('config', 'gugu-partner', 'server.txt'))
  expect(installedServerPath('win32', undefined, 'config')).toBeUndefined()
  expect(installedServerPath('darwin', 'local', 'config')).toBeUndefined()
})

it('normalizes an origin and nothing else', () => {
  expect(installedOrigin('Team.example:8443')).toBe(origin + ':8443')
  expect(installedOrigin('https://team.example/\r\n')).toBe(origin)
  expect(installedOrigin('http://127.0.0.1:8765')).toBe('http://127.0.0.1:8765')
  for (const value of ['', 'file:///etc', 'http://team.example', 'https://a@team.example', 'team.example?q=1',
    'team-.example', '-team.example', '.example.com', 'a'.repeat(64) + '.example', 'team.example:0',
    'team.example/path', 'team.example#key', 'team.example\nsecond.example', 'team.example:99999']) {
    expect(installedOrigin(value), value).toBeNull()
  }
})

it('leaves a normal installation alone, then consumes one choice across an update or explicit leave', async () => {
  expect(await applyInstalledServer(path, false, connect, retry)).toBe('continue')
  expect(connect).not.toHaveBeenCalled()
  writeFileSync(path, 'team.example')
  expect(await applyInstalledServer(path, false, connect, retry)).toBe('restart')
  expect(existsSync(path)).toBe(false)
  expect(await applyInstalledServer(path, true, connect, retry)).toBe('continue')
  expect(await applyInstalledServer(path, false, connect, retry)).toBe('continue')
  expect(connect).toHaveBeenCalledExactlyOnceWith(origin)
  expect(retry).not.toHaveBeenCalled()
})

it('keeps a saved user choice and consumes the installer file even if the installer is rerun', async () => {
  writeFileSync(path, 'second.example')
  expect(await applyInstalledServer(path, true, connect, retry)).toBe('continue')
  expect(existsSync(path)).toBe(false)
  expect(connect).not.toHaveBeenCalled()
})

it('stays on the current server after a cancelled switch without offering a network retry', async () => {
  const stay = vi.fn(async () => ({ ok: false as const, fault: 'kept' as const }))
  writeFileSync(path, origin)
  await expect(applyInstalledServer(path, false, stay, retry)).resolves.toBe('continue')
  expect(existsSync(path)).toBe(false)

  const confirm = vi.fn(async () => true)
  const launch = () => applyMacServerHint(path, false, () => 'team.example', confirm, stay, retry)
  await expect(launch()).resolves.toBe('continue')
  await expect(launch()).resolves.toBe('continue')
  expect(confirm).toHaveBeenCalledOnce()
  expect(stay).toHaveBeenCalledTimes(2)
  expect(retry).not.toHaveBeenCalled()
})

it('never sends a malformed address and retains a failed attempt for the next launch', async () => {
  writeFileSync(path, 'team.example/invite')
  expect(await applyInstalledServer(path, false, connect, retry)).toBe('quit')
  expect(connect).not.toHaveBeenCalled()
  expect(retry).toHaveBeenCalledWith(true)
  writeFileSync(path, origin)
  const refuse = vi.fn(async () => ({ ok: false as const, fault: 'offline' as const }))
  expect(await applyInstalledServer(path, false, refuse, retry)).toBe('quit')
  expect(retry).toHaveBeenCalledWith(false)
  expect(readFileSync(path, 'utf8')).toBe(origin)
  expect(await applyInstalledServer(path, false, connect, retry)).toBe('restart')
})

it('offers the Mac domain before any request and keeps a single local receipt across upgrades', async () => {
  const receipt = join(dir, 'own-server', 'installer-seen')
  const read = vi.fn(() => 'TEAM.Example')
  const confirm = vi.fn(async (url: string) => {
    expect(url).toBe(origin)
    expect(connect).not.toHaveBeenCalled()
    return true
  })
  const launch = () => applyMacServerHint(receipt, false, read, confirm, connect, retry)
  expect(await launch()).toBe('restart')
  expect(connect).toHaveBeenCalledExactlyOnceWith(origin)
  expect(readFileSync(receipt, 'utf8')).toBe('')
  read.mockReturnValue('replacement.example')
  expect(await launch()).toBe('continue')
  expect(read).toHaveBeenCalledOnce()
  expect(confirm).toHaveBeenCalledOnce()
})

it('keeps a prior choice after leaving and never probes a declined domain', async () => {
  const decline = vi.fn(async () => false)
  const read = vi.fn(() => 'team.example')
  for (const saved of [true, false]) {
    const receipt = join(dir, String(saved))
    expect(await applyMacServerHint(receipt, saved, read, decline, connect, retry)).toBe('continue')
    expect(await applyMacServerHint(receipt, false, read, decline, connect, retry)).toBe('continue')
  }
  expect(read).toHaveBeenCalledOnce()
  expect(decline).toHaveBeenCalledOnce()
  expect(connect).not.toHaveBeenCalled()
})

it('only accepts one bare DNS name on the Mac application directory', async () => {
  const confirm = vi.fn(async () => true)
  expect(await applyMacServerHint(path, false, () => null, confirm, connect, retry)).toBe('continue')
  expect(retry).not.toHaveBeenCalled()
  for (const domain of ['', 'localhost', '127.0.0.1', 'https://team.example', 'team.example:443',
    'user@team.example', 'team.example/path', 'team.example\nsecond.example', 'team.example\n', 'a..example']) {
    expect(await applyMacServerHint(path, false, () => domain, confirm, connect, retry), domain).toBe('quit')
    expect(retry).toHaveBeenLastCalledWith(true)
  }
  expect(existsSync(path)).toBe(false)
  expect(connect).not.toHaveBeenCalled()
  expect(confirm).not.toHaveBeenCalled()
})

it('asks again if the bundle domain changes between retries', async () => {
  const confirm = vi.fn(async (_url: string) => true)
  const fail = vi.fn(async () => ({ ok: false as const, fault: 'offline' as const }))
  const read = vi.fn(() => 'second.example').mockReturnValueOnce('first.example')
  const again = vi.fn(async () => false).mockResolvedValueOnce(true)
  expect(await applyMacServerHint(path, false, read, confirm, fail, again)).toBe('quit')
  expect(confirm.mock.calls).toEqual([['https://first.example'], ['https://second.example']])
  expect(again).toHaveBeenLastCalledWith(false)
  expect(existsSync(path)).toBe(false)
})
