import { describe, expect, it, vi } from 'vitest'

const app = vi.hoisted(() => ({ on: vi.fn() }))
vi.mock('electron', () => ({ app }))
vi.mock('@gugu/core/shared/region', () => ({ CN_BUILD: true }))

describe('China build without offshore services', () => {
  it('turns the spell checker off where its dictionaries come from Google', async () => {
    const platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
    await import('./offshore-services')
    platform.mockRestore()
    const setSpellCheckerEnabled = vi.fn()
    app.on.mock.calls.find(([name]) => name === 'session-created')![1]({ setSpellCheckerEnabled })
    expect(setSpellCheckerEnabled).toHaveBeenCalledWith(false)
  })

  it('searches with Bing', async () => {
    const { normalizeBrowserUrl } = await import('../src/session/shared/browser')
    expect(normalizeBrowserUrl('hello world')).toMatchObject({ url: 'https://cn.bing.com/search?q=hello+world' })
  })

  it('offers no connection hosted outside mainland China', async () => {
    const { offeredConnections } = await import('../src/session/shared/offshore-connections')
    expect(offeredConnections([{ id: 'github' }, { id: 'feishu' }, { id: 'notion' }])).toEqual([{ id: 'feishu' }])
  })

  // The route an account without a connection head lists from.
  it('lists none of them from the main process either', async () => {
    const { buildIntegrationListPayload } = await import('./session/main/core/integrations/integration-payload-builder')
    const ids = buildIntegrationListPayload('zh-CN', undefined, undefined, null).map(item => item.id)
    expect(ids).toContain('feishu')
    expect(ids).not.toContain('github')
    expect(ids).toHaveLength(11)
  })
})
