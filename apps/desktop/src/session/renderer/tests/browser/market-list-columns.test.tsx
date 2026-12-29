import { expect, it } from 'vitest'
import { MarketRailList, MarketRailRow, MarketShell, MarketShellSlot } from '@renderer/features/apps/panel/market-rail'
import { MarketList, MarketRow } from '@renderer/features/apps/panel/desktop-market-list'
import { AppShelfRow } from '@renderer/features/apps/panel/app-shelf'
import { MarketFeatured } from '@renderer/features/apps/panel/market-featured'
import { createReactHarness } from '../../../../../../../tests/support/testHarness'
import '@/i18n/registerMainCatalog'
import '@/styles/tokens.css'
import '@renderer/index.css'
import '@renderer/features/apps/panel/app-store.css'

const items = ['alpha', 'beta', 'gamma'].map(id => ({ id, name: id, subtitle: `${id} subtitle`, icon: <span />, onOpen: () => {} }))

/** @@@market-list: the column count is what fits the list's own width at 256 or more each, 24 apart; no breakpoints. */
it.each([1280, 1080, 900, 700, 520])('fits as many 256 px columns as the list is wide (market %i px wide)', async (width) => {
  const harness = createReactHarness()
  const { container } = harness
  try {
    Object.assign(container.style, { width: `${width}px`, height: '900px', overflowY: 'auto' })
    await harness.render(
      <div className="mk">
        <MarketShell tabs={<span>Apps</span>}>
          <MarketFeatured picks={items} others={[]} />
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
    const fit = Math.max(1, Math.floor((list.clientWidth + 24) / (256 + 24)))
    expect(columns).toHaveLength(fit)
    for (const column of columns) expect(column).toBeGreaterThanOrEqual(Math.min(256, list.clientWidth))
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

/** @@@market-shell: the rail is one width whatever it lists, so Market (short category names) and Installed (long device
 *  names) get the same content column and the same columns; the list's tools end at the list's end edge. */
it('gives every rail the same content column, and puts the tools at the end edge of the list', async () => {
  const measure = async (rows: string[], tools: boolean) => {
    const harness = createReactHarness()
    const { container } = harness
    try {
      Object.assign(container.style, { width: '1080px', height: '900px', overflowY: 'auto' })
      await harness.render(
        <div className="mk">
          <MarketShell tabs={<span>Apps</span>}>
            <MarketShellSlot slot="rail">
              <MarketRailList label="Rail">{rows.map(row => <MarketRailRow key={row} selected={false} onSelect={() => {}}>{row}</MarketRailRow>)}</MarketRailList>
            </MarketShellSlot>
            {tools && <MarketShellSlot slot="tools"><button type="button" data-testid="tool">Manage</button></MarketShellSlot>}
            <MarketList title="All" testId="list">
              {Array.from({ length: 6 }, (_, i) => <MarketRow key={i} testId={`row-${i}`} name={`Item ${i}`} icon={<span />} description="One line" onOpen={() => {}} />)}
            </MarketList>
          </MarketShell>
        </div>,
      )
      const list = container.querySelector<HTMLElement>('.mk-market-list')!
      const tool = container.querySelector<HTMLElement>('[data-testid="tool"]')
      return {
        list: list.getBoundingClientRect().width,
        columns: getComputedStyle(list).gridTemplateColumns,
        toolEnd: tool?.getBoundingClientRect().right ?? null,
        listEnd: list.getBoundingClientRect().right,
      }
    } finally { harness.cleanup() }
  }
  const market = await measure(['All', 'Research', 'Other'], false)
  const installed = await measure(['This computer', 'a-rather-long-device-name-2026'], true)
  expect(installed.list).toBe(market.list)
  expect(installed.columns).toBe(market.columns)
  expect(installed.toolEnd).toBeCloseTo(installed.listEnd, 0)
})

/** @@@browse-columns: an App's page and the expert forge open beside the list on the same two columns — the list one
 *  width (--mk-browse-list-width), the page the rest — whatever the window, and whether the rail folds or stays. */
it.each([1080, 968])('opens an App page and the expert forge beside a list of one width (market %i px wide)', async (width) => {
  const measure = async (className: string) => {
    const harness = createReactHarness()
    const { container } = harness
    try {
      Object.assign(container.style, { width: `${width}px`, height: '900px', overflowY: 'auto' })
      await harness.render(
        <div className="mk">
          <MarketShell tabs={<span>Apps</span>}>
            <div className={className} data-browsing="">
              <div data-testid="list">List</div>
              <div data-testid="page" style={{ height: 600 }}>Page</div>
            </div>
          </MarketShell>
        </div>,
      )
      const box = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`)!.getBoundingClientRect()
      const pair = container.querySelector<HTMLElement>(`.${className}`)!.getBoundingClientRect()
      return { list: box('list').width, page: box('page').width, pair: pair.width, gap: box('page').left - box('list').right }
    } finally { harness.cleanup() }
  }
  const apps = await measure('mk-browse')
  const forge = await measure('mk-browse-pair')
  for (const pair of [apps, forge]) {
    expect(pair.list).toBe(272)
    expect(pair.gap).toBe(32)
    expect(pair.page).toBeCloseTo(pair.pair - 272 - 32, 0)
  }
})

it('opens the featured application when its editorial illustration is clicked', async () => {
  const harness = createReactHarness()
  let opened = 0
  const coverUrl = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='
  const pick = { ...items[0]!, coverUrl, onOpen: () => { opened++ } }
  try {
    harness.container.style.width = '1080px'
    await harness.render(
      <div className="mk">
        <MarketShell tabs={<span>Apps</span>}>
          <MarketFeatured picks={[pick]} others={[]} />
          <MarketList title="All apps" testId="list"><span /></MarketList>
        </MarketShell>
      </div>,
    )
    const cover = harness.container.querySelector<HTMLButtonElement>('.mk-featured-cover')!
    expect(cover.getAttribute('aria-label')).toBe(pick.name)
    expect(cover.querySelector('img')?.src).toBe(coverUrl)
    expect(cover.clientWidth).toBeGreaterThan(100)
    cover.click()
    expect(opened).toBe(1)
  } finally { harness.cleanup() }
})

it('keeps screenshot captions readable before the images have a natural width', async () => {
  const harness = createReactHarness()
  try {
    harness.container.style.width = '390px'
    await harness.render(
      <section className="mk-dsec is-shots">
        <AppShelfRow prevLabel="Previous" nextLabel="Next">
          {items.map(({ id }) => (
            <figure className="mk-shot" key={id}>
              <figcaption>Compare four stores’ revenue in chat</figcaption>
              <img alt="" />
            </figure>
          ))}
        </AppShelfRow>
      </section>,
    )
    const captions = harness.container.querySelectorAll('figcaption')
    expect(captions).toHaveLength(3)
    for (const caption of captions) {
      expect(caption.nextElementSibling).toHaveProperty('naturalWidth', 0)
      expect(caption.clientWidth).toBeGreaterThanOrEqual(120)
      expect(caption.clientHeight).toBeLessThanOrEqual(5 * parseFloat(getComputedStyle(caption).lineHeight))
    }
  } finally { harness.cleanup() }
})
