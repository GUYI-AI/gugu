import { expect, it, vi } from 'vitest'

vi.mock('@gugu/core/shared/region', () => ({ CN_BUILD: true }))
vi.mock('@gugu/core/shared/siteOrigin', () => ({ sitePage: (path: string) => `https://example.test/${path}` }))
vi.mock('../installationCapabilities', () => ({ observedCapability: () => true }))

it('offers no purchase link in the China build, though the backend reports billing', async () => {
  const { billingLinksAvailable } = await import('./appLinks')
  expect(billingLinksAvailable()).toBe(false)
})
