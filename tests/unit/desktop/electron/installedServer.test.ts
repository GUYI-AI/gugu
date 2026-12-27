// @vitest-environment node
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { applyInstalledServer, installedOrigin, installedServerPath } from '../../../../apps/desktop/electron/installed-server'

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
