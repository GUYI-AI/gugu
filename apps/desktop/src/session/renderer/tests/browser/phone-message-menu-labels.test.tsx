/**
 * A phone's long-press message actions are cells under the bubble (owner 12-12): at most two rows of four, the rest behind
 * 更多, every label whole (wrapped, never cut), the panel within the screen. Before, they were a column of
 * 44px rows that took most of the screen from the message.
 */
import { afterEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { createRef, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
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
    ['reply', 'copy', 'quoteToComposer', 'selectText', 'openLink', 'openLinkSystem', 'copyLink', 'more'].map(key => `message-action-${key}`))
  const cut = [...list.querySelectorAll<HTMLElement>('.gg-menu-item-label')]
    .filter(label => label.scrollWidth > label.clientWidth || label.scrollHeight > label.clientHeight).map(label => label.textContent)
  expect(cut, 'labels cut short').toEqual([])
  const box = list.getBoundingClientRect()
  expect(new Set(cells.map(cell => Math.round(cell.getBoundingClientRect().top))).size, 'two rows').toBe(2)
  expect(box.left, 'on screen').toBeGreaterThanOrEqual(8)
  expect(box.right, 'on screen').toBeLessThanOrEqual(width - 8)

  // 更多 swaps the cells for the rest of the table, in its order; the menu stays open.
  cells.at(-1)!.click()
  await until('more rows', () => !!list.querySelector('[data-testid="message-action-more-back"]'))
  expect([...list.querySelectorAll<HTMLElement>('[role="menuitem"]')].map(row => row.dataset.testid)).toEqual(
    ['more-back', 'forward', 'openTopic', 'openFile', 'download', 'saveSticker', 'showInFolder', 'editMessage', 'forkTask', 'select', 'delete'].map(key => `message-action-${key}`))
})

it.each([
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
  const item = (key: string) => ({ key, icon: Reply, label: key, onSelect: noop, ...(key === 'delete' ? { danger: true } : {}) })
  await renderWithAppProviders(harness, <>
    <div ref={bubble} style={{ position: 'fixed', left: 8, top: 60, width: 200, height: 40 }}>Short.</div>
    <PhoneMessageMenu open bubble={bubble} touchY={80} mine={false} top={top.map(item)} more={more.map(item)} reactionsDisabled onReact={noop} onClose={noop} />
  </>)
  await until('menu laid out', () => document.querySelector<HTMLElement>('[data-testid="message-action-menu"]')?.style.visibility === '')
  const cells = [...document.querySelectorAll<HTMLElement>('[data-testid="message-action-menu"] [role="menuitem"]')]
  const inPlace = more.length < 2
  expect(cells.map(cell => cell.dataset.testid)).toEqual([...top, ...(inPlace ? more : ['more'])].map(key => `message-action-${key}`))
  const rows = new Set(cells.map(cell => Math.round(cell.getBoundingClientRect().top))).size
  expect(rows).toBe(cells.length <= 5 ? 1 : 2)
})

const noop = () => {}
/** Every action a message can offer, so the longest English labels are in the list. */
function EveryAction({ bubble }: { bubble: RefObject<HTMLDivElement | null> }) {
  const { t } = useTranslation('messaging')
  const { top, more } = menuLayout(messageActionItems({
    isRetracted: false, content: 'See https://example.com', hasSelection: false,
    onReply: noop, onCopy: noop, onQuoteToComposer: noop, onSelectText: noop, onOpenLink: noop, onOpenLinkSystem: noop, onCopyLink: noop,
    onForward: noop, onOpenTopic: noop, onOpenFile: noop, onDownload: noop, onSaveSticker: noop, onShowInFolder: noop, onEditMessage: noop,
    onForkSession: noop, onSelect: noop, onDelete: noop,
  }, t))
  return <PhoneMessageMenu open bubble={bubble} touchY={80} mine={false} top={top} more={more} reactionsDisabled onReact={noop} onClose={noop} />
}
