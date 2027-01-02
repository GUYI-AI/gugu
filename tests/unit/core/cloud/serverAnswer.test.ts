// @vitest-environment node
// A server's answer is kept, so the next start there is drawn by it before the server answers again.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { OWN_SERVER_ENV } from '@gugu/core/cloud/ownServer'
import { SERVER_ANSWER_KEY } from '@gugu/core/cloud/serverAnswer'
import {
  installationCapabilities, loadInstallationCapabilities, refreshInstallationCapabilities, resetInstallationCapabilitiesForTest, subscribeInstallationCapabilities,
} from '@gugu/core/cloud/optionalServices'

const stored = new Map<string, string>()
const storage = { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => { stored.set(key, value) } }
const answers = (...capabilities: string[]) => async () => new Response(JSON.stringify({ release: 'r1', capabilities }))
const on = (url: string) => vi.stubEnv(OWN_SERVER_ENV, JSON.stringify({ url, anonKey: 'own-key' }))
/** A new start: nothing read yet in this process. */
const restart = () => resetInstallationCapabilitiesForTest()

beforeEach(() => { restart(); vi.stubGlobal('window', { localStorage: storage }) })
afterEach(() => { stored.clear(); restart(); vi.unstubAllEnvs(); vi.unstubAllGlobals() })

it('draws a start on a typed server from what that server last answered, until it answers again', async () => {
  on('https://own.example')
  expect(installationCapabilities()).toBeNull()
  await loadInstallationCapabilities(answers('team_org', 'single_team'))
  restart()
  expect([...installationCapabilities()!.capabilities]).toEqual(['team_org', 'single_team'])
  // The same object each time: React reads it as a snapshot.
  expect(installationCapabilities()).toBe(installationCapabilities())
  // It is still asked, and the new answer wins.
  await loadInstallationCapabilities(answers('team_org'))
  expect([...installationCapabilities()!.capabilities]).toEqual(['team_org'])
})

it('keeps the built-in server’s answer too, so a start without a network is drawn by it', async () => {
  vi.stubEnv('GUGU_SUPABASE_URL', 'https://built.example')
  await loadInstallationCapabilities(answers('billing', 'team_org'))
  restart()
  expect([...installationCapabilities()!.capabilities]).toEqual(['billing', 'team_org'])
})

it('tells the window the answer even when the device will not keep it', async () => {
  on('https://own.example')
  vi.stubGlobal('window', { localStorage: { ...storage, setItem: () => { throw new DOMException('full', 'QuotaExceededError') } } })
  const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const heard = vi.fn(), stop = subscribeInstallationCapabilities(heard)
  await loadInstallationCapabilities(answers('team_org'))
  expect(heard).toHaveBeenCalledOnce()
  expect([...installationCapabilities()!.capabilities]).toEqual(['team_org'])
  expect(warned).toHaveBeenCalledOnce()
  stop()
  warned.mockRestore()
})

it('starts as if nothing were kept when the kept answer is damaged, and writes over it', async () => {
  on('https://own.example')
  stored.set(SERVER_ANSWER_KEY, '{"url":')
  const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
  expect(installationCapabilities()).toBeNull()
  expect(warned).toHaveBeenCalledOnce()
  await loadInstallationCapabilities(answers('team_org'))
  restart()
  expect([...installationCapabilities()!.capabilities]).toEqual(['team_org'])
  warned.mockRestore()
})

it('does not carry one server’s answer to another', async () => {
  on('https://own.example')
  await loadInstallationCapabilities(answers('single_team'))
  restart()
  on('https://other.example')
  expect(installationCapabilities()).toBeNull()
  restart()
  vi.unstubAllEnvs()
  vi.stubEnv('GUGU_SUPABASE_URL', 'https://built.example')
  expect(installationCapabilities()).toBeNull()
})

it('asks again when told to, and keeps the answer in hand until the new one is in', async () => {
  on('https://own.example')
  await loadInstallationCapabilities(answers('team_org'))
  const heard = vi.fn(), stop = subscribeInstallationCapabilities(heard)
  // Loading reads nothing more; refreshing does.
  await loadInstallationCapabilities(answers('single_team'))
  expect([...installationCapabilities()!.capabilities]).toEqual(['team_org'])
  await expect(refreshInstallationCapabilities(async () => new Response('{}', { status: 500 }))).rejects.toThrow('HTTP 500')
  expect([...installationCapabilities()!.capabilities]).toEqual(['team_org'])
  expect(heard).not.toHaveBeenCalled()
  const asking = refreshInstallationCapabilities(answers('team_org', 'single_team'))
  expect([...installationCapabilities()!.capabilities]).toEqual(['team_org'])
  await asking
  expect([...installationCapabilities()!.capabilities]).toEqual(['team_org', 'single_team'])
  expect(heard).toHaveBeenCalledOnce()
  stop()
})
