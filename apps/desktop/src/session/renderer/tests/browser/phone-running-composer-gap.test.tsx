import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { ChatAreaPanel } from '@/components/ChatAreaPanel'
import { PhoneViewportShell } from '@/mobile/PhoneViewportShell'
import { LocalizationProvider, setLocalePreference } from '@/i18n'
import { chat, createReactHarness, message, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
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
// dock, running slot, group menu, editor and their production spacing.
const activity = vi.hoisted(() => ({ count: 12, namePrefix: '检查图片的智能体' }))
vi.mock('@/platform', () => import('../../../../../../../tests/support/capacitorPlatformTestDouble'))
vi.mock('@/lib/chat', async original => ({ ...await original<object>(), ...await import('../../../../../../../tests/support/contactsChatServiceTestDouble') }))
vi.mock('@/lib/topics', async original => ({ ...await original<object>(), topicService: { listTopicsOfChat: vi.fn(async () => []) } }))
vi.mock('@/hooks/useRoomCollab', async original => ({ ...await original<object>(), useRoomCollab: () => ({ snapshot: null, error: null, reload: vi.fn(), authorityRevision: 0 }) }))
vi.mock('@/lib/groupRunningTokenModels', async original => ({ ...await original<object>(), groupRunningTokens: () => Array.from({ length: activity.count }, (_, i) => ({ id: `gap-agent-${i}`, name: `${activity.namePrefix} ${i}`, avatarUrl: null, avatarSeed: String(i), stateKey: 'running', toolCount: 0, lastActiveAt: null })) }))

const initialTextScale = document.documentElement.style.getPropertyValue('--text-scale')
let harness: ReturnType<typeof createReactHarness> | undefined
afterEach(() => { activity.namePrefix = '检查图片的智能体'; harness?.cleanup(); document.documentElement.style.setProperty('--text-scale', initialTextScale); document.documentElement.removeAttribute('data-phone-shell'); delete document.documentElement.dataset.theme })

const phase = 'after'
const rect = (element: Element) => {
  const { top, bottom, left, right, width, height } = element.getBoundingClientRect()
  return { top, bottom, left, right, width, height }
}
const spacing = (element: Element) => {
  const css = getComputedStyle(element)
  return { paddingTop: css.paddingTop, paddingBottom: css.paddingBottom, marginTop: css.marginTop, marginBottom: css.marginBottom, gap: css.gap, height: css.height }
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
      activeChat: group, activeChatId: group.id,
      messages: [message({ id: 'gap-last-message', chat_id: group.id, content: '同一条群聊消息，用于量运行状态、菜单和输入框的真实边界。' })],
    } })
    await until('production group editor and running row', () => {
      const root = harness!.container
      return !!root.querySelector('[contenteditable]') && !!root.querySelector('[data-phone-composer-controls]')
        && (count === 0 || !!root.querySelector('.rtb-bar > .rtb-more'))
    })
    const root = harness.container
    const editor = root.querySelector<HTMLElement>('[contenteditable]')!
    const row = root.querySelector<HTMLElement>('[data-phone-composer-controls]')!
    await act(async () => {
      if (keyboard) editor.focus(); else editor.blur()
      window.dispatchEvent(Object.assign(new Event('gugu:phone-keyboard'), { visible: keyboard }))
    })
    // The group's room row steps aside while the keyboard is up for the draft, and is back at 32px without it.
    await until('session row settled for the keyboard state', () => keyboard ? row.hidden === true : row.getBoundingClientRect().height === 32)
    const dock = root.querySelector<HTMLElement>('[data-chat-bottom-dock]')!
    const slot = dock.querySelector<HTMLElement>('[data-running-bar-slot]')!
    const composer = dock.querySelector<HTMLElement>('[data-chat-composer]')!
    const input = composer.querySelector<HTMLElement>('[data-slot="composer-input"]')!
    const token = root.querySelector<HTMLElement>('.rtb-bar > .rtb-tok .rtb-pill')
    const button = row.querySelector<HTMLElement>('button')!
    const data = { phase, width, theme, count, keyboard,
      dock: rect(dock), slot: rect(slot), slotSpacing: spacing(slot),
      bar: token ? rect(token.closest('.rtb-bar')!) : null, barSpacing: token ? spacing(token.closest('.rtb-bar')!) : null,
      pill: token ? rect(token) : null, row: rect(row), rowSpacing: spacing(row),
      button: rect(button), composer: rect(composer), composerSpacing: spacing(composer), input: rect(input),
      wrappers: Array.from(dock.children).map(child => ({ box: rect(child), spacing: spacing(child) })),
      pillToInput: token && !keyboard ? rect(input).top - rect(token).bottom : null,
      inputToRow: rect(row).top - rect(input).bottom,
    }
    expect(dock.hasAttribute('data-running-status')).toBe(count > 0)
    // Solid page color from 8px below the dock's top while agents run (the running row stands on that edge), else from 16.
    expect(getComputedStyle(dock, '::before').backgroundImage).toBe(`linear-gradient(rgba(0, 0, 0, 0), ${theme === 'dark' ? 'rgb(15, 15, 15)' : 'rgb(255, 255, 255)'} ${count > 0 ? 8 : 16}px)`)
    if (!keyboard) expect(rect(button).height).toBe(32)
    expect(rect(dock).bottom - rect(keyboard ? composer : row).bottom).toBe(8)
    if (token) {
      expect(rect(token).height).toBe(20)
      expect(getComputedStyle(token).borderTopWidth).toBe('1px')
      expect(getComputedStyle(token).paddingLeft).toBe('0px')
      expect(getComputedStyle(token).paddingRight).toBe('12px')
      expect(getComputedStyle(token).backgroundColor).toBe(theme === 'dark' ? 'rgb(25, 25, 25)' : 'rgb(255, 255, 255)')
      // The shared braille mark has an intrinsic width that varies by font.
      const glyph = token.querySelector<HTMLElement>('.gg-running-glyph')!
      const strip = glyph.querySelector<HTMLElement>('.gg-running-glyph__strip')!
      const mark = rect(glyph), pill = rect(token)
      expect(getComputedStyle(glyph).visibility).toBe('visible')
      expect(mark.width).toBeGreaterThan(0)
      expect(mark.height).toBeGreaterThan(0)
      expect(mark.left).toBeGreaterThanOrEqual(pill.left)
      expect(mark.right).toBeLessThanOrEqual(pill.right)
      expect(strip.scrollWidth).toBeLessThanOrEqual(glyph.clientWidth)
      expect(rect(slot).height).toBe(rect(token.closest('.rtb-bar')!).height + parseFloat(getComputedStyle(token.closest('[data-running-bar-content]')!).marginTop))
      if (!keyboard) {
        const gap = parseFloat(getComputedStyle(dock).getPropertyValue('--spacing-sm'))
        expect(data.pillToInput).toBe(gap)
        // A native button's inline line box can exceed the fixed pill height in
        // fallback fonts. The visible pill-to-draft gap must stay the same.
        const bar = token.closest<HTMLElement>('.rtb-bar')!
        bar.style.fontFamily = 'Arial'
        await document.fonts.ready
        expect(rect(input).top - rect(token).bottom).toBe(gap)
        expect(rect(bar.querySelector('.rtb-more')!).height).toBe(rect(token).height)
        bar.style.removeProperty('font-family')
      }
    }
    if (keyboard) expect(row.hidden).toBe(true)
    if (count === 0) expect(rect(slot).height).toBe(0)
    if (!keyboard) {
      expect(data.inputToRow).toBe(0)
      expect(rect(button).top).toBe(rect(row).top)
      expect(rect(button.querySelector('svg')!).top - rect(input).bottom).toBe(4)
    }
    await page.screenshot({ element: harness.container, path: `__screenshots__/2904-${phase}-${width}-${theme}-${count}-${keyboard}.png` })
  })
}

it('updates the running marker while the signed room menu steps aside for typing and comes back across room changes', async () => {
  await page.viewport(390, 844)
  document.documentElement.setAttribute('data-phone-shell', '')
  harness = createReactHarness()
  Object.assign(harness.container.style, { position: 'fixed', inset: '0', display: 'flex', flexDirection: 'column' })
  const draw = async (id: string, count: number) => {
    activity.count = count
    const group = chat({ id, kind: 'group', name: id })
    await renderWithAppProviders(harness!, <LocalizationProvider><PhoneViewportShell mobile style={{ height: '100%', display: 'flex', flexDirection: 'column' }}><ChatAreaPanel mobile imPage /></PhoneViewportShell></LocalizationProvider>, {
      chat: { activeChat: group, activeChatId: id, messages: [message({ id: `${id}-${count}`, chat_id: id, content: 'Activity changes without a reserved blank strip.' })] },
    })
    await until('the current room publishes its own running marker', () => {
      const dock = harness!.container.querySelector('[data-chat-bottom-dock]')
      return !!dock && dock.hasAttribute('data-running-status') === (count > 0)
    })
  }
  await draw('room-a', 12)
  await draw('room-a', 0)
  expect(harness.container.querySelector('[data-running-bar-slot]')!.getBoundingClientRect().height).toBe(0)
  await draw('room-a', 12)
  const editor = harness.container.querySelector<HTMLElement>('[contenteditable]')!
  await act(async () => { editor.focus(); window.dispatchEvent(Object.assign(new Event('gugu:phone-keyboard'), { visible: true })) })
  await until('typing puts the room menu away and keeps the actual running status', () => harness!.container.querySelector<HTMLElement>('[data-phone-composer-controls]')!.hidden === true)
  expect(harness.container.querySelector('[data-chat-bottom-dock]')!.hasAttribute('data-running-status')).toBe(true)
  await act(async () => { window.dispatchEvent(Object.assign(new Event('gugu:phone-keyboard'), { visible: false })); editor.blur() })
  await until('the room menu is back once the keyboard goes', () => harness!.container.querySelector('[data-phone-composer-controls]')!.getBoundingClientRect().height === 32)
  await draw('room-b', 0)
  await until('the new empty room restores its menu without an old running slot', () => harness!.container.querySelector('[data-phone-composer-controls]')!.getBoundingClientRect().height === 32)
  expect(harness.container.querySelector('[data-running-bar-slot]')!.getBoundingClientRect().height).toBe(0)
})

it.each(['light', 'dark'])('centers +5 in the %s group running pill at 375px and 125% text', async theme => {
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
    activeChat: group, activeChatId: group.id, messages: [message({ id: 'running-count-message', chat_id: group.id, content: 'Running agents' })],
  } })
  const root = harness.container
  const surface = root.querySelector<HTMLElement>('[data-phone-chat-surface]')!
  const more = () => surface.querySelector<HTMLElement>('.rtb-more .rtb-pill')
  await until('exactly five tokens overflow', () => more()?.textContent === '+5')
  const capsule = more()!
  expect(getComputedStyle(capsule).fontSize).toBe('15px')
  const token = surface.querySelector<HTMLElement>('.rtb-tok:not([data-folded]) .rtb-pill')!
  const range = document.createRange()
  range.selectNodeContents(capsule)
  const text = range.getBoundingClientRect()
  expect(text.left - rect(capsule).left).toBeCloseTo(rect(capsule).right - text.right, 1)
  expect(rect(capsule).top).toBe(rect(token).top)
  expect(rect(capsule).height).toBe(rect(token).height)
  expect(getComputedStyle(capsule).borderRadius).toBe(getComputedStyle(token).borderRadius)
})

const surfaces = [
  { name: 'topic', kind: 'topic' },
  { name: 'group', kind: 'group' },
  { name: 'dm', kind: 'dm' },
] as const
for (const surface of surfaces) for (const theme of ['light', 'dark']) {
  it(`${surface.name} ${theme}: the transcript does not show through the running pills while it scrolls behind them`, async () => {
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
      activeChat: room, activeChatId: room.id,
      messages: Array.from({ length: 6 }, (_, i) => message({ id: `strip-${i}`, seq: i + 1, chat_id: room.id, content: line.repeat(3) })),
    } })
    const root = harness.container
    const room_ = surface.kind !== 'dm'
    await until('the composer and, in a room, its running row', () => !!root.querySelector('[contenteditable]') && (!room_ || !!root.querySelector('.rtb-bar > .rtb-more')))
    await until('the newest message row', () => !!root.querySelector('[data-msg-id="strip-5"]'))
    const dock = root.querySelector<HTMLElement>('[data-chat-bottom-dock]')!
    const bubble = root.querySelector<HTMLElement>('[data-msg-id="strip-5"]')!
    let scroller: HTMLElement | null = bubble.parentElement
    while (scroller && !(scroller.scrollHeight > scroller.clientHeight && /auto|scroll/.test(getComputedStyle(scroller).overflowY))) scroller = scroller.parentElement
    // Leave the newest message half under the dock, as when reading back from the end.
    await act(async () => { scroller!.scrollTop = scroller!.scrollHeight - scroller!.clientHeight - 80 })
    await until('the last message reaches under the dock', () => bubble.getBoundingClientRect().bottom > dock.getBoundingClientRect().top + 40)
    await page.screenshot({ element: harness.container, path: `__screenshots__/strip-overlap-${surface.name}-${theme}.png` })
    const card = theme === 'dark' ? 'rgb(25, 25, 25)' : 'rgb(255, 255, 255)'
    for (const pill of root.querySelectorAll<HTMLElement>('.rtb-bar .rtb-pill')) expect(getComputedStyle(pill).backgroundColor).toBe(card)
  })
}
