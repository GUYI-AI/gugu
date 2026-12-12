import { flushSync } from 'react-dom'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { RunningBarSlot, RunningTokenBar, type RunningToken } from '@/components/RunningTokenBar'
import { ChatBottomDock } from '@/components/chat/ChatBottomDock'
import { until, waitForEntranceSettled } from '../../../../../../../tests/support/awaitCondition'
import { i18n } from '@/i18n'
import '@/i18n/registerAgentsCatalog'
import '@gugu/session-ui/styles/global'
import '@gugu/session-shared/running-glyph.css'
import '@gugu/session-ui/theme/theme.css'
import '@gugu/session-ui/theme/semantic.css'
import '@gugu/session-ui/styles/base.css'
import '@renderer/index.css'
import '@/styles/tokens.css'
import '@/mobile/phone-shell.css'
import '@/mobile/phone-look.css'
import phoneDockStyles from '@/components/chat/phone-chat-dock.css?raw'

// Real token, flex row, dock, ResizeObserver and Base UI popover; avatar drawing and message fetching
// do not own this geometry contract.
vi.mock('@/components/Avatar', () => ({ Avatar: () => <span style={{ display: 'inline-block', width: 16, height: 16, flexShrink: 0 }} /> }))
vi.mock('@/components/MessagePreviewCard', () => ({ MessagePreviewCard: () => null }))
vi.mock('@/platform', () => ({ platform: { kind: 'web' } }))

const VIEWPORT_HEIGHT = 800
let root: Root | null = null
let column: HTMLDivElement | null = null

const tokens = (count: number, mine: (index: number) => boolean): RunningToken[] => Array.from({ length: count }, (_, index) => ({
  id: `agent-${index}`, name: `Agent ${index} with a long task name`, avatarUrl: null, avatarSeed: String(index),
  stateKey: 'running', toolCount: 0, lastActiveAt: null, mine: mine(index),
}))

const shown = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
  .filter(element => getComputedStyle(element).visibility !== 'hidden' && element.getBoundingClientRect().width > 0)
const rowTops = () => new Set(shown('.rtb-bar > .rtb-tok, .rtb-bar > .rtb-more').map(element => Math.round(element.getBoundingClientRect().top)))
const panel = () => document.querySelector<HTMLElement>('.rtb-ov')
const composer = () => column!.querySelector<HTMLElement>('[data-composer-geometry]')!

async function mount(width: number, list: RunningToken[], onTokenClick = vi.fn()) {
  column!.style.width = `${width}px`
  const render = (items: RunningToken[]) => root!.render(
    <ChatBottomDock reserve={false} above={<RunningBarSlot>
      <RunningTokenBar tokens={items} previewChatId={null} onTokenClick={onTokenClick} />
    </RunningBarSlot>}>
      <textarea data-composer-geometry="" style={{ display: 'block', width: '100%', height: 110, resize: 'none', boxSizing: 'border-box' }} />
    </ChatBottomDock>,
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
})

const evidencePhase = 'after' as string
it.each(['light', 'dark'])('captures the exact 375px 125% running count in %s for review', async theme => {
  await page.viewport(375, 300)
  await i18n.changeLanguage('zh-CN')
  const html = document.documentElement
  const originalScale = html.style.getPropertyValue('--text-scale')
  html.setAttribute('data-phone-shell', '')
  html.dataset.theme = theme
  html.style.setProperty('--text-scale', '1.25')
  // The lazy production dock stylesheet follows the phone shell's global Chip rule.
  // Vitest's eager module graph loads them in the opposite order. Apply the actual dock CSS last.
  const dockStyles = document.head.appendChild(document.createElement('style'))
  dockStyles.textContent = phoneDockStyles
  column!.setAttribute('data-signed-phone-group', '')
  Object.assign(column!.style, { left: '0', bottom: '0', height: '150px', background: 'var(--bg)' })
  try {
    await mount(375, tokens(6, () => true).map(token => ({ ...token, name: '合成项目开发管理智能体正在处理一项任务' })))
    await until('one named token and the +5 count', () => shown('.rtb-tok').length === 1 && column!.querySelector('.rtb-more')?.textContent === '+5')
    await document.fonts.ready
    const count = column!.querySelector<HTMLElement>('.rtb-more .rtb-pill')!
    const named = shown('.rtb-tok')[0]!.querySelector<HTMLElement>('.rtb-pill')!
    await Promise.all(named.getAnimations().map(animation => animation.finished))
    // Capture the same frame of the decorative running glyph in the two independent test runs.
    for (const animation of named.querySelector('.gg-running-glyph__strip')?.getAnimations() ?? []) {
      animation.pause()
      animation.currentTime = 0
    }
    const range = document.createRange()
    range.selectNodeContents(count)
    const text = range.getBoundingClientRect()
    const pill = count.getBoundingClientRect()
    const namePill = named.getBoundingClientRect()
    const leftInset = text.left - pill.left
    const rightInset = pill.right - text.right
    expect(getComputedStyle(count).fontSize).toBe('15px')
    console.info('RUNNING-COUNT-EVIDENCE', evidencePhase, theme, JSON.stringify({
      viewport: innerWidth, fontPx: getComputedStyle(count).fontSize, leftInset, rightInset,
      x: pill.left, y: pill.top, width: pill.width, height: pill.height, namedY: namePill.top, namedHeight: namePill.height,
    }))
    expect(pill.top).toBe(namePill.top)
    expect(pill.height).toBe(namePill.height)
    expect(leftInset - rightInset).toBeCloseTo(evidencePhase === 'before' ? -12 : 0, 1)
    await page.screenshot({ path: `test-results/5325-${evidencePhase}-375-125-${theme}.png` })
  } finally {
    dockStyles.remove()
    html.removeAttribute('data-phone-shell')
    delete html.dataset.theme
    html.style.setProperty('--text-scale', originalScale)
  }
})
