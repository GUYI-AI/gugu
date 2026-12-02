// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { expect, it, vi } from 'vitest'
import { DesktopExtensionMarket, type DesktopMarketShelf } from '@renderer/features/extensions/panel/desktop-extension-market'
import { EXTENSION_API_VERSION, parseExtensionManifest } from '@shared/extensions/manifest'
import type { MarketListItem } from '@shared/extensions/market'
import type { ResourceContext } from '@shared/resource-actions'
import { createReactHarness } from '../../../support/testHarness'

vi.mock('@renderer/localization/use-session-messages', () => ({
  useSessionMessages: () => ({ locale: 'en', translate: (key: string) => key }),
}))
vi.mock('@/components/ResourceMenu', () => ({
  ResourceMenu: ({ children }: { children: ReactNode }) => children,
}))

const date = '2026-12-01T10:00:00Z'
function item(id: string, category: string, deprecated = false): MarketListItem {
  const manifest = parseExtensionManifest({
    id, name: id, version: '1.0.0', apiVersion: EXTENSION_API_VERSION,
    defaultLocale: 'en', entry: 'index.html', contributes: {}, categories: [category],
  })
  return {
    manifest,
    ref: { extensionId: id, version: manifest.version },
    cloud: {
      version: manifest.version, bundleSha256: 'a'.repeat(64), bundleBytes: 1,
      apiVersion: EXTENSION_API_VERSION, minAppVersion: '0.3.0', releaseNotes: '',
      publishedAt: date, firstPublishedAt: date, iconUrl: null,
      deprecated: deprecated ? { note: 'Replaced', replacedBy: null } : null,
      compat: null, newerNeedsApp: null, source: { repo: 'example/apps', path: id, commit: 'a'.repeat(40) },
      featured: false, firstRun: false,
    },
  }
}

const work = item('work-notes', 'productivity')
const research = item('research-notes', 'research')
const retired = item('retired-notes', 'research', true)
const base: DesktopMarketShelf = {
  status: 'ready', query: '', loadingMore: false, errorKind: null, items: [research, retired, work],
  invalid: [], total: 3, page: 0, hasMore: false,
}
const resourceOf = (extensionId: string): ResourceContext => ({ kind: 'app', target: { kind: 'app-detail', extensionId } })

it('ranks the complete catalog, omits retired home entries and selects an unavailable category as all', async () => {
  const harness = createReactHarness()
  try {
    await harness.render(<DesktopExtensionMarket shelf={base} scores={new Map([[work.manifest.id, 10]])}
      query="" category="developer" onCategoryChange={vi.fn()} onOpen={vi.fn()} resourceOf={resourceOf} sentinelRef={null} stale={null} />)
    const cards = [...harness.container.querySelectorAll('[data-testid^="extension-card-"]')]
    expect(cards.map((card) => card.getAttribute('data-testid'))).toEqual(['extension-card-work-notes', 'extension-card-research-notes'])
    expect(harness.container.querySelector('[data-testid="extensions-market-section-all"]')).not.toBeNull()
  } finally { harness.cleanup() }
})

it('retains a deprecated search result and passes the clicked item through', async () => {
  const harness = createReactHarness()
  const onOpen = vi.fn()
  try {
    await harness.render(<DesktopExtensionMarket shelf={{ ...base, query: 'retired', items: [retired], total: 1 }}
      scores={null} query="retired" category="research" onCategoryChange={vi.fn()} onOpen={onOpen}
      resourceOf={resourceOf} sentinelRef={null} stale={null} selectedId={retired.manifest.id} />)
    const button = harness.container.querySelector<HTMLButtonElement>('[data-testid="extension-card-retired-notes"]')
    if (!button) throw new Error('Missing deprecated search result')
    expect(button.getAttribute('aria-current')).toBe('true')
    await act(async () => { button.click() })
    expect(onOpen).toHaveBeenCalledExactlyOnceWith(retired)
  } finally { harness.cleanup() }
})
