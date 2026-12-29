// @vitest-environment node
// Moving to another server with a link to open there: handed to the restart once the server answered, kept nowhere.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeEach, expect, it, vi } from 'vitest'
import { HostLocaleStore, installHostLocaleStore } from '../../../apps/desktop/electron/host-locale-store'
import { ownServer, OWN_SERVER_ENV } from '@gugu/core/cloud/ownServer'
import { OWN_SERVER_CONNECT_CHANNEL, OWN_SERVER_LOOK_CHANNEL } from '../../../apps/desktop/shared/own-server'

const mocks = vi.hoisted(() => ({ root: '', handlers: new Map<string, (...args: unknown[]) => unknown>(), env: [] as NodeJS.ProcessEnv[], fetch: vi.fn(), dialog: vi.fn() }))
vi.mock('electron', () => ({
  dialog: { showMessageBox: mocks.dialog },
  app: { getPath: () => mocks.root, setPath: vi.fn(), quit: vi.fn(), relaunch: () => { mocks.env.push({ ...process.env }) } },
  ipcMain: { on: (channel: string, run: (...args: unknown[]) => unknown) => { mocks.handlers.set(channel, run) }, handle: (channel: string, run: (...args: unknown[]) => unknown) => { mocks.handlers.set(channel, run) } },
}))
vi.mock('@gugu/edition/shared', async original => {
  const actual = await original<typeof import('@gugu/edition/shared')>()
  return { ...actual, edition: { ...actual.edition, isAccountLink: (link: string) => link.includes('invitation_token') } }
})
vi.mock('@gugu/core/shared/egress', async original => ({ ...await original<typeof import('@gugu/core/shared/egress')>(), egress: { fetch: mocks.fetch } }))
vi.mock('../../../apps/desktop/electron/installed-server', async original => ({
  ...await original<typeof import('../../../apps/desktop/electron/installed-server')>(),
  installedServerPath: () => join(mocks.root, 'server.txt'),
}))
const host = await import('../../../apps/desktop/electron/own-server-host')
const { configureOwnServer, linkHandedOver } = host

mocks.root = mkdtempSync(join(tmpdir(), 'own-server-'))
const file = join(mocks.root, 'own-server.json'), link = 'gugu://team/invite?region=cn#invitation_token=secret'
const env = { ...process.env }
afterAll(() => { vi.useRealTimers(); process.env = env; rmSync(mocks.root, { recursive: true, force: true }) })
beforeEach(() => {
  // The relaunch arms a timer that kills this process.
  vi.useFakeTimers({ toFake: ['setTimeout'] })
  process.env = { ...env, GUGU_HOME: '/home/me/gugu' }
  rmSync(file, { force: true }); mocks.env.length = 0; mocks.fetch.mockReset(); configureOwnServer()
})
const answer = { release: 'r1', capabilities: ['team_org', 'single_team'] }
const isGugu = () => mocks.fetch.mockImplementation(async (url: string) => new Response(JSON.stringify(
  url.endsWith('/rpc/capabilities') ? answer : { service: 'gugu', anonKey: 'own-key' })))
const connect = (...args: unknown[]) => {
  const frame = { url: 'gugu-app://app/index.html' }
  return mocks.handlers.get(OWN_SERVER_CONNECT_CHANNEL)!({ senderFrame: frame, sender: { mainFrame: frame } }, 'https://own.example', ...args)
}

it('hands the link to the restart and saves only the server', async () => {
  isGugu()
  const look = { brand: { name: 'Example' }, poster: null }
  await expect(connect(link, look)).resolves.toMatchObject({ ok: true })
  await vi.waitFor(() => expect(mocks.env).toHaveLength(1))
  expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ url: 'https://own.example', anonKey: 'own-key' })
  // The app started again with that environment: it has the link, once, and its children do not.
  process.env = { ...mocks.env[0] }
  configureOwnServer()
  expect(linkHandedOver()).toBe(link)
  const readLook = () => {
    const event = { returnValue: undefined }
    mocks.handlers.get(OWN_SERVER_LOOK_CHANNEL)!(event)
    return event.returnValue
  }
  expect(readLook()).toEqual({ url: 'https://own.example', look, answer })
  expect(readLook()).toBeNull()
  expect(Object.values(process.env)).not.toContain(link)
  configureOwnServer()
  expect(linkHandedOver()).toBeUndefined()
})

it('connects from the installer once without carrying over another server’s look', async () => {
  const hint = join(mocks.root, 'server.txt')
  const look = join(mocks.root, 'own-server-look.json')
  writeFileSync(hint, 'own.example')
  writeFileSync(look, JSON.stringify({ url: 'https://other.example', look: { brand: {}, poster: null } }))
  isGugu()
  await expect(host.startOnInstalledServer()).resolves.toBe(true)
  await vi.waitFor(() => expect(mocks.env).toHaveLength(1))
  expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ url: 'https://own.example', anonKey: 'own-key' })
  expect(JSON.parse(readFileSync(look, 'utf8'))).toEqual({ url: 'https://own.example', answer })
  expect(existsSync(hint)).toBe(false)
  expect(mocks.fetch).toHaveBeenCalledTimes(2)
  process.env = { ...mocks.env[0] }
  configureOwnServer()
  writeFileSync(hint, 'other.example')
  await expect(host.startOnInstalledServer()).resolves.toBe(false)
  expect(existsSync(look)).toBe(false)
  expect(existsSync(hint)).toBe(false)
  expect(mocks.fetch).toHaveBeenCalledTimes(2)
  expect(ownServer()?.url).toBe('https://own.example')
})

it('lets the person use the default for one launch and retries the configured server next time', async () => {
  installHostLocaleStore(new HostLocaleStore(() => ['en-US']))
  const hint = join(mocks.root, 'server.txt')
  writeFileSync(hint, 'own.example')
  mocks.fetch.mockRejectedValueOnce(new Error('offline'))
  mocks.dialog.mockResolvedValueOnce({ response: 1 })
  expect(await host.startOnInstalledServer()).toBe(false)
  expect(mocks.dialog).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    buttons: ['Retry', 'Use default server this time', 'Quit'], cancelId: 2, defaultId: 0,
  }))
  expect(mocks.env).toHaveLength(0)
  expect(existsSync(file)).toBe(false)
  expect(readFileSync(hint, 'utf8')).toBe('own.example')
  configureOwnServer()
  isGugu()
  expect(await host.startOnInstalledServer()).toBe(true)
  await vi.waitFor(() => expect(mocks.env).toHaveLength(1))
  expect(existsSync(hint)).toBe(false)
  expect(JSON.parse(readFileSync(file, 'utf8')).url).toBe('https://own.example')
})

it('changes the environment for the new process only', async () => {
  const from = { url: 'https://first.example', anonKey: 'first' }
  writeFileSync(file, JSON.stringify(from))
  configureOwnServer()
  const before = { ...process.env }
  expect(before.GUGU_TMUX_SOCKET_LABEL).toMatch(/^gugu-own-/)
  isGugu()
  await connect(link)
  await vi.waitFor(() => expect(mocks.env).toHaveLength(1))
  expect(mocks.env[0]).toMatchObject({ GUGU_HOME: '/home/me/gugu' })
  expect(mocks.env[0]).not.toHaveProperty(OWN_SERVER_ENV)
  expect(mocks.env[0]).not.toHaveProperty('GUGU_TMUX_SOCKET_LABEL')
  expect(process.env).toEqual(before)
  expect(ownServer()).toEqual(from)
})

it('stays where it is when the address is no Gugu, or the link is not one for the sign-in screen', async () => {
  mocks.fetch.mockImplementation(async () => new Response('{}', { status: 404 }))
  await expect(connect(link)).resolves.toEqual({ ok: false, fault: 'no-gugu' })
  await expect(connect('https://example.com/')).rejects.toThrow('account link')
  expect(mocks.env).toEqual([])
  expect(existsSync(file)).toBe(false)
})

it('hands what the server offers to the start on it', async () => {
  isGugu()
  await connect()
  await vi.waitFor(() => expect(mocks.env).toHaveLength(1))
  expect(JSON.parse(readFileSync(join(mocks.root, 'own-server-look.json'), 'utf8'))).toEqual(
    { url: 'https://own.example', answer: { release: 'r1', capabilities: ['team_org', 'single_team'] } })
})

it('starts again after a damaged hand-over of the server’s look', () => {
  const look = join(mocks.root, 'own-server-look.json')
  writeFileSync(look, '{')
  expect(() => configureOwnServer()).toThrow(SyntaxError)
  expect(existsSync(look)).toBe(false)
  expect(() => configureOwnServer()).not.toThrow()
})
