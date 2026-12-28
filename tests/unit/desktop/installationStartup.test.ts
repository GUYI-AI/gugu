// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { DEVICE_PREFERENCES_FACTORY } from '../../../apps/desktop/shared/device-preferences'

it('uses the host answer before the first billing subscription during App import', async () => {
  const requests: string[] = []
  vi.stubGlobal('guguOwnServer', { url: 'https://desktop.invalid', anonKey: 'fixture' })
  vi.stubGlobal('fetch', (url: unknown) => {
    requests.push(String(url))
    return Promise.resolve(Response.json({ release: 'other', capabilities: [] }))
  })
  vi.stubGlobal('guguFirstFrame', {
    devicePreferences: DEVICE_PREFERENCES_FACTORY,
    installation: { server: 'https://desktop.invalid/', release: 'host', capabilities: ['billing'] },
  })
  const core = await import('@gugu/core/cloud/optionalServices')
  core.resetInstallationCapabilitiesForTest()
  try {
    // Import the actual entry dependency. No explicit seed call belongs in this test.
    await import('../../../apps/desktop/src/App')
    expect(requests.filter(url => url.includes('/rpc/capabilities'))).toEqual([])
    expect(core.hasCapability('billing')).toBe(true)
    expect(core.installationCapabilities()?.release).toBe('host')
  } finally {
    vi.unstubAllGlobals()
  }
}, 120_000)
