/** @@@filter-row-running — the phone inbox counts my own running agents beside the header filter, and filtering chips take their own row. */
import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { ChatListPanel } from '@/components/ChatListPanel'
import { queryClient } from '@/lib/replica'
import { contactCategories } from '@/lib/contactCategories'
import { clearSidebarCategory, toggleSidebarFilter } from '@/lib/sidebarChatsBridge'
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

async function render(locale: 'en-US' | 'zh-CN', width: number, working: boolean, mine = true, others: ReturnType<typeof chat>[] = []) {
  await page.viewport(width, 694)
  setLocalePreference(locale)
  document.documentElement.dataset.theme = 'light'
  document.documentElement.setAttribute('data-phone-shell', '')
  presence.working = working
  harness = createReactHarness()
  queryClient.setQueryData(['ownedAgents', 'user-1'], mine ? ['w'] : [])
  Object.assign(harness.container.style, { position: 'fixed', inset: '0', display: 'flex', background: 'var(--bg)' })
  const agent = chat({ id: 'dm', kind: 'dm', peer_user_id: 'w', last_message_at: '2026-06-05T00:00:00Z', marked_unread: true })
  await renderWithAppProviders(harness, <LocalizationProvider><ChatListPanel mobile onOpenSessionCreate={() => {}} /></LocalizationProvider>,
    { chat: { chats: [agent, ...others], identitiesById: { w: displayIdentity('w', { type: 'agent', display_name: 'Worker' }) } } })
  await vi.waitFor(() => expect(harness.container.querySelector('[data-chat-row="dm"]')).not.toBeNull())
  if (working && mine) await vi.waitFor(() => expect(harness.container.querySelector('[data-testid="phone-running-only"]')).not.toBeNull())
  const box = (selector: string) => harness.container.querySelector<HTMLElement>(selector)!.getBoundingClientRect()
  return { row: box('[data-testid="phone-inbox-filters"]'), trigger: box('[data-phone-filter-trigger]'), list: box('[data-chat-row="dm"]') }
}

it.each([['en-US', 348], ['zh-CN', 348], ['en-US', 320], ['zh-CN', 320]] as const)('%s at %i: my running agent is counted in the header without moving the list', async (locale, width) => {
  const bare = await render(locale, width, false)
  await act(async () => harness.cleanup())
  const { row, trigger, list } = await render(locale, width, true)
  const toggle = harness.container.querySelector<HTMLElement>('.gg-pane-header [data-testid="phone-running-only"]')!
  expect(toggle.textContent).toBe('1')
  expect([row.height, list.top]).toEqual([bare.row.height, bare.list.top])
  const button = toggle.getBoundingClientRect()
  expect(button.left).toBeGreaterThanOrEqual(trigger.right)
  expect(button.right).toBeLessThanOrEqual(harness.container.querySelector('.gg-pane-actions')!.getBoundingClientRect().left)
})

it('uses the same single group choice in the phone menu, list and removable chips', async () => {
  await render('en-US', 320, false, true, [
    chat({ id: 'room', kind: 'group', name: 'Team', peer_user_id: null }),
    chat({ id: 'friend', kind: 'dm', peer_user_id: 'alex', last_message_at: '2026-06-04T00:00:00Z' }),
  ])
  const first = { id: 'garden', name: 'Garden', members: ['person:w', 'chat:room', 'person:only-in-a-group'] }
  const other = { id: 'market', name: 'Market', members: ['person:alex'] }
  const shown = () => [...harness.container.querySelectorAll<HTMLElement>('[data-chat-row]')].map(node => node.dataset.chatRow).sort()
  expect(shown()).toEqual(['dm', 'friend', 'room'])
  const chip = () => harness.container.querySelector<HTMLElement>('[data-testid="phone-filter-chips"] [data-filter]')
  try {
    await act(async () => contactCategories.set([], [first, other]))
    await userEvent.click(harness.container.querySelector<HTMLElement>('[data-phone-filter-trigger]')!)
    await expect.element(page.getByText(/^(My groups|我的分组)$/)).toBeVisible()
    await page.getByRole('menuitemcheckbox', { name: 'Garden' }).click()
    await vi.waitFor(() => expect(chip()?.textContent).toBe('Garden'))
    expect(shown()).toEqual(['dm', 'room'])
    await page.getByRole('menuitemcheckbox', { name: 'Market' }).click()
    await vi.waitFor(() => expect(shown()).toEqual(['friend']))
    expect(chip()?.textContent).toBe('Market')
    expect(harness.container.querySelectorAll('[data-filter]')).toHaveLength(1)
    await userEvent.keyboard('{Escape}')
    const name = '春'.repeat(40)
    await act(async () => contactCategories.set([], [first, { ...other, name }]))
    await vi.waitFor(() => expect(chip()?.textContent).toBe(name))
    const close = chip()!.querySelector('svg')!.getBoundingClientRect()
    expect(close.right).toBeLessThanOrEqual(window.innerWidth)
    expect(close.width).toBeCloseTo(close.height)
    await act(async () => chip()!.click())
    await vi.waitFor(() => expect(shown()).toEqual(['dm', 'friend', 'room']))
    expect(chip()).toBeNull()
  } finally { await act(async () => clearSidebarCategory()) }
})

it("does not count an agent that belongs to someone else", async () => {
  await render('en-US', 348, true, false)
  expect(harness.container.querySelector('[data-testid="phone-running-only"]')).toBeNull()
})

it.each([['zh-CN', 405], ['en-US', 348], ['zh-CN', 320]] as const)('%s at %i: only active filters add a row below the header', async (locale, width) => {
  const bare = await render(locale, width, true)
  await act(async () => harness.cleanup())
  await act(async () => toggleSidebarFilter('unread'))
  try {
    const { row, list } = await render(locale, width, true)
    const chip = harness.container.querySelector<HTMLElement>('[data-filter="unread"]')!
    const trigger = harness.container.querySelector<HTMLElement>('[data-phone-filter-trigger]')!
    expect(chip.getBoundingClientRect().top).toBeGreaterThanOrEqual(trigger.getBoundingClientRect().bottom)
    expect(row.height).toBe(bare.row.height)
    expect(list.top).toBeGreaterThan(bare.list.top)
  } finally { await act(async () => toggleSidebarFilter('unread')) }
})
