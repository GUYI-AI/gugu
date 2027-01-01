import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { ChatAreaPanel } from '@/components/ChatAreaPanel'
import { PhoneViewportShell } from '@/mobile/PhoneViewportShell'
import { LocalizationProvider, setLocalePreference } from '@/i18n'
import { chat, createReactHarness, displayIdentity, message, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@gugu/session-ui/styles/global'
import '@gugu/session-shared/running-glyph.css'
import '@gugu/session-ui/theme/theme.css'
import '@gugu/session-ui/theme/semantic.css'
import '@gugu/session-ui/styles/base.css'
import '@renderer/index.css'
import '@/styles/tokens.css'
import '@/mobile/phone-shell.css'
import '@/mobile/phone-look.css'
import '@/i18n/registerMessagingCatalog'

// Only the remote roster/activity are fixtures. ChatAreaPanel owns the actual
// dock, header roster, group menu, editor and their production spacing.
const activity = vi.hoisted(() => ({ count: 12, namePrefix: '检查图片的智能体' }))
vi.mock('@/platform', () => import('../../../../../../../tests/support/capacitorPlatformTestDouble'))
vi.mock('@/lib/chat', async original => ({ ...await original<object>(), ...await import('../../../../../../../tests/support/contactsChatServiceTestDouble') }))
vi.mock('@/lib/topics', async original => ({ ...await original<object>(), topicService: { listTopicsOfChat: vi.fn(async () => []) } }))
const agents = Array.from({ length: 12 }, (_, i) => ({ id: 'gap-agent-' + i, role: 'member', type: 'agent', account_status: null, listen_mode: 'passive' }))
const snapshot = { humans: [], agents }
vi.mock('@/hooks/useRoomCollab', async original => ({ ...await original<object>(), useRoomCollab: () => ({ snapshot, error: null, reload: vi.fn(), authorityRevision: 0 }) }))
vi.mock('@/hooks/useAgentDisplayStatus', async original => ({ ...await original<object>(),
  useAgentDisplayStatuses: (ids: string[]) => Object.fromEntries(ids.map((id, i) => [id, i < activity.count ? 'working' : 'idle'])),
}))

function roster() {
  return Object.fromEntries(agents.map(({ id }, i) => [id, displayIdentity(id, {
    type: 'agent', display_name: activity.namePrefix + i, owner_user_id: 'user-1',
  })]))
}

const initialTextScale = document.documentElement.style.getPropertyValue('--text-scale')
let harness: ReturnType<typeof createReactHarness> | undefined
afterEach(() => { activity.namePrefix = '检查图片的智能体'; harness?.cleanup(); document.documentElement.style.setProperty('--text-scale', initialTextScale); document.documentElement.removeAttribute('data-phone-shell'); delete document.documentElement.dataset.theme })

const agentsKey = '[data-testid="phone-room-agents"]'
const rows = '[data-testid="phone-room-agent"]'
function expectReachable(key: Element) {
  const box = key.getBoundingClientRect()
  expect(box.width).toBeGreaterThan(0)
  expect(key.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2))).toBe(true)
}

function expectSolidDock(dock: HTMLElement, theme: string) {
  const cover = getComputedStyle(dock, '::before')
  const bar = dock.querySelector('[data-slot="composer-bar"]')!.getBoundingClientRect()
  const bounds = dock.getBoundingClientRect()
  expect(dock.hasAttribute('data-running-status')).toBe(false)
  expect(dock.querySelector('[data-running-bar-slot], .rtb-bar, [data-phone-composer-controls]')).toBeNull()
  expect(cover.backgroundImage).toBe('none')
  expect(cover.backgroundColor).toBe(theme === 'dark' ? 'rgb(15, 15, 15)' : 'rgb(255, 255, 255)')
  expect([cover.left, cover.right, cover.bottom]).toEqual(['0px', '0px', '0px'])
  expect(bounds.width).toBe(window.innerWidth)
  expect(bounds.top + parseFloat(cover.top)).toBeCloseTo(bar.top, 0)
  expect(bar.top - bounds.top).toBe(8)
  expect(bounds.bottom - bar.bottom).toBe(8)
  expect(dock.contains(document.elementFromPoint(1, bar.top + 1))).toBe(true)
}

for (const width of [360, 390]) for (const theme of ['dark', 'light']) for (const count of [12, 0]) for (const keyboard of [false, true]) {
  it(`${width} ${theme} running=${count} keyboard=${keyboard}: measures the production group footer`, async () => {
    await page.viewport(width, 844)
    setLocalePreference('zh-CN')
    document.documentElement.dataset.theme = theme
    document.documentElement.setAttribute('data-phone-shell', '')
    activity.count = count
    harness = createReactHarness()
    Object.assign(harness.container.style, { position: 'fixed', inset: '0', display: 'flex', flexDirection: 'column', background: 'var(--bg)' })
    const group = chat({ id: 'gap-group', kind: 'group', name: '真实群聊组件' })
    await renderWithAppProviders(harness, <LocalizationProvider><PhoneViewportShell mobile style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
      <ChatAreaPanel mobile imPage />
    </PhoneViewportShell></LocalizationProvider>, { chat: {
      identitiesById: roster(), activeChat: group, activeChatId: group.id,
      messages: [message({ id: 'gap-last-message', chat_id: group.id, content: '同一条群聊消息，用于量运行状态、菜单和输入框的真实边界。' })],
    } })
    const root = harness.container
    await until('group editor and header roster', () => !!root.querySelector('[contenteditable]') && !!root.querySelector(agentsKey))
    const editor = root.querySelector<HTMLElement>('[contenteditable]')!
    await act(async () => {
      if (keyboard) editor.focus(); else editor.blur()
      window.dispatchEvent(Object.assign(new Event('gugu:phone-keyboard'), { visible: keyboard }))
    })
    const dock = root.querySelector<HTMLElement>('[data-chat-bottom-dock]')!
    expectSolidDock(dock, theme)
    const key = root.querySelector(agentsKey)!
    expect(key.getBoundingClientRect().bottom).toBeLessThan(100)
    expectReachable(key)
    for (const selector of ['[data-phone-attachment]', '[data-phone-expressions]']) expectReachable(dock.querySelector(selector)!)
    await page.elementLocator(key).click()
    await until('room roster', () => document.querySelectorAll(rows).length === agents.length)
    expect(document.querySelectorAll(rows + ' .gg-phone-menu-status')).toHaveLength(count)
  })
}

it('updates running entries without moving the draft across activity and room changes', async () => {
  await page.viewport(390, 844)
  document.documentElement.setAttribute('data-phone-shell', '')
  harness = createReactHarness()
  Object.assign(harness.container.style, { position: 'fixed', inset: '0', display: 'flex', flexDirection: 'column' })
  const draw = async (id: string, count: number) => {
    activity.count = count
    const group = chat({ id, kind: 'group', name: id })
    await renderWithAppProviders(harness!, <LocalizationProvider><PhoneViewportShell mobile style={{ height: '100%', display: 'flex', flexDirection: 'column' }}><ChatAreaPanel mobile imPage /></PhoneViewportShell></LocalizationProvider>, {
      chat: { identitiesById: roster(), activeChat: group, activeChatId: id, messages: [message({ id: `${id}-${count}`, chat_id: id, content: 'Activity changes without a reserved blank strip.' })] },
    })
    await until('room roster and draft mounted', () => !!harness!.container.querySelector(agentsKey) && !!harness!.container.querySelector('[contenteditable]'))
    const position = harness!.container.querySelector('[data-slot="composer-bar"]')!.getBoundingClientRect().top
    await page.getByTestId('phone-room-agents').click()
    await until('all agents in this room', () => document.querySelectorAll(rows).length === agents.length)
    expect(document.querySelectorAll(rows + ' .gg-phone-menu-status')).toHaveLength(count)
    await userEvent.keyboard('{Escape}')
    await until('room menu dismissed', () => !document.querySelector(rows))
    return position
  }
  const first = await draw('room-a', 12)
  expect(await draw('room-a', 0)).toBe(first)
  expect(await draw('room-a', 12)).toBe(first)
  expect(await draw('room-b', 0)).toBe(first)
})

it.each(['light', 'dark'])('keeps running labels legible beside long names in the %s roster at 375px and 125% text', async theme => {
  await page.viewport(375, 812)
  document.documentElement.dataset.theme = theme
  document.documentElement.style.setProperty('--text-scale', '1.25')
  document.documentElement.setAttribute('data-phone-shell', '')
  harness = createReactHarness()
  Object.assign(harness.container.style, { position: 'fixed', inset: '0', display: 'flex', flexDirection: 'column' })
  const group = chat({ id: 'running-count-room', kind: 'group', name: 'Running count' })
  activity.count = 6
  activity.namePrefix = '检查图片检查图片检查图片检查图片的智能体'
  await renderWithAppProviders(harness, <LocalizationProvider><PhoneViewportShell mobile style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
    <ChatAreaPanel mobile imPage />
  </PhoneViewportShell></LocalizationProvider>, { chat: {
    identitiesById: roster(), activeChat: group, activeChatId: group.id, messages: [message({ id: 'running-count-message', chat_id: group.id, content: 'Running agents' })],
  } })
  const root = harness.container
  await page.elementLocator(root.querySelector<HTMLElement>(agentsKey)!).click()
  await until('the roster with long names', () => document.querySelectorAll(rows).length === agents.length)
  const entries = [...document.querySelectorAll<HTMLElement>(rows)]
  expect(entries.map(row => !!row.querySelector('.gg-phone-menu-status'))).toEqual(agents.map((_, i) => i < activity.count))
  for (const entry of entries.slice(0, activity.count)) {
    const label = entry.querySelector<HTMLElement>('.gg-phone-menu-status')!
    expect(label.textContent).toBe('运行中')
    expect(label.scrollWidth).toBeLessThanOrEqual(label.clientWidth)
    expect(label.getBoundingClientRect().right).toBeLessThanOrEqual(entry.getBoundingClientRect().right)
    expect(entry.scrollWidth).toBeLessThanOrEqual(entry.clientWidth)
  }
})

const surfaces = [
  { name: 'topic', kind: 'topic' },
  { name: 'group', kind: 'group' },
  { name: 'dm', kind: 'dm' },
] as const
for (const surface of surfaces) for (const theme of ['light', 'dark']) {
  it(`${surface.name} ${theme}: the transcript does not show through the solid dock while it scrolls behind it`, async () => {
    await page.viewport(390, 844)
    setLocalePreference('en-US')
    document.documentElement.dataset.theme = theme
    document.documentElement.setAttribute('data-phone-shell', '')
    harness = createReactHarness()
    Object.assign(harness.container.style, { position: 'fixed', inset: '0', display: 'flex', flexDirection: 'column', background: 'var(--bg)' })
    const room = chat({ id: `strip-${surface.name}`, kind: surface.kind, name: 'Lane reports' })
    activity.count = 7
    const line = 'PR head 4d869159 is one commit ahead of the merge base; current dev 87d6584c has more on top. '
    await renderWithAppProviders(harness, <LocalizationProvider><PhoneViewportShell mobile style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
      <ChatAreaPanel mobile imPage />
    </PhoneViewportShell></LocalizationProvider>, { chat: {
      identitiesById: roster(), activeChat: room, activeChatId: room.id,
      messages: Array.from({ length: 6 }, (_, i) => message({ id: `strip-${i}`, seq: i + 1, chat_id: room.id, content: line.repeat(3) })),
    } })
    const root = harness.container
    await until('the editor', () => !!root.querySelector('[contenteditable]'))
    await until('the newest message row', () => !!root.querySelector('[data-msg-id="strip-5"]'))
    const dock = root.querySelector<HTMLElement>('[data-chat-bottom-dock]')!
    const bubble = root.querySelector<HTMLElement>('[data-msg-id="strip-5"]')!
    let scroller: HTMLElement | null = bubble.parentElement
    while (scroller && !(scroller.scrollHeight > scroller.clientHeight && /auto|scroll/.test(getComputedStyle(scroller).overflowY))) scroller = scroller.parentElement
    // Leave the newest message half under the dock, as when reading back from the end.
    await act(async () => { scroller!.scrollTop = scroller!.scrollHeight - scroller!.clientHeight - 80 })
    await until('the last message reaches under the dock', () => bubble.getBoundingClientRect().bottom > dock.getBoundingClientRect().top + 40)
    await page.screenshot({ element: harness.container, path: `__screenshots__/strip-overlap-${surface.name}-${theme}.png` })
    expectSolidDock(dock, theme)
  })
}
