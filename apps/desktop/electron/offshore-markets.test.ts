import { describe, expect, it, vi } from 'vitest'

vi.mock('@gugu/core/shared/region', () => ({ CN_BUILD: true }))
vi.mock('@renderer/lib/stores/app-state', () => ({ appState: {} }))

describe('China build without the App and skill markets', () => {
  it('shows Installed on the Apps and Skills tabs without writing it into the location', async () => {
    const { appsLocation, installedShown } = await import('../src/session/renderer/features/apps/apps-location')
    for (const tab of ['market', 'skills'] as const) {
      const location = { tab }
      expect(appsLocation({ location })).toBe(location)
      expect(installedShown(location)).toEqual({})
      expect(installedShown(location)).toBe(installedShown(location))
    }
    expect(installedShown({ tab: 'connectors' })).toBeUndefined()
    // A page asked for by link stays itself, so it can say the market cannot be read.
    expect(installedShown({ tab: 'market', detail: { extensionId: 'calendar', page: 'market' } })).toBeUndefined()
  })

  it('fetches nothing from the skill market', async () => {
    const { fetchMarketFiles } = await import('./session/main/core/skill-library/market-install')
    await expect(fetchMarketFiles('owner/repo/skill', 'abc' as never)).rejects.toThrow('China build')
  })
})
