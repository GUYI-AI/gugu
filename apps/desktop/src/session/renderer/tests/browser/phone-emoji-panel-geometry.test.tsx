import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { cdp, page, userEvent } from 'vitest/browser'
import { REACTIONS } from '@gugu/core/shared/ui/reactionCatalog'
import ComposerExpressionPicker from '@/components/chat/ComposerExpressionPicker'
import { PhoneComposerPanel } from '@/components/chat/PhoneComposerPanel'
import { LocalizationProvider, getLocaleSnapshot, setLocalePreference } from '@/i18n'
import { findComposerFluentEmoji } from '@/lib/stickers/composerFluentEmojiCatalog'
import { readExpressionPreferences, writeExpressionPreferences } from '@/lib/stickers/expressionPreferences'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@gugu/session-ui/styles/global'
import '@gugu/session-ui/theme/theme.css'
import '@gugu/session-ui/theme/semantic.css'
import '@gugu/session-ui/styles/base.css'
import '@renderer/index.css'
import '@/styles/tokens.css'
import '@/mobile/phone-shell.css'
import '@/mobile/phone-look.css'
import '@/i18n/registerMessagingCatalog'

vi.mock('@/lib/stickers/stickerLibraryRepository', async original => ({
  ...await original<object>(), listStickerPage: async () => ({ items: [], next: null }),
}))

const catalog = findComposerFluentEmoji('')
const account = 'phone-emoji-geometry-fixture'
const saved = readExpressionPreferences(account)
const locale = getLocaleSnapshot().preference
let root: Root | undefined
let host: HTMLDivElement | undefined
afterEach(() => {
  root?.unmount(); host?.remove()
  writeExpressionPreferences(account, saved)
  setLocalePreference(locale)
  document.documentElement.removeAttribute('data-theme')
})
async function mount(width: number, theme: string, recentCount = 5, height = 296) {
  await page.viewport(width, 844)
  setLocalePreference('en-US'); document.documentElement.dataset.theme = theme
  writeExpressionPreferences(account, { recent: REACTIONS.slice(0, recentCount).map(item => 'emoji:' + item.emoji) })
  host = document.body.appendChild(document.createElement('div'))
  host.dataset.phoneShell = ''
  host.style.cssText = 'position:fixed;bottom:0;left:0;right:0'
  root = createRoot(host)
  const pick = vi.fn()
  const close = vi.fn()
  const render = async (height: number) => act(async () => root!.render(<LocalizationProvider>
    <PhoneComposerPanel id="emoji-geometry" onClose={close} height={height} occupied={0}>
      <ComposerExpressionPicker accountId={account} shelfUserId={account} canStage mobile inFlow measuredSlot onClose={close} onEmoji={pick} onSticker={async () => false} />
    </PhoneComposerPanel>
  </LocalizationProvider>))
  await render(height)
  await until('real in-flow emoji grid', () => !!host!.querySelector('[role="toolbar"] button'))
  return { render, pick, close, buttons: () => [...host!.querySelectorAll<HTMLButtonElement>('[role="toolbar"] button')] }
}

it.each([
  { width: 347, theme: 'light' }, { width: 347, theme: 'dark' },
  { width: 390, theme: 'light' }, { width: 390, theme: 'dark' },
])('fits all signed rows and keeps real picks/keyboard targets at $width/$theme', async ({ width, theme }) => {
  const { buttons, pick, close } = await mount(width, theme)
  await until('row layout settled', () => buttons()[0].getBoundingClientRect().height > 0)
  expect(buttons()).toHaveLength(5 + catalog.length)
  expect(buttons().map(button => button.getBoundingClientRect().height)).toEqual(Array(buttons().length).fill(32))
  expect(getComputedStyle(buttons()[0]).fontSize).toBe('24px')
  const headers = [...host!.querySelectorAll<HTMLElement>('h3')]
  expect(headers.map(header => header.getBoundingClientRect().height)).toEqual([32, 32])
  expect(headers.map(header => getComputedStyle(header).fontSize)).toEqual(['12px', '12px'])
  expect(getComputedStyle(headers[0]).getPropertyValue('-webkit-font-smoothing')).toBe('auto')
  const panel = host!.querySelector<HTMLElement>('[role="tabpanel"]')!
  expect(panel.scrollHeight).toBeGreaterThan(panel.clientHeight)
  const selected = host!.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')!
  const swatch = host!.appendChild(document.createElement('span')); swatch.style.background = 'var(--selected)'
  expect(getComputedStyle(selected).backgroundColor).toBe(getComputedStyle(swatch).backgroundColor)
  swatch.remove()
  const order = buttons().map(button => button.getAttribute('aria-label'))
  buttons()[0].focus(); await userEvent.keyboard('{ArrowDown}')
  expect(document.activeElement).toBe(buttons()[9])
  await page.elementLocator(buttons()[9]).click()
  expect(pick).toHaveBeenCalledWith(REACTIONS[4].emoji)
  expect(close).not.toHaveBeenCalled()
  expect(buttons().map(button => button.getAttribute('aria-label'))).toEqual(order)
  expect(readExpressionPreferences(account).recent[0]).toBe('emoji:' + REACTIONS[4].emoji)
})

const settleLayout = () => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))

it('recomputes on real width/slot resize without feeding its own content height back into layout', async () => {
  // Give the complete catalog enough room to exercise the width limit before hitting the 32px floor.
  const { render, buttons } = await mount(347, 'light', 0, 620)
  await settleLayout()
  expect(buttons()[0].getBoundingClientRect().height).toBe(35)
  await page.viewport(390, 844)
  await settleLayout()
  expect(buttons()[0].getBoundingClientRect().height).toBe(40)
  await render(530)
  await settleLayout()
  const shrunk = buttons()[0].getBoundingClientRect().height
  expect(shrunk).toBeGreaterThanOrEqual(32)
  expect(shrunk).toBeLessThan(40)
  await render(620); await page.viewport(347, 844)
  await settleLayout()
  expect(buttons()[0].getBoundingClientRect().height).toBe(35)
  expect(host!.querySelectorAll('h3')).toHaveLength(1)
  expect(buttons()).toHaveLength(catalog.length)
})

it('keeps the existing 24 recents and scrolls instead of clipping or shrinking them below the signed floor', async () => {
  const { buttons } = await mount(347, 'dark', 24)
  await settleLayout()
  expect(buttons()[0].getBoundingClientRect().height).toBe(32)
  expect(buttons()).toHaveLength(24 + catalog.length)
  const panel = host!.querySelector<HTMLElement>('[role="tabpanel"]')!
  expect(panel.scrollHeight).toBeGreaterThan(panel.clientHeight)
  buttons()[0].focus(); await userEvent.keyboard('{End}')
  expect(document.activeElement).toBe(buttons().at(-1))
  const bottom = buttons().at(-1)!.getBoundingClientRect().bottom
  expect(bottom).toBeLessThanOrEqual(panel.getBoundingClientRect().bottom)
})

it('reattaches measurement when returning from favorites without losing the real catalog or recent picks', async () => {
  const { buttons } = await mount(390, 'light')
  await settleLayout()
  const before = buttons().map(button => [button.getAttribute('aria-label'), button.getBoundingClientRect().height])
  expect(before).toHaveLength(5 + catalog.length)
  await page.getByRole('tab', { name: 'Favorites', exact: true }).click()
  await until('favorites active', () => !host!.querySelector('[role="toolbar"]'))
  await page.getByRole('tab', { name: 'Emoji', exact: true }).click()
  await until('emoji toolbar restored', () => !!host!.querySelector('[role="toolbar"]'))
  await settleLayout()
  expect(buttons().map(button => [button.getAttribute('aria-label'), button.getBoundingClientRect().height])).toEqual(before)
})

it.each([347, 390])('%i px: the signed emoji rows keep the full keyboard slot scale above a nonzero safe area', async width => {
  const insets = { top: 0, bottom: 24, left: 0, right: 0 }
  const { buttons, pick } = await mount(width, 'dark', 5, 575)
  await settleLayout()
  const rowHeight = buttons()[0].getBoundingClientRect().height
  expect(rowHeight).toBeGreaterThan(32)
  await cdp().send('Emulation.setSafeAreaInsetsOverride', { insets })
  try {
    const panel = host!.querySelector<HTMLElement>('[role="tabpanel"]')!
    const footer = host!.querySelector('[data-expression-footer]')!
    await until('the footer fits above the new safe area', () => footer.getBoundingClientRect().bottom === 844 - insets.bottom)
    await settleLayout()
    expect(buttons()[0].getBoundingClientRect().height).toBe(rowHeight)
    expect(panel.scrollHeight).toBeGreaterThan(panel.clientHeight)
    buttons()[0].focus(); await userEvent.keyboard('{End}')
    const last = buttons().at(-1)!
    expect(document.activeElement).toBe(last)
    expect(last.getBoundingClientRect().bottom).toBeLessThanOrEqual(footer.getBoundingClientRect().top)
    await page.elementLocator(last).click()
    expect(pick).toHaveBeenCalledWith(catalog.at(-1)!.emoji)
  } finally {
    await cdp().send('Emulation.setSafeAreaInsetsOverride', { insets: {} })
  }
})
