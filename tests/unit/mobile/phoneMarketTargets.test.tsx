// @vitest-environment jsdom
// What answering the permission sheet does to an App install started from the phone's market.
import { createElement } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Device } from '@gugu/core/shared/types/chat'
import { createReactHarness } from '../../support/testHarness'

const mocks = vi.hoisted(() => ({ ask: vi.fn(), prepare: vi.fn(), commit: vi.fn() }))
const offered = { cloud: { version: '1.0.0' }, ref: { extensionId: 'notes', version: '1.0.0' } }

vi.mock('../../../apps/desktop/src/lib/replica', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../apps/desktop/src/lib/replica')>(),
  useReplicas: (_model: unknown, keys: unknown[]) => keys.map(() => ({ state: 'value', stale: false, error: null, value: { preinstalled: false, offered } })),
}))
vi.mock('../../../apps/desktop/src/mobile/market/marketDeviceHost', () => ({
  marketDeviceHost: () => ({ extensions: { key: 'host', api: {} }, agents: {} }),
}))
vi.mock('../../../apps/desktop/src/session/renderer/features/apps/panel/market-app-install-rpc', () => ({
  prepareMarketInstall: mocks.prepare, commitMarketInstall: mocks.commit,
}))
vi.mock('../../../apps/desktop/src/session/renderer/features/apps/install-consent', () => ({
  askInShell: mocks.ask, installConsentPrompt: () => ({ title: 'Notes' }),
}))

const { usePhoneAppInstallTargets } = await import('../../../apps/desktop/src/mobile/market/phoneMarketTargets')
const device = { device_id: 'pc', label: 'PC', hostname: 'pc', is_online: true } as unknown as Device

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => {
  harness = createReactHarness()
  mocks.prepare.mockReset().mockResolvedValue({ asks: true, ask: { manifest: {}, given: undefined } })
  mocks.commit.mockReset()
  mocks.ask.mockReset()
})
afterEach(() => harness.cleanup())

async function installNotes(): Promise<unknown> {
  let install: (() => Promise<unknown>) | undefined
  function Probe() {
    install = usePhoneAppInstallTargets('notes', [device])[0]?.install
    return null
  }
  await harness.render(createElement(Probe))
  return install!()
}

it.each(['declined', 'dismissed'])('is cancelled, not failed, when the person answers %s', async (outcome) => {
  mocks.ask.mockResolvedValue({ outcome })
  await expect(installNotes()).resolves.toBe('cancelled')
  expect(mocks.commit).not.toHaveBeenCalled()
})

it('is failed when the sheet was not answered in time or could not be shown', async () => {
  mocks.ask.mockResolvedValueOnce({ outcome: 'timeout' }).mockResolvedValueOnce(null)
  await expect(installNotes()).resolves.toBe(false)
  await expect(installNotes()).resolves.toBe(false)
  expect(mocks.commit).not.toHaveBeenCalled()
})

it('still reports the reason of an install the computer refused', async () => {
  mocks.ask.mockResolvedValue({ outcome: 'confirmed' })
  mocks.commit.mockResolvedValue({ success: false, error: 'disk full' })
  await expect(installNotes()).rejects.toThrow('disk full')
})
