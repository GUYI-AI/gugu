import { expect, it } from 'vitest'
import type { MarketListItem } from '@shared/extensions/market'
import { MarketShell } from '@renderer/features/apps/panel/market-rail'
import { MarketList, MarketRow } from '@renderer/features/apps/panel/desktop-market-list'
import { MarketFeatured } from '@renderer/features/apps/panel/market-featured'
import { createReactHarness } from '../../../../../../../tests/support/testHarness'
import '@/i18n/registerMainCatalog'
import '@/styles/tokens.css'
import '@renderer/index.css'
import '@renderer/features/apps/panel/app-store.css'

const items = ['alpha', 'beta', 'gamma'].map(id => ({
  manifest: { id, name: id, subtitle: `${id} subtitle`, defaultLocale: 'en' },
  cloud: { iconUrl: null, firstRun: false },
})) as unknown as MarketListItem[]

/** @@@market-list: the column count is what fits the list's own width at 272 or more each, 24 apart; no breakpoints. */
it.each([1280, 1080, 900, 700, 520])('fits as many 272 px columns as the list is wide (market %i px wide)', async (width) => {
  const harness = createReactHarness()
  const { container } = harness
  try {
    Object.assign(container.style, { width: `${width}px`, height: '900px', overflowY: 'auto' })
    await harness.render(
      <div className="mk">
        <MarketShell tabs={<span>Apps</span>}>
          <MarketFeatured items={items} onOpen={() => {}} />
          <MarketList title="All apps" testId="list">
            {Array.from({ length: 9 }, (_, i) => (
              <MarketRow key={i} testId={`row-${i}`} name={`App ${i}`} icon={<span />} description="One line" onOpen={() => {}} />
            ))}
          </MarketList>
        </MarketShell>
      </div>,
    )
    const list = container.querySelector<HTMLElement>('.mk-market-list')!
    const columns = getComputedStyle(list).gridTemplateColumns.split(' ').map(parseFloat)
    const fit = Math.max(1, Math.floor((list.clientWidth + 24) / (272 + 24)))
    expect(columns).toHaveLength(fit)
    for (const column of columns) expect(column).toBeGreaterThanOrEqual(Math.min(272, list.clientWidth))
    if (columns.length > 1) expect(getComputedStyle(list).columnGap).toBe('24px')
    // The banner gives way under 560: the shell's content column is what it measures.
    const main = container.querySelector<HTMLElement>('.mk-shell-main')!
    const banner = container.querySelector<HTMLElement>('.mk-featured')!
    const hidden = getComputedStyle(banner).display === 'none'
    expect(hidden).toBe(main.clientWidth - 2 * parseFloat(getComputedStyle(main).paddingInlineStart) < 560)
    if (width === 1280) expect(hidden).toBe(false)
    if (width === 520) expect(hidden).toBe(true)
  } finally { harness.cleanup() }
})

it('changes the column count with the width, from three down to one', async () => {
  const harness = createReactHarness()
  const { container } = harness
  try {
    await harness.render(
      <MarketList title="All apps" testId="list">
        {Array.from({ length: 6 }, (_, i) => (
          <MarketRow key={i} testId={`row-${i}`} name={`App ${i}`} icon={<span />} description="One line" onOpen={() => {}} />
        ))}
      </MarketList>,
    )
    const list = container.querySelector<HTMLElement>('.mk-market-list')!
    const count = (width: number) => {
      container.style.width = `${width}px`
      return getComputedStyle(list).gridTemplateColumns.split(' ').length
    }
    expect([count(900), count(600), count(300)]).toEqual([3, 2, 1])
  } finally { harness.cleanup() }
})
