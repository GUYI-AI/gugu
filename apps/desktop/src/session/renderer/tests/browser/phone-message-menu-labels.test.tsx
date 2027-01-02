/**
 * A phone's long-press message actions are cells under the bubble (owner 12-12): at most two rows of four, the rest behind
 * 更多, every label whole (wrapped, never cut), the panel within the screen. Before, they were a column of
 * 44px rows that took most of the screen from the message.
 */
import { afterEach, expect, it, vi, onTestFinished } from 'vitest'
import { page } from 'vitest/browser'
import { createRef, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import { pressSystemBack } from '../../../../../../../tests/support/systemBack'
import { getLocaleSnapshot, setLocalePreference } from '@/i18n'
import { PhoneMessageMenu } from '@/components/chat/PhoneMessageMenu'
import { messageActionItems } from '@/components/chat/messageActionItems'
import { menuLayout } from '@/session/shared/menu-table'
import { Reply } from '@/lib/icons'
import '@/i18n/registerMessagingCatalog'
import '@/styles/tokens.css'
import '@renderer/index.css'

vi.mock('@gugu/core/cloud/config', async (original) => ({ ...(await original<object>()), getSupabaseUrl: () => 'http://supabase.test.local', getSupabaseAnonKey: () => 'test-anon-key' }))

const initialLocale = getLocaleSnapshot().preference
let harness: ReturnType<typeof createReactHarness>
afterEach(() => {
  harness?.cleanup()
  document.documentElement.removeAttribute('data-phone-root')
  document.documentElement.style.removeProperty('--text-scale')
  setLocalePreference(initialLocale)
})

it.each([[376, 1.25], [376, 1], [320, 1.25]])('at %ipx with the system font at %s the long-press cells are two rows, every label whole, on screen', async (width, scale) => {
  await page.viewport(width, 800)
  setLocalePreference('en-US')
  document.documentElement.setAttribute('data-phone-root', '')
  document.documentElement.style.setProperty('--text-scale', String(scale))
  harness = createReactHarness()
  harness.container.className = 'gugu-skin emlight'
  const bubble = createRef<HTMLDivElement>()
  await renderWithAppProviders(harness, <>
    <div ref={bubble} style={{ position: 'fixed', left: 8, top: 60, width: 200, height: 40 }}>Short.</div>
    <EveryAction bubble={bubble} />
  </>)
  await until('menu laid out', () => document.querySelector<HTMLElement>('[data-testid="message-action-menu"]')?.style.visibility === '')
  const list = document.querySelector<HTMLElement>('[data-testid="message-action-menu"]')!
  // The list pops in from a smaller scale: measure it once it has landed.
  await until('settled', () => list.getAnimations({ subtree: true }).every(animation => animation.playState === 'finished'))
  const cells = [...list.querySelectorAll<HTMLElement>('[role="menuitem"]')]
  expect(cells.map(cell => cell.dataset.testid), 'seven cells and 更多').toEqual(
    ['reply', 'copy', 'quoteToComposer', 'selectText', 'openLinkSystem', 'copyLink', 'forward', 'more'].map(key => `message-action-${key}`))
  const cut = () => [...list.querySelectorAll<HTMLElement>('.gg-menu-item-label')]
    .filter(label => label.scrollWidth > label.clientWidth || label.scrollHeight > label.clientHeight).map(label => label.textContent)
  expect(cut(), 'labels cut short').toEqual([])
  const box = list.getBoundingClientRect()
  expect(new Set(cells.map(cell => Math.round(cell.getBoundingClientRect().top))).size, 'two rows').toBe(2)
  expect(box.left, 'on screen').toBeGreaterThanOrEqual(8)
  expect(box.right, 'on screen').toBeLessThanOrEqual(width - 8)

  // More uses the same cells for the remaining actions, in table order.
  cells.at(-1)!.click()
  await until('more rows', () => !!list.querySelector('[data-testid="message-action-more-back"]'))
  expect([...list.querySelectorAll<HTMLElement>('[role="menuitem"]')].map(row => row.dataset.testid)).toEqual(
    ['more-back', 'openTopic', 'download', 'saveSticker', 'showInFolder', 'editMessage', 'forkTask', 'select', 'delete'].map(key => `message-action-${key}`))
  expect(list.querySelectorAll('.gg-phone-menu-cell')).toHaveLength(9)
  expect(cut(), 'labels cut short in More').toEqual([])
  // Android Back returns to the first grid with the menu still open.
  expect(await pressSystemBack()).toBe(true)
  await until('the cells again', () => !!list.querySelector('[data-testid="message-action-more"]'))
})

const item = (key: string) => ({ key, icon: Reply, label: key, onSelect: noop, ...(key === 'delete' ? { danger: true } : {}) })

// At 568 × 320 a three-row grid can fit exactly. Use one row or four, independent of font wrapping and strip load time.
it.each([3, 12])('keeps the landscape preview and last More action reachable with %i actions', async count => {
  await page.viewport(568, 320)
  setLocalePreference('en-US')
  document.documentElement.setAttribute('data-phone-root', '')
  harness = createReactHarness()
  harness.container.className = 'gugu-skin emlight'
  const bubble = createRef<HTMLDivElement>()
  const more = [...Array.from({ length: count - 1 }, (_, i) => item(`item-${i}`)), item('delete')]
  await renderWithAppProviders(harness, <>
    <div ref={bubble} style={{ position: 'fixed', left: 8, top: 40, width: 200, height: 200 }}>Long.</div>
    <PhoneMessageMenu open bubble={bubble} touchY={80} mine={false} top={[item('reply')]} more={more} reactionsDisabled={false} onReact={noop} onClose={noop} />
  </>)
  await until('menu laid out', () => document.querySelector<HTMLElement>('[data-testid="message-action-menu"]')?.style.visibility === '')
  const list = document.querySelector<HTMLElement>('[data-testid="message-action-menu"]')!
  list.querySelector<HTMLElement>('[data-testid="message-action-more"]')!.click()
  await until('more rows', () => !!list.querySelector('[data-testid="message-action-delete"]'))
  await until('settled', () => list.getAnimations({ subtree: true }).every(animation => animation.playState === 'finished'))
  await until('laid out again', () => list.getBoundingClientRect().bottom <= 320 - 8 + 0.5)
  const last = list.querySelector<HTMLElement>('[data-testid="message-action-delete"]')!
  if (count === 12) {
    expect(list.scrollHeight).toBeGreaterThan(list.clientHeight)
    last.scrollIntoView({ block: 'nearest' })
    expect(list.scrollTop).toBeGreaterThan(0)
  } else {
    expect(list.scrollHeight).toBe(list.clientHeight)
  }
  const row = last.getBoundingClientRect()
  expect(row.bottom).toBeLessThanOrEqual(list.getBoundingClientRect().bottom + 0.5)
  expect(row.bottom, 'last row reachable on screen').toBeLessThanOrEqual(320 - 8 + 0.5)
  expect(row.top).toBeGreaterThanOrEqual(list.getBoundingClientRect().top - 0.5)
  const preview = document.querySelector<HTMLElement>('.gg-phone-menu-preview')!
  // offsetHeight is the unscaled box (the lift scales it 1.035): the 48px minimum itself, not a scaled look-alike.
  if (count === 12) expect(preview.offsetHeight, 'clipped to the minimum preview').toBe(48)
  expect(preview.offsetHeight, 'the bubble keeps its 48px minimum preview').toBeGreaterThanOrEqual(48)
  expect(preview.getBoundingClientRect().top).toBeGreaterThanOrEqual(0)
})

it.each([
  [['copy', 'quoteToComposer', 'forward'], [], 'compact single chat menu'],
  [['copy', 'quoteToComposer', 'selectText', 'forward'], [], 'compact single chat menu with selection'],
  [['reply', 'forward', 'copy', 'download', 'saveSticker'], [], 'one row of five, no 更多'],
  [['reply', 'copy', 'forward', 'star', 'openTopic', 'download'], ['select', 'delete'], 'two rows, 更多 holds the folded two'],
  [['reply', 'copy', 'forward'], ['delete'], 'a 更多 of one row shows it in place'],
])('%j + %j: %s', async (top, more) => {
  await page.viewport(390, 844)
  setLocalePreference('en-US')
  document.documentElement.setAttribute('data-phone-root', '')
  harness = createReactHarness()
  harness.container.className = 'gugu-skin emlight'
  const bubble = createRef<HTMLDivElement>()
  await renderWithAppProviders(harness, <>
    <div ref={bubble} style={{ position: 'fixed', left: 8, top: 60, width: 200, height: 40 }}>Short.</div>
    <PhoneMessageMenu open bubble={bubble} touchY={80} mine={false} top={top.map(item)} more={more.map(item)} reactionsDisabled onReact={noop} onClose={noop} />
  </>)
  await until('menu laid out', () => document.querySelector<HTMLElement>('[data-testid="message-action-menu"]')?.style.visibility === '')
  const cells = [...document.querySelectorAll<HTMLElement>('[data-testid="message-action-menu"] [role="menuitem"]')]
  if (!more.length && top.length <= 4) {
    expect(cells[0].offsetWidth).toBeGreaterThanOrEqual(44)
    expect(cells[0].offsetWidth).toBeLessThanOrEqual(64)
  }
  const inPlace = more.length < 2
  expect(cells.map(cell => cell.dataset.testid)).toEqual([...top, ...(inPlace ? more : ['more'])].map(key => `message-action-${key}`))
  const rows = new Set(cells.map(cell => Math.round(cell.getBoundingClientRect().top))).size
  expect(rows).toBe(cells.length <= 5 ? 1 : 2)
})

// ＋ used to replace the strip with the catalog in the strip's own place: no way back, and the emoji under the finger were gone.
it('＋ swaps only the panel under the bubble for the catalog, and back', async () => {
  await page.viewport(390, 844)
  setLocalePreference('en-US')
  document.documentElement.setAttribute('data-phone-root', '')
  harness = createReactHarness()
  harness.container.className = 'gugu-skin emlight'
  const bubble = createRef<HTMLDivElement>()
  await renderWithAppProviders(harness, <>
    <div ref={bubble} style={{ position: 'fixed', left: 8, top: 160, width: 200, height: 40 }}>Short.</div>
    <EveryAction bubble={bubble} reactions />
  </>)
  const strip = () => document.querySelector<HTMLElement>('.gg-phone-menu-reactions')
  const list = () => document.querySelector<HTMLElement>('[data-testid="message-action-menu"]')!
  const settled = () => [strip()!, list()].every(el => el.getAnimations({ subtree: true }).every(animation => animation.playState === 'finished'))
  const place = () => [strip()!, list()].map(el => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.width].map(Math.round) })
  await until('strip drawn', () => strip()?.querySelectorAll('button').length === 7 && strip()!.style.visibility === '')
  await until('settled', settled)
  const before = place(), plus = strip()!.querySelectorAll('button')[6]!
  plus.click()
  await until('the catalog is in the panel', () => list().querySelectorAll('button').length === 30)
  await until('settled', settled)
  expect(place(), 'strip and panel keep their place and width').toEqual(before)
  expect(plus.getAttribute('aria-expanded')).toBe('true')
  expect([...document.querySelectorAll('[data-highlighted]')].filter(el => el !== plus), 'no emoji looks picked').toEqual([])
  const right = list().getBoundingClientRect().right
  expect([...list().querySelectorAll('button')].every(cell => cell.getBoundingClientRect().right <= right), 'every cell inside').toBe(true)
  plus.click()
  await until('the actions are back', () => !!list().querySelector('[data-testid="message-action-reply"]'))
})

// The panel growing taller than the room under it takes the group up: it slides there, by translate alone.
it('＋ near the bottom of the screen slides the group up', async () => {
  await page.viewport(390, 844)
  setLocalePreference('en-US')
  document.documentElement.setAttribute('data-phone-root', '')
  harness = createReactHarness()
  harness.container.className = 'gugu-skin emlight'
  // A build writes the token's 200ms as .2s.
  document.documentElement.style.setProperty('--dur-med', '.2s')
  onTestFinished(() => { document.documentElement.style.removeProperty('--dur-med') })
  const bubble = createRef<HTMLDivElement>()
  await renderWithAppProviders(harness, <>
    <div ref={bubble} style={{ position: 'fixed', left: 8, top: 660, width: 200, height: 40 }}>Short.</div>
    <EveryAction bubble={bubble} reactions />
  </>)
  const strip = () => document.querySelector<HTMLElement>('.gg-phone-menu-reactions')
  await until('strip drawn', () => strip()?.querySelectorAll('button').length === 7 && strip()!.style.visibility === '')
  await until('settled', () => document.querySelector('.gg-phone-menu')!.getAnimations({ subtree: true }).every(animation => animation.playState === 'finished'))
  const before = strip()!.offsetTop
  strip()!.querySelectorAll('button')[6]!.click()
  await until('the group moved up', () => strip()!.offsetTop < before)
  const slide = strip()!.getAnimations().map(animation => animation.effect as KeyframeEffect)
    .find(effect => effect.getKeyframes().some(frame => frame.translate !== undefined))!
  expect(slide.getKeyframes()[0]!.translate, 'from where it stood').toBe(`0px ${before - strip()!.offsetTop}px`)
  expect(slide.getTiming().duration, 'over the token’s time, however the build spells it').toBe(200)
})

const noop = () => {}
/** Every action a message can offer, so the longest English labels are in the list. */
function EveryAction({ bubble, reactions = false }: { bubble: RefObject<HTMLDivElement | null>; reactions?: boolean }) {
  const { t } = useTranslation('messaging')
  const { top, more } = menuLayout(messageActionItems({
    isRetracted: false, content: 'See https://example.com',
    onReply: noop, onCopy: noop, onQuoteToComposer: noop, onSelectText: noop, onOpenLinkSystem: noop, onCopyLink: noop,
    onForward: noop, onOpenTopic: noop, onDownload: noop, onSaveSticker: noop, onShowInFolder: noop, onEditMessage: noop,
    onForkSession: noop, onSelect: noop, onDelete: noop,
  }, t))
  return <PhoneMessageMenu open bubble={bubble} touchY={80} mine={false} top={top} more={more} reactionsDisabled={!reactions} onReact={noop} onClose={noop} />
}
