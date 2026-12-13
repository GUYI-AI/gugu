/** @@@link-down on the phone: beside the conversation list's title, smaller, on its baseline, over none of the header's buttons. */
import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { ChatListPanel } from '@/components/ChatListPanel'
import { LocalizationProvider, setLocalePreference } from '@/i18n'
import { link } from '@/lib/connection/link'
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import '@renderer/index.css'
import '@/styles/tokens.css'
import '@/mobile/phone-shell.css'
import '@/mobile/phone-look.css'
import '@/i18n/registerMessagingCatalog'
import '@/i18n/registerMainCatalog'
import '@/i18n/registerContactsCatalog'
import '@renderer/lib/stores/app-state'

vi.mock('@/platform', () => import('../../../../../../../tests/support/capacitorPlatformTestDouble'))
vi.mock('@/lib/chat', () => import('../../../../../../../tests/support/contactsChatServiceTestDouble'))
vi.mock('@/hooks/useAgentDisplayStatus', () => import('../../../../../../../tests/support/agentDisplayStatusTestDouble'))

let harness: ReturnType<typeof createReactHarness>
afterEach(async () => { await act(async () => link.os(true)); harness.cleanup(); document.documentElement.removeAttribute('data-phone-shell') })

/** The box of a text's glyph line, and where its baseline is: the bottom edge of an empty inline-block put after it. */
function baselineOf(element: Element): number {
  const mark = document.createElement('span')
  mark.style.cssText = 'display:inline-block;width:0;height:0'
  element.append(mark)
  const { bottom } = mark.getBoundingClientRect()
  mark.remove()
  return bottom
}

it.each([['zh-CN', 'light', 375], ['zh-CN', 'dark', 375], ['en-US', 'light', 375], ['en-US', 'dark', 320]] as const)('%s %s at %i', async (locale, theme, width) => {
  await page.viewport(width, 812)
  setLocalePreference(locale)
  document.documentElement.dataset.theme = theme
  document.documentElement.setAttribute('data-phone-shell', '')
  harness = createReactHarness()
  Object.assign(harness.container.style, { position: 'fixed', inset: '0', display: 'flex', background: 'var(--bg)' })
  await renderWithAppProviders(harness, <LocalizationProvider><ChatListPanel mobile onOpenSessionCreate={() => {}} /></LocalizationProvider>, { chat: { chats: [], activeChatId: null } })
  await act(async () => link.os(false))
  // Drawn once the link has been down 2 s (@@@shown-down).
  await vi.waitFor(() => expect(harness.container.querySelector('[data-testid="link-down"]')).not.toBeNull(), { timeout: 3_000 })
  if (import.meta.env.VITE_OWNER_CAPTURE_PHASE) await page.screenshot({ element: harness.container, path: `__screenshots__/phone-down-${locale}-${theme}-${width}.png` })
  const said = harness.container.querySelector<HTMLElement>('[data-testid="link-down"]')!
  const title = said.closest('h2')!, name = title.querySelector<HTMLElement>('span > span')!
  const [dot, words] = [...said.children].map((part) => part.getBoundingClientRect()), box = said.getBoundingClientRect()
  const button = harness.container.querySelector<HTMLElement>('.gg-pane-actions button')!
  expect(Math.ceil(dot!.right)).toBeLessThanOrEqual(button.getBoundingClientRect().left)
  if (words!.top >= box.bottom - 1) { // out of sight, whole: only where they do not fit (English in the fonts of this machine)
    expect(locale).toBe('en-US')
    expect(dot!.right + words!.width).toBeGreaterThan(title.getBoundingClientRect().right)
    return
  }
  expect(words!.right).toBeLessThanOrEqual(title.getBoundingClientRect().right + 0.5)
  expect(Math.abs(dot!.top + dot!.height / 2 - (words!.top + words!.height / 2))).toBeLessThanOrEqual(0.5)
  expect(Math.abs(baselineOf(said.children[1]!) - baselineOf(name))).toBeLessThanOrEqual(0.5)
  expect(words!.right).toBeLessThanOrEqual(button.getBoundingClientRect().left)
})
