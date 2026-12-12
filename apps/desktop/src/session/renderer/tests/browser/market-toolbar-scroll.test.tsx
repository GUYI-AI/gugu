import { act, useState } from 'react'
import { userEvent } from 'vitest/browser'
import { SearchInput } from '@renderer/lib/ui/search-input'
import { expect, it } from 'vitest'
import { MarketRailList, MarketRailRow, MarketShell, MarketShellSlot } from '@renderer/features/apps/panel/market-rail'
import { createReactHarness } from '../../../../../../../tests/support/testHarness'
import '@/styles/tokens.css'
import '@renderer/features/apps/panel/app-store.css'

it.each([false, true])('keeps the market controls above scrolling results (detail open: %s)', async (detail) => {
  const harness = createReactHarness()
  const { container } = harness
  try {
    Object.assign(container.style, { height: '480px', width: '1080px', overflowY: 'auto' })
    await harness.render(
      <div className="mk">
        <MarketShell tabs={<span>Apps</span>} search={<input type="search" />} scope={<button>Installed</button>}>
          <div className="mk-browse" data-browsing={detail ? '' : undefined}>
            <div className="mk-browse-list" />
            <div className="mk-browse-page" style={{ height: 1500 }}>Content</div>
          </div>
        </MarketShell>
      </div>,
    )
    const rect = (selector: string) => container.querySelector(selector)!.getBoundingClientRect()
    const start = rect('input').top
    const filterStart = rect('.mk-rail-button').top
    const content = rect('.mk-browse-page').top
    container.scrollTop = 400
    expect(rect('.mk-browse-page').top).toBe(content - 400)
    expect(rect('input').top).toBe(start)
    expect(rect('.mk-shell-bar').top).toBe(rect('.mk-market-header').bottom)
    if (detail) {
      const filter = container.querySelector<HTMLButtonElement>('.mk-rail-button')!
      expect(rect('.mk-rail-button').top).toBe(filterStart)
      await act(async () => filter.click())
      expect(rect('.mk-rail').top).toBeGreaterThanOrEqual(rect('.mk-rail-button').bottom)
      expect(rect('.mk-rail').bottom).toBeLessThanOrEqual(container.getBoundingClientRect().bottom)
    } else {
      expect(rect('.mk-rail').top).toBeGreaterThanOrEqual(rect('.mk-market-header').bottom)
    }
  } finally { harness.cleanup() }
})

it('keeps a tall folded filter below its button and out of the short results row', async () => {
  const harness = createReactHarness()
  const { container } = harness
  try {
    Object.assign(container.style, { height: '300px', width: '720px', overflowY: 'auto' })
    let selected = -1
    await harness.render(
      <div className="mk">
        <MarketShell tabs={<span>Apps</span>}>
          <MarketShellSlot slot="rail">
            <MarketRailList label="Categories">
              {Array.from({ length: 12 }, (_, i) => (
                <MarketRailRow key={i} selected={false} onSelect={() => { selected = i }}>Category {i}</MarketRailRow>
              ))}
            </MarketRailList>
          </MarketShellSlot>
          <div>No matches</div>
        </MarketShell>
      </div>,
    )
    const button = container.querySelector<HTMLButtonElement>('.mk-rail-button')!
    const grid = container.querySelector<HTMLElement>('.mk-shell-columns')!
    const rail = container.querySelector<HTMLElement>('.mk-rail')!
    const start = [grid.offsetHeight, container.scrollHeight]
    await act(async () => button.click())
    expect([grid.offsetHeight, container.scrollHeight]).toEqual(start)
    expect(rail.getBoundingClientRect().top).toBeGreaterThanOrEqual(button.getBoundingClientRect().bottom)
    expect(rail.getBoundingClientRect().bottom).toBeLessThanOrEqual(container.getBoundingClientRect().bottom)
    expect(rail.scrollHeight).toBeGreaterThan(rail.clientHeight)
    rail.scrollTop = rail.scrollHeight
    const last = rail.querySelectorAll<HTMLButtonElement>('.mk-rail-row')[11]
    const rect = last.getBoundingClientRect()
    expect(last.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))).toBe(true)
    await act(async () => last.click())
    expect(selected).toBe(11)
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect([grid.offsetHeight, container.scrollHeight]).toEqual(start)
  } finally { harness.cleanup() }
})

it('Escape closes only the folded rail when Tab has moved into a populated search', async () => {
  function Market() {
    const [query, setQuery] = useState('notes')
    return <div className="mk">
      <MarketShell tabs={null} scope={<button>Installed</button>}
        search={<SearchInput type="search" value={query} onChange={event => setQuery(event.target.value)} />}>
        <div>Results</div>
      </MarketShell>
    </div>
  }
  const harness = createReactHarness()
  try {
    harness.container.style.width = '720px'
    await harness.render(<Market />)
    const button = harness.container.querySelector<HTMLButtonElement>('.mk-rail-button')!
    const search = harness.container.querySelector<HTMLInputElement>('input[type=search]')!
    await userEvent.click(button)
    await userEvent.keyboard('{Tab}')
    expect(document.activeElement).toBe(search)
    expect(button.getAttribute('aria-expanded')).toBe('true')
    await userEvent.keyboard('{Escape}')
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(search.value).toBe('notes')
    await userEvent.keyboard('{Escape}')
    expect(search.value).toBe('')
  } finally { harness.cleanup() }
})
