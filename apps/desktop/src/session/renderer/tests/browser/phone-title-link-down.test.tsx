/** @@@link-down on the phone: beside the conversation list's title, smaller, aligned to the signed ink, over none of the header's buttons. */
import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { until, waitForEntranceSettled } from '../../../../../../../tests/support/awaitCondition'
import { ChatRowContextMenu } from '@/components/chat/ChatRowContextMenu'
import { installOwnedAgentEntry } from '@/lib/agents/ownedAgentConversation'
import type { ContactWithProfile } from '@gugu/core/shared/types/contacts'
import { ChatListPanel } from '@/components/ChatListPanel'
import { LocalizationProvider, setLocalePreference } from '@/i18n'
import { link } from '@/lib/connection/link'
import { NeedsYouHost } from '@/components/needsYou/NeedsYouHost'
import { addEntry, readEntries, unreadCount } from '@/lib/notification-center'
import { setSidebarNotificationsOpen } from '@/lib/sidebarChatsBridge'
import { chat, displayIdentity, createReactHarness, renderWithAppProviders, unread } from '../../../../../../../tests/support/testHarness'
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
  useAgentDisplayStatuses: () => presence.working ? { 'narrow-worker': 'working' } : {},
}))

let harness: ReturnType<typeof createReactHarness>
const defaultTextScale = document.documentElement.style.getPropertyValue('--text-scale')
afterEach(async () => { presence.working = false; document.documentElement.style.setProperty('--text-scale', defaultTextScale); await act(async () => { link.os(true); setSidebarNotificationsOpen(false) }); harness.cleanup(); document.documentElement.removeAttribute('data-phone-shell'); document.documentElement.removeAttribute('data-phone-root') })

/** The box of a text's glyph line, and where its baseline is: the bottom edge of an empty inline-block put after it. */
function baselineOf(element: Element): number {
  const mark = document.createElement('span')
  mark.style.cssText = 'display:inline-block;width:0;height:0'
  element.append(mark)
  const { bottom } = mark.getBoundingClientRect()
  mark.remove()
  return bottom
}

it.each([['zh-CN', 'light', 348], ['zh-CN', 'dark', 375], ['en-US', 'light', 375], ['en-US', 'dark', 320]] as const)('%s %s at %i', async (locale, theme, width) => {
  const height = width === 348 ? 694 : 812
  await page.viewport(width, height)
  setLocalePreference(locale)
  document.documentElement.dataset.theme = theme
  document.documentElement.setAttribute('data-phone-shell', '')
  harness = createReactHarness()
  Object.assign(harness.container.style, { position: 'fixed', inset: '0', display: 'flex', background: 'var(--bg)' })
  await renderWithAppProviders(harness, <LocalizationProvider><ChatListPanel mobile onOpenSessionCreate={() => {}} /></LocalizationProvider>, { chat: { chats: [], activeChatId: null } })
  await act(async () => link.os(false))
  // Drawn once the link has been down 2 s (@@@shown-down).
  await vi.waitFor(() => expect(harness.container.querySelector('[data-testid="link-down"]')).not.toBeNull(), { timeout: 3_000 })
  if (width === 348) {
    const filter = harness.container.querySelector<HTMLElement>('[data-phone-filter-trigger]')!
    const label = filter.querySelector('span')!.getBoundingClientRect()
    const button = filter.getBoundingClientRect()
    const face = getComputedStyle(filter, '::before')
    expect([button.height, face.top, face.bottom]).toEqual([33, '2.5px', '2.5px'])
    expect(label.top + label.height / 2).toBeCloseTo(button.top + button.height / 2, 1)
  }
  if (width === 348 && import.meta.env.VITE_PHONE_2694_A_CAPTURE) {
    expect(innerWidth).toBe(348)
    expect(innerHeight).toBe(694)
    await page.screenshot({ path: `__screenshots__/phone-2694-a/F08-offline-${innerWidth}x${innerHeight}.png`, animations: 'disabled' })
  }
  if (import.meta.env.VITE_OWNER_CAPTURE_PHASE) await page.screenshot({ element: harness.container, path: `__screenshots__/phone-down-${locale}-${theme}-${width}.png` })
  const said = harness.container.querySelector<HTMLElement>('[data-testid="link-down"]')!
  const title = said.closest('h2')!, name = title.querySelector<HTMLElement>('span > span')!
  const [dot, words] = [...said.children].map((part) => part.getBoundingClientRect()), box = said.getBoundingClientRect()
  const button = harness.container.querySelector<HTMLElement>('.gg-pane-actions button')!
  expect(Math.ceil(dot!.right)).toBeLessThanOrEqual(button.getBoundingClientRect().left)
  if (words!.top >= box.bottom - 1) { // out of sight, whole: only where they do not fit (English in the fonts of this machine)
    expect(locale).toBe('en-US')
    const gap = Number.parseFloat(getComputedStyle(said).columnGap)
    expect(dot!.right + gap + words!.width).toBeGreaterThan(box.right)
    return
  }
  expect(words!.right).toBeLessThanOrEqual(title.getBoundingClientRect().right + 0.5)
  expect(Math.abs(dot!.top + dot!.height / 2 - (words!.top + words!.height / 2))).toBeLessThanOrEqual(0.5)
  expect(baselineOf(name) - baselineOf(said.children[1]!)).toBeCloseTo(2.3, 0)
  const ink = said.firstElementChild!.firstElementChild!.getBoundingClientRect()
  expect(ink.width).toBeCloseTo(7.4, 1)
  expect(ink.height).toBeCloseTo(9.1, 1)
  expect(words!.right).toBeLessThanOrEqual(button.getBoundingClientRect().left)
})


it.each([320, 348])('keeps the running filter reachable after going offline at %i px / 150%', async (width) => {
  await page.viewport(width, 694)
  setLocalePreference('en-US')
  document.documentElement.dataset.theme = 'light'
  document.documentElement.setAttribute('data-phone-shell', '')
  document.documentElement.style.setProperty('--text-scale', '1.5')
  presence.working = true
  harness = createReactHarness()
  Object.assign(harness.container.style, { position: 'fixed', inset: '0', display: 'flex', background: 'var(--bg)' })
  const group = chat({ id: 'narrow-room', name: 'Planning', kind: 'group', ...unread(2) })
  const agent = chat({ id: 'narrow-dm', kind: 'dm', peer_user_id: 'narrow-worker', last_message_at: '2026-06-05T00:00:00Z' })
  await renderWithAppProviders(harness, <LocalizationProvider>
    <ChatListPanel mobile onOpenSessionCreate={() => {}} /><NeedsYouHost />
  </LocalizationProvider>, { chat: { chats: [group, agent], identitiesById: { 'narrow-worker': displayIdentity('narrow-worker', { type: 'agent', display_name: 'Worker' }) } } })
  await expect.element(page.getByTestId('notification-toggle')).toBeVisible()
  expect(harness.container.querySelectorAll('.gg-pane-actions button')).toHaveLength(4)
  expect(harness.container.querySelector('[data-chat-row="narrow-room"]')).not.toBeNull()
  const running = page.getByTestId('phone-running-only')
  await expect.element(running).toBeVisible()
  await running.click()
  await expect.element(running).toHaveAttribute('aria-pressed', 'true')
  expect(harness.container.querySelector('[data-chat-row="narrow-room"]')).toBeNull()
  await act(async () => link.os(false))
  await vi.waitFor(() => expect(harness.container.querySelector('[data-testid="link-down"]')).not.toBeNull(), { timeout: 3_000 })

  const toggle = harness.container.querySelector<HTMLElement>('[data-testid="phone-running-only"]')!
  const bounds = toggle.getBoundingClientRect()
  expect(toggle.closest('[data-testid="phone-inbox-filters"]')).not.toBeNull()
  const hit = getComputedStyle(toggle, '::after')
  expect([parseFloat(hit.width), parseFloat(hit.height)].every(side => side >= 44)).toBe(true)
  expect(toggle.contains(document.elementFromPoint(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2))).toBe(true)
  const offline = harness.container.querySelector<HTMLElement>('[data-testid="link-down"]')!
  const dot = offline.firstElementChild!.firstElementChild!.getBoundingClientRect()
  expect(dot.width).toBeGreaterThan(0)
  expect(dot.height).toBeGreaterThan(0)
  expect(dot.right).toBeLessThanOrEqual(offline.getBoundingClientRect().right)
  const heading = offline.closest('h2')!
  expect(getComputedStyle(heading).overflowX).toBe('hidden')
  const clip = heading.getBoundingClientRect()
  expect(dot.left).toBeGreaterThanOrEqual(clip.left)
  expect(dot.right).toBeLessThanOrEqual(clip.right)
  await running.click()
  await expect.element(running).not.toBeInTheDocument()
  await vi.waitFor(() => expect(harness.container.querySelector('[data-chat-row="narrow-room"]')).not.toBeNull())
})


it('opens the phone inbox menu and its group-create page, and retains row actions', async () => {
  await page.viewport(348, 694)
  setLocalePreference('zh-CN')
  document.documentElement.dataset.theme = 'light'
  document.documentElement.setAttribute('data-phone-shell', '')
  document.documentElement.setAttribute('data-phone-root', '')
  harness = createReactHarness()
  Object.assign(harness.container.style, { position: 'fixed', inset: '0', display: 'flex', background: 'var(--bg)' })
  const group = chat({ id: 'fixture-room', name: '项目讨论', kind: 'group', is_pinned: true, last_message_preview: '测试消息', ...unread(2) })
  await renderWithAppProviders(harness, <LocalizationProvider>
    <ChatListPanel mobile onScan={() => {}} onOpenSessionCreate={() => {}} />
  </LocalizationProvider>, { chat: { chats: [group], activeChatId: null }, contacts: {} })
  const capture = async (flow: string) => {
    expect(innerWidth).toBe(348)
    expect(innerHeight).toBe(694)
    if (import.meta.env.VITE_PHONE_2694_A_CAPTURE) await page.screenshot({
      path: `__screenshots__/phone-2694-a/${flow}-${innerWidth}x${innerHeight}.png`, animations: 'disabled',
    })
  }
  const open = page.getByTestId('chat-list-plus-button')
  await open.click()
  const menu = page.getByTestId('phone-plus-menu')
  await expect.element(menu).toBeVisible()
  await expect.element(menu.getByTestId('plus-menu-add-friend')).toBeVisible()
  await expect.element(menu.getByTestId('plus-menu-scan')).toBeVisible()
  await capture('F04')
  await menu.getByTestId('plus-menu-create-group').click()
  const entry = page.getByTestId('create-group-modal')
  await expect.element(entry).toBeVisible()
  const groupDialog = document.querySelector('[data-testid=create-group-modal]')!
  await waitForEntranceSettled(groupDialog)
  await until('the group-name tray focuses the dialog frame', () => document.activeElement === groupDialog)
  const name = entry.getByTestId('create-group-name')
  const next = entry.getByTestId('create-group-next')
  await expect.element(name).toHaveValue('')
  await expect.element(next).toBeDisabled()
  await expect.element(entry.getByTestId('member-picker')).not.toBeInTheDocument()
  expect(groupDialog.querySelector('[data-group-face]')?.getBoundingClientRect().width).toBe(44)
  await capture('F44-name')
  await name.fill('安卓大字号回归')
  await next.click()
  await expect.element(entry.getByTestId('member-picker')).toBeVisible()
  await capture('F44-members')
  await entry.getByTestId('member-picker-back').click()
  await expect.element(name).toHaveValue('安卓大字号回归')
  await userEvent.keyboard('{Escape}')
  await expect.element(entry).not.toBeInTheDocument()
  const row = document.querySelector<HTMLElement>('[data-chat-row="fixture-room"]')!
  const box = row.getBoundingClientRect()
  const touch = { bubbles: true, pointerType: 'touch', clientX: box.left + 40, clientY: box.top + box.height / 2 }
  row.dispatchEvent(new PointerEvent('pointerdown', touch))
  await until('the conversation row menu opens', () => !!document.querySelector('[data-testid=conversation-row-mark-read]'))
  row.dispatchEvent(new PointerEvent('pointerup', touch))
  await expect.element(page.getByTestId('conversation-row-pin')).toBeVisible()
  await expect.element(page.getByTestId('conversation-row-notifications')).toBeVisible()
  await expect.element(page.getByTestId('conversation-row-hide-chat')).toBeVisible()
  await capture('F05-F07')
})


it('marks the phone notification fixture read once and returns to the same inbox', async () => {
  await page.viewport(348, 694)
  setLocalePreference('zh-CN')
  document.documentElement.dataset.theme = 'light'
  document.documentElement.setAttribute('data-phone-shell', '')
  document.documentElement.setAttribute('data-phone-root', '')
  harness = createReactHarness()
  Object.assign(harness.container.style, { position: 'fixed', inset: '0', display: 'flex', background: 'var(--bg)' })
  await renderWithAppProviders(harness, <LocalizationProvider><ChatListPanel mobile /><NeedsYouHost /></LocalizationProvider>, {
    auth: { id: 'phone-a-notifications' }, chat: { chats: [chat({ id: 'fixture-room', name: '项目讨论', kind: 'group' })] },
  })
  await act(async () => {
    addEntry({ kind: 'event', key: 'fixture-upload', at: Date.now(), title: '文件已上传', detail: '样例文档已准备好。', tone: 'info', read: false })
    addEntry({ kind: 'event', key: 'fixture-sync', at: Date.now(), title: '同步失败', detail: '请检查连接后重试。', tone: 'error', read: false })
  })
  expect(unreadCount(readEntries())).toBe(2)
  await page.getByTestId('notification-toggle').click()
  await expect.element(page.getByTestId('notification-list')).toBeVisible()
  expect(innerWidth).toBe(348)
  expect(innerHeight).toBe(694)
  if (import.meta.env.VITE_PHONE_2694_A_CAPTURE) await page.screenshot({
    path: `__screenshots__/phone-2694-a/F01-${innerWidth}x${innerHeight}.png`, animations: 'disabled',
  })
  await page.getByTestId('notification-mark-all-read').click()
  expect(unreadCount(readEntries())).toBe(0)
  await page.getByTestId('notification-back').click()
  await until('the inbox row is restored', () => !!document.querySelector('[data-chat-row=fixture-room]'))
  await expect.element(page.elementLocator(document.querySelector('[data-chat-row=fixture-room]')!)).toBeVisible()
})


it('offers rename and archive only for an owned agent whose profile was read', async () => {
  await page.viewport(348, 694)
  setLocalePreference('zh-CN')
  document.documentElement.dataset.theme = 'light'
  document.documentElement.setAttribute('data-phone-shell', '')
  document.documentElement.setAttribute('data-phone-root', '')
  harness = createReactHarness()
  Object.assign(harness.container.style, { position: 'fixed', inset: '0', display: 'flex', background: 'var(--bg)' })
  const id = 'owned-a-fixture'
  const owned: ContactWithProfile = { id, type: 'agent', owner_user_id: 'user-1', display_name: '我的助手', avatar: null, agent_public: true, device_id: null, bio: null, desired_status: null }
  const release = installOwnedAgentEntry({ owns: (peer) => peer === id, open: () => true })
  const draw = (peer_user_id: string) => {
    const room = chat({ id: 'agent-chat', kind: 'dm', peer_user_id })
    return renderWithAppProviders(harness, <LocalizationProvider>
      <ChatRowContextMenu mobile x={24} y={110} chat={room} onClose={() => {}} onPin={() => {}} onHide={() => {}} onSetNotificationLevel={() => {}} />
    </LocalizationProvider>, { chat: { chats: [room] }, contacts: { contacts: [
      owned,
      { id: 'other-a-fixture', type: 'agent', owner_user_id: 'other-user', display_name: '外部助手', avatar: null },
    ] } })
  }
  try {
    await draw(id)
    await expect.element(page.getByTestId('conversation-row-rename-agent')).toBeVisible()
    await expect.element(page.getByTestId('conversation-row-archive')).toBeVisible()
    expect(innerWidth).toBe(348)
    expect(innerHeight).toBe(694)
    if (import.meta.env.VITE_PHONE_2694_A_CAPTURE) await page.screenshot({
      path: `__screenshots__/phone-2694-a/F06-menu-${innerWidth}x${innerHeight}.png`, animations: 'disabled',
    })
    await draw('other-a-fixture')
    await expect.element(page.getByTestId('conversation-row-rename-agent')).not.toBeInTheDocument()
    await expect.element(page.getByTestId('conversation-row-archive')).not.toBeInTheDocument()
  } finally {
    release()
  }
})
