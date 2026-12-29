// @vitest-environment node
// Moving to another server with a link to open there: handed to the restart once the server answered, kept nowhere.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeEach, expect, it, vi } from 'vitest'
import { ownServer, OWN_SERVER_ENV } from '@gugu/core/cloud/ownServer'
import { OWN_SERVER_CONNECT_CHANNEL } from '../../../apps/desktop/shared/own-server'

const mocks = vi.hoisted(() => ({ root: '', handlers: new Map<string, (...args: unknown[]) => unknown>(), env: [] as NodeJS.ProcessEnv[], fetch: vi.fn() }))
vi.mock('electron', () => ({
  app: { getPath: () => mocks.root, setPath: vi.fn(), quit: vi.fn(), relaunch: () => { mocks.env.push({ ...process.env }) } },
  ipcMain: { on: vi.fn(), handle: (channel: string, run: (...args: unknown[]) => unknown) => { mocks.handlers.set(channel, run) } },
}))
vi.mock('@gugu/edition/shared', async original => {
  const actual = await original<typeof import('@gugu/edition/shared')>()
  return { ...actual, edition: { ...actual.edition, isAccountLink: (link: string) => link.includes('invitation_token') } }
})
vi.mock('@gugu/core/shared/egress', async original => ({ ...await original<typeof import('@gugu/core/shared/egress')>(), egress: { fetch: mocks.fetch } }))
const { configureOwnServer, linkHandedOver } = await import('../../../apps/desktop/electron/own-server-host')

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
const isGugu = () => mocks.fetch.mockResolvedValue(new Response(JSON.stringify({ service: 'gugu', anonKey: 'own-key' })))
const connect = (...args: unknown[]) => {
  const frame = { url: 'gugu-app://app/index.html' }
  return mocks.handlers.get(OWN_SERVER_CONNECT_CHANNEL)!({ senderFrame: frame, sender: { mainFrame: frame } }, 'https://own.example', ...args)
}

it('hands the link to the restart and saves only the server', async () => {
  isGugu()
  await expect(connect(link)).resolves.toMatchObject({ ok: true })
  await vi.waitFor(() => expect(mocks.env).toHaveLength(1))
  expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ url: 'https://own.example', anonKey: 'own-key' })
  // The app started again with that environment: it has the link, once, and its children do not.
  process.env = { ...mocks.env[0] }
  configureOwnServer()
  expect(linkHandedOver()).toBe(link)
  expect(Object.values(process.env)).not.toContain(link)
  configureOwnServer()
  expect(linkHandedOver()).toBeUndefined()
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
  mocks.fetch.mockImplementation(async (url: string) => new Response(JSON.stringify(url.endsWith('/rpc/capabilities')
    ? { release: 'r1', capabilities: ['team_org', 'single_team'] } : { service: 'gugu', anonKey: 'own-key' })))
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
