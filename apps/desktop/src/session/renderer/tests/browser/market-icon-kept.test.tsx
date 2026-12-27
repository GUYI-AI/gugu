// A public market icon is drawn from its address once; every later draw is from this device's copy.
import { act } from 'react'
import { page } from 'vitest/browser'
import '@/i18n/registerMainCatalog'
import '@/styles/tokens.css'
import '@renderer/index.css'
import '@renderer/features/apps/panel/app-store.css'
import '@renderer/features/apps/panel/apps-panel.css'
import '@renderer/features/apps/skill-market/skill-market.css'
import { PhoneMarketRow } from '@/mobile/market/PhoneMarketList'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { queryClient } from '@/lib/replica'
import { keepMarketIcon, marketIcon } from '@/lib/files/webImage'
import { DesktopAppMarket } from '@renderer/features/apps/panel/desktop-app-market'
import { MarketShell } from '@renderer/features/apps/panel/market-rail'
import { EXTENSION_API_VERSION, parseExtensionManifest } from '@shared/extensions/manifest'
import type { MarketListItem } from '@shared/extensions/market'
import { MarketAppIcon } from '@renderer/features/apps/panel/market-app-icon'
import { SkillFace } from '@renderer/features/apps/skill-market/SkillMarket'
import { createReactHarness } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
const fetched = vi.fn(async (_url: string) => new Blob([Uint8Array.from(atob(PNG), (c) => c.charCodeAt(0))], { type: 'image/png' }))
vi.mock('@/platform', async original => {
  const real = await original<{ platform: object }>()
  return { ...real, platform: { ...real.platform, kind: 'electron', fetchWebImage: (url: string) => fetched(url) } }
})

let harness: ReturnType<typeof createReactHarness> | undefined
const leave = () => { harness?.cleanup(); harness = undefined }
afterEach(async () => { leave(); queryClient.clear(); fetched.mockClear(); await caches.delete('gugu-attachments-v1') })

const drawn = () => document.querySelector<HTMLImageElement>('.mk-market-extension-icon > img[data-loaded="true"]')
const show = async (address: string, kept: boolean) => {
  harness = createReactHarness()
  await act(async () => harness!.render(<MarketAppIcon name="Skill" iconUrl={address} kept={kept} />))
  await until('the icon is drawn', () => drawn() !== null)
  return drawn()!.getAttribute('src')!
}

describe('market icons', () => {
  it('keeps the original unframed 32px phone App icon when using the saved image', async () => {
    const address = `data:image/png;base64,${PNG}#phone`
    await keepMarketIcon(address)
    harness = createReactHarness()
    await harness.render(<PhoneMarketRow testId="phone-market-app" name="Notes"
      icon={<MarketAppIcon name="Notes" iconUrl={address} kept plain />} />)
    await expect.poll(() => drawn()?.naturalWidth).toBeGreaterThan(0)
    const image = drawn()!
    expect(image.src).toMatch(/^blob:/)
    expect(image.getBoundingClientRect()).toMatchObject({ width: 32, height: 32 })
    expect(getComputedStyle(image.parentElement!).boxShadow).toBe('none')
  })

  it('can keep a desktop icon on a later visit after its first save timed out', async () => {
    const address = `data:image/png;base64,${PNG}#timeout`
    fetched.mockRejectedValueOnce(new Error('timeout'))
    await keepMarketIcon(address)
    expect(fetched).toHaveBeenCalledTimes(1)
    await keepMarketIcon(address)
    expect(fetched).toHaveBeenCalledTimes(2)
    expect(marketIcon.peekValue(address)).toMatch(/^blob:/)
  })

  it('shares one saved App icon between the featured card and the list after reopening and restarting', async () => {
    await page.viewport(1280, 850)
    const manifest = parseExtensionManifest({
      id: 'notes', version: '1.0.0', name: 'Notes', apiVersion: EXTENSION_API_VERSION, defaultLocale: 'en',
      entry: 'index.html', contributes: { tabs: [{ name: 'main', title: 'Notes' }] },
    })
    const open = async (iconUrl: string) => {
      const item: MarketListItem = {
        manifest,
        ref: { extensionId: manifest.id, version: manifest.version },
        cloud: {
          version: manifest.version, iconUrl, publishedAt: '2026-10-01', firstPublishedAt: '2026-10-01',
          bundleSha256: 'a'.repeat(64), bundleBytes: 10, apiVersion: manifest.apiVersion, minAppVersion: '0.1.0',
          releaseNotes: '', deprecated: null, compat: null, newerNeedsApp: null, featured: false, firstRun: false,
          source: { repo: 'example/notes', path: '.', commit: 'c'.repeat(40) },
        },
      }
      harness = createReactHarness()
      Object.assign(harness.container.style, { width: '1080px', height: '760px' })
      await harness.render(<div className="mk"><MarketShell tabs={<span>Apps</span>}>
        <DesktopAppMarket shelf={{ status: 'ready', items: [item], query: '', invalid: [], total: 1, page: 0, hasMore: false, loadingMore: false }}
          query="" category="all" onCategoryChange={() => {}} scores={null} statusOf={() => ({})} onOpen={() => {}}
          resourceOf={extensionId => ({ kind: 'app', target: { kind: 'app-detail', extensionId } })} sentinelRef={null} stale={null} />
      </MarketShell></div>)
      const images = () => [...harness!.container.querySelectorAll<HTMLImageElement>('.mk-market-extension-icon img[data-loaded="true"]')]
      await expect.poll(() => images().length).toBe(2)
      return images().map(image => image.src)
    }
    const address = `data:image/png;base64,${PNG}#notes`
    await open(address)
    await expect.poll(() => marketIcon.peekValue(address)).toMatch(/^blob:/)
    harness!.cleanup({ keepReads: true })
    harness = undefined
    expect((await open(address)).every(src => src.startsWith('blob:'))).toBe(true)
    leave()
    queryClient.clear()
    expect((await open(address)).every(src => src.startsWith('blob:'))).toBe(true)
    expect(fetched).toHaveBeenCalledTimes(1)
    leave()
    await open(address + '-next')
    await expect.poll(() => fetched.mock.calls.length).toBe(2)
  })

  it('reads the address once, then draws the kept copy', async () => {
    const address = `data:image/png;base64,${PNG}`
    expect(await show(address, true)).toBe(address)
    await until('the bytes are kept', () => { const kept = marketIcon.peek(address); return kept.state === 'value' && kept.value.startsWith('blob:') })
    leave()
    expect(await show(address, true)).toMatch(/^blob:/)
    // As after a restart: nothing in memory, the copy is still on the device.
    leave(); queryClient.clear()
    expect(await show(address, true)).toMatch(/^blob:/)
    expect(fetched).toHaveBeenCalledTimes(1)
  })

  // Cards of one publisher all start from the address, and each says so when its picture loads.
  it('does not read a kept icon again until the copy is a week old', async () => {
    const address = `data:image/png;base64,${PNG}#shared`
    await keepMarketIcon(address)
    await keepMarketIcon(address)
    expect(fetched).toHaveBeenCalledTimes(1)
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 8 * 24 * 3600_000 })
    await keepMarketIcon(address)
    vi.useRealTimers()
    expect(fetched).toHaveBeenCalledTimes(2)
  })

  it('draws a publisher’s face by the address the market gave, also where only the source is known', async () => {
    const avatar = `data:image/png;base64,${PNG}#avatar`
    harness = createReactHarness()
    await act(async () => harness!.render(<SkillFace skill={{ name: 'one', source: 'o/r', avatar }} />))
    await until('the icon is drawn', () => drawn() !== null)
    expect(drawn()!.getAttribute('src')).toMatch(/#avatar$|^blob:/)
    leave()
    harness = createReactHarness()
    await act(async () => harness!.render(<SkillFace skill={{ name: 'two', source: 'o/other' }} />))
    await until('the icon is drawn', () => drawn() !== null)
    expect(drawn()!.getAttribute('src')).toMatch(/#avatar$|^blob:/)
  })

  it('leaves icons outside the public cache to the page', async () => {
    const address = `data:image/png;base64,${PNG}#own`
    expect(await show(address, false)).toBe(address)
    leave()
    expect(await show(address, false)).toBe(address)
    expect(fetched).not.toHaveBeenCalled()
  })
})
