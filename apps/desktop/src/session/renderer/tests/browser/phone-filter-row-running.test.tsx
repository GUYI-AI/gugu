/** @@@filter-row-running — in the compact phone inbox the running count sits in the filter row. It lines up with the filter pill, keeps the row's height, and keeps its 44 px hit area. */
import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { ChatListPanel } from '@/components/ChatListPanel'
import { toggleSidebarFilter } from '@/lib/sidebarChatsBridge'
import { LocalizationProvider, setLocalePreference } from '@/i18n'
import { chat, displayIdentity, createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import '@renderer/index.css'
import '@/styles/tokens.css'
import '@/mobile/phone-shell.css'
import '@/mobile/phone-look.css'
import '@/mobile/phone-inbox-panels.css'
import '@/mobile/phone-inbox.css'
import '@/i18n/registerMessagingCatalog'
import '@/i18n/registerMainCatalog'
import '@/i18n/registerContactsCatalog'
import '@renderer/lib/stores/app-state'

vi.mock('@/platform', async () => {
  const { platform } = await import('../../../../../../../tests/support/capacitorPlatformTestDouble')
  return { platform: { ...platform, capabilities: { ...platform.capabilities, barcodeScan: true } } }
})
vi.mock('@/lib/chat', () => import('../../../../../../../tests/support/contactsChatServiceTestDouble'))
const presence = vi.hoisted(() => ({ working: false }))
vi.mock('@/hooks/useAgentDisplayStatus', async () => ({
  ...await import('../../../../../../../tests/support/agentDisplayStatusTestDouble'),
  useAgentDisplayStatuses: () => presence.working ? { 'w': 'working' } : {},
}))
let harness: ReturnType<typeof createReactHarness>
afterEach(() => { presence.working = false; harness.cleanup(); document.documentElement.removeAttribute('data-phone-shell') })

async function render(locale: 'en-US' | 'zh-CN', width: number, working: boolean) {
  await page.viewport(width, 694)
  setLocalePreference(locale)
  document.documentElement.dataset.theme = 'light'
  document.documentElement.setAttribute('data-phone-shell', '')
  presence.working = working
  harness = createReactHarness()
  Object.assign(harness.container.style, { position: 'fixed', inset: '0', display: 'flex', background: 'var(--bg)' })
  const agent = chat({ id: 'dm', kind: 'dm', peer_user_id: 'w', last_message_at: '2026-06-05T00:00:00Z', marked_unread: true })
  await renderWithAppProviders(harness, <LocalizationProvider><ChatListPanel mobile onOpenSessionCreate={() => {}} /></LocalizationProvider>,
    { chat: { chats: [agent], identitiesById: { w: displayIdentity('w', { type: 'agent', display_name: 'Worker' }) } } })
  await vi.waitFor(() => expect(harness.container.querySelector('[data-chat-row="dm"]')).not.toBeNull())
  if (working) await vi.waitFor(() => expect(harness.container.querySelector('[data-testid="phone-running-only"]')).not.toBeNull())
  const box = (selector: string) => harness.container.querySelector<HTMLElement>(selector)!.getBoundingClientRect()
  return { row: box('[data-testid="phone-inbox-filters"]'), trigger: box('[data-phone-filter-trigger]'), list: box('[data-chat-row="dm"]') }
}

it.each([['en-US', 348], ['zh-CN', 348], ['en-US', 320], ['zh-CN', 320]] as const)('%s at %i: the count lines up with the filter pill and keeps the row', async (locale, width) => {
  const bare = await render(locale, width, false)
  await act(async () => harness.cleanup())
  const { row, trigger, list } = await render(locale, width, true)
  const toggle = harness.container.querySelector<HTMLElement>('[data-testid="phone-running-only"]')!
  const pill = toggle.querySelector('span')!.getBoundingClientRect()
  const face = getComputedStyle(harness.container.querySelector('[data-phone-filter-trigger]')!, '::before')
  const faceTop = trigger.top + parseFloat(face.top), faceBottom = trigger.bottom - parseFloat(face.bottom)

  expect([row.height, list.top]).toEqual([bare.row.height, bare.list.top])
  expect(pill.top + pill.height / 2).toBeCloseTo((faceTop + faceBottom) / 2, 1)
  expect(pill.height).toBeCloseTo(faceBottom - faceTop, 1)
  expect(pill.left - trigger.right).toBeCloseTo(8, 0)
  // The hit area stays 44 × 44: from the trigger's edge across the pill, and from the button's bottom 44 px up
  // into the empty title space. It covers neither the trigger nor the first conversation row.
  const y = pill.top + pill.height / 2, button = toggle.getBoundingClientRect()
  for (const [x, at] of [[trigger.right + 1.5, y], [trigger.right + 43.5, y], [pill.left + 1, pill.top - 10], [pill.left + 1, button.bottom - 43.5]]) expect(toggle.contains(document.elementFromPoint(x, at))).toBe(true)
  expect(document.elementFromPoint(trigger.right - 1.5, y)?.closest('[data-phone-filter-trigger]')).not.toBeNull()
  expect(document.elementFromPoint(pill.left + pill.width / 2, list.top + 0.5)?.closest('[data-chat-row="dm"]')).not.toBeNull()
})

/** The painted pill of a row control: its box minus the insets of the `::before` that draws it. */
function faceOf(control: HTMLElement) {
  const box = control.getBoundingClientRect(), face = getComputedStyle(control, '::before')
  return { top: box.top + parseFloat(face.top), bottom: box.bottom - parseFloat(face.bottom) }
}

it.each([['zh-CN', 405], ['en-US', 348], ['zh-CN', 320]] as const)('%s at %i: an active filter chip is painted level with the filter trigger and keeps the row', async (locale, width) => {
  const bare = await render(locale, width, true)
  await act(async () => harness.cleanup())
  await act(async () => toggleSidebarFilter('unread'))
  try {
    const { row, list } = await render(locale, width, true)
    const chip = harness.container.querySelector<HTMLElement>('[data-filter="unread"]')!
    const trigger = harness.container.querySelector<HTMLElement>('[data-phone-filter-trigger]')!
    expect(faceOf(chip)).toEqual(faceOf(trigger))
    expect([row.height, list.top]).toEqual([bare.row.height, bare.list.top])
  } finally { await act(async () => toggleSidebarFilter('unread')) }
})
