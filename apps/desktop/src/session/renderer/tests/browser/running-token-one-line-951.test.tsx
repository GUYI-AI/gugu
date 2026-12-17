import { flushSync } from 'react-dom'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cdp, page, userEvent } from 'vitest/browser'
import { RunningBarSlot, RunningTokenBar, type RunningToken } from '@/components/RunningTokenBar'
import { ChatBottomDock } from '@/components/chat/ChatBottomDock'
import { UiPortalContainerProvider } from '@gugu/session-ui/react/primitives'
import { until, waitForEntranceSettled } from '../../../../../../../tests/support/awaitCondition'
import { i18n } from '@/i18n'
import '@/i18n/registerAgentsCatalog'
import '@/styles/tokens.css'
import '@renderer/index.css'

// Real token, flex row, dock, ResizeObserver and Base UI popover; avatar drawing and message fetching
// do not own this geometry contract.
vi.mock('@/components/Avatar', () => ({ Avatar: () => <span style={{ display: 'inline-block', width: 16, height: 16, flexShrink: 0 }} /> }))
vi.mock('@/components/MessagePreviewCard', () => ({ MessagePreviewCard: () => <div data-testid="preview-body" tabIndex={-1} style={{ width: 300, height: 360 }} /> }))
vi.mock('@/platform', () => ({ platform: { kind: 'web' } }))

const VIEWPORT_HEIGHT = 800
let root: Root | null = null
let column: HTMLDivElement | null = null
/** The phone shell's portal layer: on a phone every popup (the +N panel, a card) is portaled into it, side by side. */
let layer: HTMLDivElement | undefined

const tokens = (count: number, mine: (index: number) => boolean): RunningToken[] => Array.from({ length: count }, (_, index) => ({
  id: `agent-${index}`, name: `Agent ${index} with a long task name`, avatarUrl: null, avatarSeed: String(index),
  stateKey: 'running', toolCount: 0, lastActiveAt: null, mine: mine(index),
}))

const shown = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
  .filter(element => getComputedStyle(element).visibility !== 'hidden' && element.getBoundingClientRect().width > 0)
const rowTops = () => new Set(shown('.rtb-bar > .rtb-tok, .rtb-bar > .rtb-more').map(element => Math.round(element.getBoundingClientRect().top)))
// The open panel. A closed one stays in the document while its exit animations run (how long depends on the machine:
// past 300 ms on Linux headless Chromium, not on macOS), with data-open already gone: an open panel is one with data-open.
const panel = () => document.querySelector<HTMLElement>('.rtb-ov[data-open]')
const composer = () => column!.querySelector<HTMLElement>('[data-composer-geometry]')!

async function mount(width: number, list: RunningToken[], onTokenClick = vi.fn(), previewChatId: string | null = null) {
  column!.style.width = `${width}px`
  const render = (items: RunningToken[]) => root!.render(
    <UiPortalContainerProvider value={layer}>
      <ChatBottomDock reserve={false} above={<RunningBarSlot>
        <RunningTokenBar tokens={items} previewChatId={previewChatId} onTokenClick={onTokenClick} />
      </RunningBarSlot>}>
        <textarea data-composer-geometry="" style={{ display: 'block', width: '100%', height: 110, resize: 'none', boxSizing: 'border-box' }} />
      </ChatBottomDock>
    </UiPortalContainerProvider>,
  )
  render([])
  await until('the dock and composer are laid out', () => composer()?.getBoundingClientRect().height === 110)
  const original = composer().getBoundingClientRect()
  // The row is fitted in the next frame's ResizeObserver step, before that frame paints: judge it after a frame.
  flushSync(() => render(list))
  await new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve)))
  await until('the strip fits its one row', () => shown('.rtb-tok').length > 0 && rowTops().size === 1
    && shown('.rtb-tok').length + Number(column!.querySelector('.rtb-more')?.textContent?.slice(1) ?? 0) === list.length)
  return { original, render }
}

beforeEach(async () => {
  await page.viewport(1200, VIEWPORT_HEIGHT)
  await i18n.changeLanguage('en-US')
  document.body.style.margin = '0'
  column = document.createElement('div')
  column.className = 'gugu-skin'
  Object.assign(column.style, { position: 'fixed', left: '32px', bottom: '12px', height: '700px' })
  document.body.appendChild(column)
  root = createRoot(column)
})

afterEach(() => {
  root?.unmount()
  column?.remove()
  layer?.remove()
  layer = undefined
  root = null
  column = null
})

describe('running strip: one row, +N opens a grouped, capped, scrolling panel', () => {
  for (const count of [12, 18]) it(`settles ${count} tokens when removing an overflow digit makes the counter wider`, async () => {
    const narrow = count - 1, wide = count - 2
    const label = (n: number) => JSON.stringify(i18n.t('runtime.viewMore', { ns: 'agents', count: n }))
    const style = document.createElement('style')
    // These are the physical WebView's measured widths. Attribute selectors
    // change synchronously with the real counter, unlike an async observer mock.
    style.textContent = `.rtb-bar > .rtb-tok { width:168px }
      .rtb-bar > [data-message-preview-trigger="agent-0"] { width:144px }
      .rtb-bar > [data-message-preview-trigger="agent-1"] { width:134px }
      .rtb-more[aria-label=${label(narrow)}] .rtb-pill { box-sizing:border-box; width:${count === 12 ? 32 : 34}px }
      .rtb-more[aria-label=${label(wide)}] .rtb-pill { box-sizing:border-box; width:35px }`
    document.head.append(style)
    try {
      const list = tokens(count, () => false).map(token => ({ ...token, name: 'A' }))
      await mount(360, list) // the real dock leaves 16px on each side
      expect(column!.querySelector('.rtb-bar')!.parentElement!.clientWidth).toBe(328)
      expect(shown('.rtb-bar > .rtb-tok')).toHaveLength(1)
      expect(column!.querySelector('.rtb-more')?.textContent).toBe(`+${narrow}`)
      for (let pass = 0; pass < 3; pass++) {
        column!.style.width = '361px'
        await until('two tokens fit the wider viewport', () => shown('.rtb-bar > .rtb-tok').length === 2)
        column!.style.width = '360px'
        await until('the narrower viewport settles with one token', () => shown('.rtb-bar > .rtb-tok').length === 1)
      }
    } finally { style.remove() }
  })

  it('only trims a wide first name at the row edge and keeps the overflow control visible', async () => {
    const [first, second] = tokens(2, () => false)
    await mount(375, [{ ...first!, name: 'Long agent name for the finance and reconciliation team that will not fit' }, second!])
    const [firstPill, more] = shown('.rtb-bar > .rtb-tok, .rtb-bar > .rtb-more')
    const label = firstPill!.querySelector<HTMLElement>('.rtb-nm')!
    const row = firstPill!.parentElement!.getBoundingClientRect()
    expect(more!.textContent).toBe('+1')
    expect(more!.getBoundingClientRect().right).toBeLessThanOrEqual(row.right + 1)
    expect(more!.getBoundingClientRect().left).toBeLessThanOrEqual(firstPill!.getBoundingClientRect().right + 9)
    expect(firstPill!.getBoundingClientRect().width).toBeGreaterThan(row.width * 0.8)
    expect(label.scrollWidth).toBeGreaterThan(label.clientWidth)
  })

  for (const width of [320, 900]) for (const count of [1, 20, 60]) {
    it(`${width}px, ${count} agents`, async () => {
      const onTokenClick = vi.fn()
      const { original } = await mount(width, tokens(count, index => index % 3 === 0), onTokenClick)
      const inComposer = (element: HTMLElement) => {
        const box = element.getBoundingClientRect()
        expect(box.left).toBeGreaterThanOrEqual(original.left - 1)
        expect(box.right).toBeLessThanOrEqual(original.right + 1)
      }
      shown('.rtb-bar > .rtb-tok, .rtb-bar > .rtb-more').forEach(inComposer)
      expect(composer().getBoundingClientRect().top).toBe(original.top)

      const more = column!.querySelector<HTMLElement>('.rtb-more')
      if (!more) { expect(count).toBe(1); return }
      const collapsed = shown('.rtb-bar > .rtb-tok').map(element => element.dataset.messagePreviewTrigger!)
      const bar = column!.querySelector('.rtb-bar')!.getBoundingClientRect()
      await userEvent.hover(more)
      await until('the panel opens above the strip', () => (panel()?.getBoundingClientRect().height ?? 0) > 0
        && panel()!.closest('[data-slot="popover-positioner"]')?.getAttribute('data-side') === 'top')
      const popup = panel()!
      await waitForEntranceSettled(popup) // the entry scale settles
      const box = popup.getBoundingClientRect()
      expect(Math.abs(box.width - bar.width)).toBeLessThanOrEqual(1)
      inComposer(popup)
      expect(box.bottom).toBeLessThanOrEqual(bar.top + 1)
      expect(box.top).toBeGreaterThanOrEqual(0)
      expect(box.height).toBeLessThanOrEqual(VIEWPORT_HEIGHT * 0.4 + 1)
      expect(getComputedStyle(popup).overflowY).toBe('auto')
      expect(composer().getBoundingClientRect().top).toBe(original.top)

      // Grouped: Mine first, then Others; every overflow agent appears exactly once, in its group.
      const groups = [...popup.querySelectorAll<HTMLElement>('[role="group"]')]
      const expanded = groups.flatMap(group => [...group.querySelectorAll<HTMLElement>('[data-message-preview-trigger]')])
      expect(new Set([...collapsed, ...expanded.map(element => element.dataset.messagePreviewTrigger!)]).size).toBe(count)
      expect(expanded).toHaveLength(count - collapsed.length)
      const mineIds = new Set(tokens(count, index => index % 3 === 0).filter(token => token.mine).map(token => token.id))
      const labels = groups.map(group => group.getAttribute('aria-label'))
      if (labels.length === 2) expect(labels).toEqual(['Mine', 'Others'])
      for (const group of groups) {
        const ids = [...group.querySelectorAll<HTMLElement>('[data-message-preview-trigger]')].map(element => element.dataset.messagePreviewTrigger!)
        expect(new Set(ids.map(id => mineIds.has(id))).size).toBe(1)
        if (labels.length === 2) expect(mineIds.has(ids[0])).toBe(group.getAttribute('aria-label') === 'Mine')
      }
      if (count === 60) expect(popup.scrollHeight).toBeGreaterThan(popup.clientHeight)

      const last = expanded.at(-1)!
      last.scrollIntoView({ block: 'nearest' })
      await until('the last overflow agent scrolls into the panel', () => {
        const chip = last.getBoundingClientRect(), viewport = popup.getBoundingClientRect()
        return chip.top >= viewport.top - 1 && chip.bottom <= viewport.bottom + 1
      })
      inComposer(last)
      await userEvent.hover(composer())
      await until('the panel collapses once the pointer leaves', () => !panel())
      await userEvent.hover(more)
      await until('the panel reopens', () => !!panel())
      const lastId = last.dataset.messagePreviewTrigger!
      await userEvent.click(panel()!.querySelector<HTMLElement>(`[data-message-preview-trigger="${lastId}"]`)!)
      expect(onTokenClick).toHaveBeenCalledWith(lastId)
      composer().focus() // picking an agent inserts its @ mention, which focuses the composer
      await userEvent.hover(composer())
      await until('the panel collapses after an agent was picked', () => !panel())
      expect(composer().getBoundingClientRect().top).toBe(original.top)
    })
  }

  it('draws no group names when every overflow agent has the same owner', async () => {
    await mount(320, tokens(20, () => false))
    await userEvent.hover(column!.querySelector<HTMLElement>('.rtb-more')!)
    await until('the panel opens', () => (panel()?.getBoundingClientRect().height ?? 0) > 0)
    expect(panel()!.querySelectorAll('[role="group"]')).toHaveLength(1)
    expect(panel()!.querySelector('.rtb-oh')).toBeNull()
    // An overflow token is the same pill as an inline one: the glyph is drawn, the state word lives only in the aria-label.
    const overflowToken = panel()!.querySelector<HTMLElement>('.rtb-otok')!
    expect(overflowToken.querySelector('.rtb-glyph')).not.toBeNull()
    expect(overflowToken.textContent).not.toContain(i18n.t('runtime.stateWord.running', { ns: 'agents' }))
    expect(overflowToken.getAttribute('aria-label')).toContain(i18n.t('runtime.stateWord.running', { ns: 'agents' }))
  })

  it('a parent re-render reads no layout while it commits', async () => {
    const list = tokens(20, () => false)
    const { render } = await mount(900, list)
    const reads: string[] = []
    const spied = [[Element.prototype, 'clientWidth'], [HTMLElement.prototype, 'offsetWidth']] as const
    const originals = spied.map(([proto, key]) => Object.getOwnPropertyDescriptor(proto, key)!)
    spied.forEach(([proto, key], index) => Object.defineProperty(proto, key, {
      configurable: true,
      get(this: Element) { reads.push(key); return originals[index].get!.call(this) },
    }))
    try {
      // The chat page rebuilds the token array on every render; each commit used to force a layout of what it had just written.
      for (let pass = 0; pass < 5; pass++) flushSync(() => render(list.map(token => ({ ...token }))))
    } finally {
      spied.forEach(([proto, key], index) => Object.defineProperty(proto, key, originals[index]))
    }
    expect(reads).toEqual([])
    expect(shown('.rtb-tok').length + Number(column!.querySelector('.rtb-more')?.textContent?.slice(1) ?? 0)).toBe(list.length)
  })

  it('phone: the same one row, and a tap on +N opens the panel', async () => {
    await page.viewport(390, VIEWPORT_HEIGHT)
    window.dispatchEvent(new Event('resize'))
    Object.assign(column!.style, { left: '0px' })
    const { original } = await mount(390, tokens(20, index => index < 5))
    expect(Math.abs(shown('.rtb-bar > .rtb-tok')[0].getBoundingClientRect().left - original.left)).toBeLessThanOrEqual(1)
    await userEvent.click(column!.querySelector<HTMLElement>('.rtb-more')!)
    await until('the tapped panel stays open', () => (panel()?.getBoundingClientRect().height ?? 0) > 0)
    expect(panel()!.querySelectorAll('[role="group"]')).toHaveLength(2)
  })

  // The list reorders whenever an agent speaks and grows or shrinks as agents start and stop: none of that is a reason to
  // take away the +N panel someone is reading. A changed list used to be shown whole for one render, so the +N unmounted.
  it('an open +N panel stays open while the running list reorders, grows and shrinks', async () => {
    const list = tokens(20, () => false)
    const { render } = await mount(390, list)
    await userEvent.click(column!.querySelector<HTMLElement>('.rtb-more')!)
    await until('the panel opens', () => (panel()?.getBoundingClientRect().height ?? 0) > 0)
    const popup = panel()!
    const frame = () => new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve)))
    const updates = [
      [list[19]!, ...list.slice(0, 19)], // the last one spoke: it moves to the front
      [...list, ...tokens(22, () => false).slice(20)], // two more started
      list.slice(0, 18), // and stopped again
    ]
    for (const next of updates) {
      let unmounted = false
      const watch = new MutationObserver(() => { if (!popup.isConnected) unmounted = true })
      watch.observe(document.body, { childList: true, subtree: true })
      flushSync(() => render(next))
      await frame()
      await frame()
      watch.disconnect()
      expect(unmounted).toBe(false)
      expect(panel()).toBe(popup)
    }
  })

  // Desktop: hovering +N opens the panel; clicking a pill in it picks that agent (an @, and the composer takes focus). The
  // pick is done with the panel, even with the pointer still resting on it.
  it('picking an agent in a hover-opened panel closes the panel', async () => {
    const onTokenClick = vi.fn(() => composer().focus())
    await mount(1200, tokens(60, () => false), onTokenClick)
    await userEvent.hover(column!.querySelector<HTMLElement>('.rtb-more')!)
    await until('the panel opens', () => (panel()?.getBoundingClientRect().height ?? 0) > 0)
    await userEvent.click(panel()!.querySelector<HTMLElement>('[data-message-preview-trigger]')!)
    expect(onTokenClick).toHaveBeenCalledTimes(1)
    await until('the panel closes', () => panel() === null)
  })
})

type Session = { send: (method: string, params: object) => Promise<unknown> }
/** CDP takes top-page coordinates; map through every test frame's offset and scale. */
function toPage(x: number, y: number) {
  for (let current: Window = window; current.frameElement; current = current.parent) {
    const frame = current.frameElement as HTMLElement, box = frame.getBoundingClientRect()
    const scale = box.width / frame.offsetWidth
    x = box.left + (frame.clientLeft + x) * scale
    y = box.top + (frame.clientTop + y) * scale
  }
  return { x, y }
}
const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', at?: { x: number; y: number }) =>
  (cdp() as unknown as Session).send('Input.dispatchTouchEvent', { type, touchPoints: at ? [toPage(at.x, at.y)] : [] })
const middle = (element: Element) => { const box = element.getBoundingClientRect(); return { x: box.left + box.width / 2, y: box.top + box.height / 2 } }
const rest = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
async function press(element: Element, ms: number) {
  await touch('touchStart', middle(element))
  await rest(ms)
  await touch('touchEnd')
  await rest(300)
}
const openCard = () => document.querySelector<HTMLElement>('[data-row-hover-card="running-agent"]')

// Phone: a long press opens a running agent's card; the card and the +N panel it came from stay until the reader dismisses
// them. The presses are real touches (CDP), so the pointer events a lifting finger makes are the browser's own.
describe("phone: a running agent's card from the +N panel", () => {
  beforeEach(() => {
    layer = document.createElement('div')
    document.body.appendChild(layer)
  })

  async function openFromPanel() {
    await page.viewport(390, VIEWPORT_HEIGHT)
    window.dispatchEvent(new Event('resize'))
    Object.assign(column!.style, { left: '0px' })
    const list = tokens(6, () => true)
    const { render } = await mount(390, list, vi.fn(), 'room')
    await press(column!.querySelector('.rtb-more')!, 40)
    await until('the panel opens', () => (panel()?.getBoundingClientRect().height ?? 0) > 0)
    const pill = panel()!.querySelector<HTMLElement>('[data-message-preview-trigger]')!
    await press(pill, 700)
    await until('the long press opens the card', () => openCard() !== null)
    return { list, render, pill, popup: panel()! }
  }

  // A finger lifting off the card is a pointerout with nowhere to go: that is not the pointer leaving the card. The finger
  // scrolls the card (a tap on it would open the agent's session).
  it('a touch on the card itself leaves the card open when the finger lifts', async () => {
    const { pill } = await openFromPanel()
    const key = openCard()!.getAttribute('data-row-hover-key')
    const from = middle(openCard()!.querySelector('[data-testid="preview-body"]')!)
    await touch('touchStart', from)
    for (const dy of [20, 40, 60, 80, 100, 120]) await touch('touchMove', { x: from.x, y: from.y - dy })
    await touch('touchEnd')
    await rest(300)
    expect(openCard()?.getAttribute('data-row-hover-key')).toBe(key)
    expect(pill.isConnected).toBe(true)
  })

  // Android focuses what a finger holds, and the card opens over the held pill: the long press moves focus from +N (focused
  // by the tap that opened the panel) into the card. The card is portaled beside the panel, not inside it, but it is one of
  // the panel's agents being read: the panel stays.
  it('the panel stays when the long press moves focus from +N into its card', async () => {
    const { popup } = await openFromPanel()
    column!.querySelector<HTMLElement>('.rtb-more')!.focus()
    openCard()!.querySelector<HTMLElement>('[data-testid="preview-body"]')!.focus()
    await rest(300)
    expect(panel()).toBe(popup)
    expect(openCard()).not.toBeNull()
  })

  // The running list reorders while a card is read: the agent held in the panel can move up into the bar. Its panel pill
  // unmounts and takes its card along, but the panel was opened by a tap and stays until the reader dismisses it.
  it('the panel stays when the agent whose card is open moves from +N into the bar', async () => {
    const { list, render, pill, popup } = await openFromPanel()
    const id = pill.getAttribute('data-message-preview-trigger')
    const held = list.find(token => token.id === id)!
    // A touch leaves :hover on whatever it last touched, where an Android finger's next press moves it; the mouse is parked
    // out of the way so no stale hover from the earlier presses stands in for a pointer over the panel.
    await (cdp() as unknown as Session).send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 })
    await rest(100)
    expect(panel()).toBe(popup)
    expect(openCard()).not.toBeNull()
    flushSync(() => render([held, ...list.filter(token => token !== held)]))
    await rest(300)
    expect(pill.isConnected).toBe(false)
    expect(panel()).toBe(popup)
  })
})
