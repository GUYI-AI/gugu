// @vitest-environment node
// Moving to another server with a link to open there: handed to the restart once the server answered, kept nowhere.
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeEach, expect, it, vi } from 'vitest'
import { OWN_SERVER_CONNECT_CHANNEL } from '../../../apps/desktop/shared/own-server'

const mocks = vi.hoisted(() => ({ root: '', handlers: new Map<string, (...args: unknown[]) => unknown>(), relaunch: vi.fn(async () => {}), fetch: vi.fn() }))
vi.mock('electron', () => ({
  app: { getPath: () => mocks.root, setPath: vi.fn() },
  ipcMain: { on: vi.fn(), handle: (channel: string, run: (...args: unknown[]) => unknown) => { mocks.handlers.set(channel, run) } },
}))
vi.mock('@gugu/edition/shared', async original => {
  const actual = await original<typeof import('@gugu/edition/shared')>()
  return { ...actual, edition: { ...actual.edition, isAccountLink: (link: string) => link.includes('invitation_token') } }
})
vi.mock('../../../apps/desktop/electron/desktop-relaunch', () => ({ scheduleDesktopRelaunch: mocks.relaunch }))
vi.mock('@gugu/core/shared/egress', async original => ({ ...await original<typeof import('@gugu/core/shared/egress')>(), egress: { fetch: mocks.fetch } }))
const { configureOwnServer } = await import('../../../apps/desktop/electron/own-server-host')

mocks.root = mkdtempSync(join(tmpdir(), 'own-server-'))
const file = join(mocks.root, 'own-server.json'), link = 'gugu://team/invite?region=cn#invitation_token=secret'
afterAll(() => rmSync(mocks.root, { recursive: true, force: true }))
beforeEach(() => { rmSync(file, { force: true }); mocks.relaunch.mockClear(); mocks.fetch.mockReset(); configureOwnServer() })
const connect = (...args: unknown[]) => {
  const frame = { url: 'gugu-app://app/index.html' }
  return mocks.handlers.get(OWN_SERVER_CONNECT_CHANNEL)!({ senderFrame: frame, sender: { mainFrame: frame } }, 'https://own.example', ...args)
}

it('hands the link to the restart and saves only the server', async () => {
  mocks.fetch.mockResolvedValue(new Response(JSON.stringify({ service: 'gugu', anonKey: 'own-key' })))
  await expect(connect(link)).resolves.toMatchObject({ ok: true })
  expect(mocks.relaunch).toHaveBeenCalledExactlyOnceWith(expect.anything(), link)
  expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ url: 'https://own.example', anonKey: 'own-key' })
})

it('stays where it is when the address is no Gugu, or the link is not one for the sign-in screen', async () => {
  mocks.fetch.mockImplementation(async () => new Response('{}', { status: 404 }))
  await expect(connect(link)).resolves.toEqual({ ok: false, fault: 'no-gugu' })
  await expect(connect('https://example.com/')).rejects.toThrow('account link')
  expect(mocks.relaunch).not.toHaveBeenCalled()
  expect(existsSync(file)).toBe(false)
})
