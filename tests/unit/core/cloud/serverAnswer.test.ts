// @vitest-environment node
// A typed server's answer is kept, so the next start there is drawn by it before the server answers again.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { OWN_SERVER_ENV } from '@gugu/core/cloud/ownServer'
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

it('does not carry one server’s answer to another, and keeps none for the built-in one', async () => {
  on('https://own.example')
  await loadInstallationCapabilities(answers('single_team'))
  restart()
  on('https://other.example')
  expect(installationCapabilities()).toBeNull()
  restart()
  vi.unstubAllEnvs()
  stored.clear()
  await loadInstallationCapabilities(answers('billing'))
  expect(stored.size).toBe(0)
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
