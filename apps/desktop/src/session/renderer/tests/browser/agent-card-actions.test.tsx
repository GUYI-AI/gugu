import { afterEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { act } from 'react'
import type { GroupAgentItem } from '@gugu/core/shared/types/chat'
import { ChatAreaPanel } from '@/components/ChatAreaPanel'
import { PhoneViewportShell } from '@/mobile/PhoneViewportShell'
import { LocalizationProvider, setLocalePreference } from '@/i18n'
import { UI_EVENTS } from '@/lib/uiEvents'
import { chat, createReactHarness, displayIdentity, message, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@gugu/session-ui/styles/global'
import '@gugu/session-ui/theme/theme.css'
import '@gugu/session-ui/theme/semantic.css'
import '@gugu/session-ui/styles/base.css'
import '@renderer/index.css'
import '@/i18n/registerContactsCatalog'
import '@/i18n/registerMessagingCatalog'
import '@/styles/tokens.css'
import '@/mobile/phone-shell.css'
import '@/mobile/phone-look.css'

vi.mock('@/platform', async () => ({ ...(await import('../../../../../../../tests/support/capacitorPlatformTestDouble')), platform: { ...(await import('../../../../../../../tests/support/capacitorPlatformTestDouble')).platform, kind: 'web' } }))
vi.mock('@/lib/chat', async original => ({ ...await original<object>(), ...await import('../../../../../../../tests/support/contactsChatServiceTestDouble') }))
vi.mock('@/lib/topics', async original => ({ ...await original<object>(), topicService: { listTopicsOfChat: vi.fn(async () => []) } }))
vi.mock('@/hooks/useRoomCollab', async original => ({ ...await original<object>(), useRoomCollab: () => ({ snapshot, error: null, reload: vi.fn(), authorityRevision: 0 }) }))
vi.mock('@/lib/groupRunningTokenModels', async original => ({ ...await original<object>(), groupRunningTokens: () => [running('swift', true), running('tern', false)] }))
vi.mock('@/components/session-watch/useAgentSessionRow', () => ({ useAgentSessionEntry: (id: string) => id === 'swift' || id === 'tern' ? { projectId: 'p1', sessionId: 'session-' + id } : undefined, useAgentSessionRow: () => null }))
vi.mock('@/hooks/useAgentMessagePreview', () => ({ useAgentMessagePreview: () => ({ status: 'unavailable', error: 'record_not_found' }) }))

const group = chat({ id: 'design-room', kind: 'group', name: 'Design studio' })
const agent = (id: string): GroupAgentItem => ({ id, role: 'member', type: 'agent', account_status: null, listen_mode: 'passive' })
const snapshot = { humans: [{ id: 'user-1', role: 'owner', type: 'human', account_status: null }], agents: [agent('swift'), agent('tern')] }
function running(id: string, mine: boolean) {
  return { id, name: id === 'swift' ? 'Swift' : 'Tern', avatarUrl: null, avatarSeed: id, stateKey: 'running', toolCount: 2, lastActiveAt: null, mine }
}
const identitiesById = {
  swift: displayIdentity('swift', { type: 'agent', display_name: 'Swift', owner_user_id: 'user-1', bio: 'Summarizes mobile design feedback.' }),
  tern: displayIdentity('tern', { type: 'agent', display_name: 'Tern', owner_user_id: 'another-owner' }),
}
const preview = () => document.querySelector<HTMLElement>('[data-slot="message-preview"]')
const avatar = (id: string) => document.querySelector<HTMLElement>(`[data-message-sender-id="${id}"]`)!
const actions = () => document.querySelector<HTMLElement>('[data-agent-card-actions]')
const pill = (id: string) => document.querySelector<HTMLElement>(`.rtb-bar > [data-message-preview-trigger="${id}"]`)!
const draft = () => page.getByTestId('chat-composer')
const send = vi.fn(async () => undefined)
const open = vi.fn()
let harness: ReturnType<typeof createReactHarness> | undefined

afterEach(async () => {
  vi.useRealTimers()
  harness?.cleanup()
  harness = undefined
  send.mockClear()
  open.mockClear()
  document.documentElement.removeAttribute('data-phone-shell')
  delete document.documentElement.dataset.theme
})

async function mount(mobile: boolean, kind: 'group' | 'dm' = 'group', canOpen = true, appearance: { locale: 'en-US' | 'zh-CN'; theme: 'light' | 'dark' } = { locale: 'en-US', theme: 'light' }) {
  await page.viewport(mobile ? 390 : 1200, mobile ? 844 : 790)
  setLocalePreference(appearance.locale)
  document.documentElement.dataset.theme = appearance.theme
  if (mobile) document.documentElement.setAttribute('data-phone-shell', '')
  harness = createReactHarness()
  Object.assign(harness.container.style, { position: 'fixed', inset: '0', display: 'flex', flexDirection: 'column', background: 'var(--bg)' })
  const current = kind === 'group' ? group : chat({ kind: 'dm', name: 'Swift', peer_user_id: 'swift', id: 'private-chat' })
  const surface = <ChatAreaPanel mobile={mobile} onOpenUserChat={canOpen ? open : undefined} />
  await renderWithAppProviders(harness, <LocalizationProvider>{mobile ? <PhoneViewportShell mobile style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>{surface}</PhoneViewportShell> : surface}</LocalizationProvider>, {
    chat: { activeChat: current, activeChatId: current.id, identitiesById, sendMessage: send,
      messages: [message({ id: 'm1', chat_id: current.id, sender_user_id: 'swift', content: 'I have reviewed the three entry points.' }),
        ...(kind === 'group' ? [message({ id: 'm2', seq: 2, chat_id: current.id, sender_user_id: 'tern', content: 'I will check the narrow-screen layouts.' })] : [])],
    },
  })
  await until('the real Swift message avatar and composer are shown', () => !!avatar('swift') && draft().elements().length === 1)
}

async function showProfile(id: string) {
  await userEvent.click(avatar(id))
  await until('the real profile opens', () => !!document.querySelector('.gg-pop'))
}

// On the phone a running pill takes the message-list avatar gestures (#2715): a tap opens its preview, a long press is the @.
async function showPreview(mobile: boolean, id: string) {
  await until('the running pill is shown', () => Boolean(pill(id)?.getBoundingClientRect().width))
  if (mobile) await userEvent.click(pill(id))
  else await userEvent.hover(pill(id))
  await until('the real running preview opens', () => preview() !== null)
}

async function mentionFromPill(mobile: boolean, id: string) {
  if (!mobile) return userEvent.click(pill(id))
  await act(async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    pill(id).dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' }))
    vi.advanceTimersByTime(1000)
    vi.useRealTimers()
    pill(id).dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'touch' }))
  })
}

for (const mobile of [false, true]) {
  const form = mobile ? 'phone' : 'desktop'
  it(`${form} profile has both permitted actions and @ keeps the same unsent draft and attachment`, async () => {
    await mount(mobile)
    await draft().fill('Keep these words')
    await userEvent.keyboard('{ControlOrMeta>}a{/ControlOrMeta}')
    expect(window.getSelection()?.toString()).toBe('Keep these words')
    await act(async () => { window.dispatchEvent(new CustomEvent(UI_EVENTS.composerAttachFiles, { detail: { files: [new File(['notes'], 'notes.txt', { type: 'text/plain' })] } })) })
    await until('the draft attachment is staged', () => harness!.container.textContent!.includes('notes.txt'))
    await showProfile('swift')
    await page.screenshot({ animations: 'disabled', path: `__screenshots__/agent-card/${form}-profile.png` })
    const [mention, session] = [...actions()?.querySelectorAll('button') ?? []]
    expect(mention?.textContent).toBe('@ Mention')
    expect(session?.textContent).toBe('Open session')
    await userEvent.click(mention!)
    await until('the scoped draft contains the mention node', () => !!draft().element().querySelector('[data-mention-id="swift"]'))
    expect(draft().element().textContent).toContain('Keep these words')
    expect(harness!.container.textContent).toContain('notes.txt')
    expect(send).not.toHaveBeenCalled()
    expect(open).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(draft().element())
  })
  it(`${form} running preview has no action row: its top line opens the session, and the pill itself is the @`, async () => {
    await mount(mobile)
    await showPreview(mobile, 'swift')
    await page.screenshot({ animations: 'disabled', path: `__screenshots__/agent-card/${form}-preview.png` })
    expect(actions()).toBeNull()
    await userEvent.click(preview()!.querySelector('[data-preview-open]')!)
    expect(open).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'swift', session: { projectId: 'p1', sessionId: 'session-swift' } }))
    await showPreview(mobile, 'tern')
    expect(actions()).toBeNull()
    expect(preview()!.querySelector('[data-preview-open]')).toBeNull()
    await userEvent.keyboard('{Escape}')
    await mentionFromPill(mobile, 'tern')
    await until('the pill put the mention in the draft', () => !!draft().element().querySelector('[data-mention-id="tern"]'))
    expect(open).toHaveBeenCalledTimes(1)
    expect(send).not.toHaveBeenCalled()
  })
}

it('an owned agent in a private chat offers only its existing session', async () => {
  await mount(false, 'dm')
  await showProfile('swift')
  expect(actions()?.textContent).toBe('Open session')
  await userEvent.click(actions()!.querySelector('button')!)
  expect(open).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'swift', session: { projectId: 'p1', sessionId: 'session-swift' } }))
})

it('when no draft or session navigation is offered there is no action row', async () => {
  await mount(true, 'dm', false)
  await showProfile('swift')
  expect(actions()).toBeNull()
})

it('a phone room roster profile mentions in the room draft and dismisses both sheets', async () => {
  await mount(true)
  await page.getByTestId('phone-room-agents').click()
  await userEvent.click(page.getByTestId('phone-room-agent').elements().find(row => row.getAttribute('data-agent-id') === 'tern')!)
  await until('the roster opens Tern’s profile', () => !!document.querySelector('.gg-pop'))
  await page.getByRole('button', { name: '@ Mention' }).click()
  await until('both sheets are closed and the same draft has the mention', () => !document.querySelector('.gg-pop')
    && page.getByTestId('phone-room-controls-sheet').elements().length === 0
    && draft().element().querySelector('[data-mention-id="tern"]') !== null)
  expect(document.activeElement).toBe(draft().element())
  expect(send).not.toHaveBeenCalled()
})

const desktopAppearances = [
  { locale: 'en-US', theme: 'light' },
  { locale: 'en-US', theme: 'dark' },
  { locale: 'zh-CN', theme: 'light' },
  { locale: 'zh-CN', theme: 'dark' },
] as const

it.each(desktopAppearances)('keeps equal, unclipped desktop profile actions ($locale / $theme)', async appearance => {
  await mount(false, 'group', true, appearance)
  await draft().fill('Keep these words')
  await act(async () => {
    window.dispatchEvent(new CustomEvent(UI_EVENTS.composerAttachFiles, { detail: { files: [new File(['notes'], 'notes.txt', { type: 'text/plain' })] } }))
  })
  await until('the draft attachment is staged', () => harness!.container.textContent!.includes('notes.txt'))
  await showProfile('swift')
  const row = actions()!
  const [mention, session] = [...row.querySelectorAll('button')]
  expect([mention.textContent, session.textContent]).toEqual(appearance.locale === 'zh-CN' ? ['@ TA', '打开会话'] : ['@ Mention', 'Open session'])
  await page.screenshot({ animations: 'disabled', path: `__screenshots__/agent-card-insets/${appearance.locale}-${appearance.theme}.png` })
  expect(getComputedStyle(mention).backgroundColor, 'two equal choices look equal').toBe(getComputedStyle(session).backgroundColor)
  expect(getComputedStyle(mention).color).toBe(getComputedStyle(session).color)
  const card = row.closest<HTMLElement>('.gg-pop')!
  const edges = card.getBoundingClientRect()
  const first = mention.getBoundingClientRect()
  const second = session.getBoundingClientRect()
  const insets = [first.left - edges.left, edges.right - second.right]
  const padding = getComputedStyle(row.parentElement!)
  const overflow = [mention, session].map(button => button.scrollWidth - button.clientWidth)
  const readings = { ...appearance, widths: [first.width, second.width], insets, overflow }
  expect.soft(Math.abs(first.width - second.width), JSON.stringify(readings)).toBeLessThan(0.5)
  expect.soft(insets[0]).toBeCloseTo(parseFloat(padding.paddingInlineStart), 0)
  expect.soft(insets[1]).toBeCloseTo(parseFloat(padding.paddingInlineEnd), 0)
  expect(overflow).toEqual([0, 0])
})

it.each(['single', 'overlap', 'bubble lifts first', 'second avatar hold', 'held', 'repeated start'])('avatar hold without pointerup: %s', async mode => {
  await mount(true)
  const sender = avatar('swift')
  let row = sender.parentElement
  while (row && !row.querySelector('[data-message-bubble]')) row = row.parentElement
  const bubble = row!.querySelector<HTMLElement>('[data-message-bubble]')!
  expect(bubble.closest('[data-message-sender-id]')).toBeNull()
  const first = new Touch({ identifier: 101, target: sender })
  const second = new Touch({ identifier: 102, target: mode === 'second avatar hold' ? sender : bubble })
  const start = (finger: Touch, pointerId: number, held: Touch[]) => {
    finger.target.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch', pointerId, isPrimary: finger === first }))
    finger.target.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, changedTouches: [finger], touches: held, targetTouches: held.filter(t => t.target === finger.target) }))
  }
  const end = (finger: Touch, held: Touch[]) => finger.target.dispatchEvent(new TouchEvent('touchend', {
    bubbles: true, cancelable: true, changedTouches: [finger], touches: held, targetTouches: held.filter(t => t.target === finger.target),
  }))
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  await act(async () => {
    start(first, 7, [first])
    vi.advanceTimersByTime(120)
    if (mode === 'repeated start') start(first, 7, [first])
    else if (mode !== 'single' && mode !== 'held') start(second, 8, [first, second])
    vi.advanceTimersByTime(60)
    if (mode === 'bubble lifts first') end(second, [first])
    else if (mode !== 'held') end(first, mode === 'single' || mode === 'repeated start' ? [] : [second])
    vi.advanceTimersByTime(mode === 'second avatar hold' ? 441 : 321)
  })
  expect(draft().element().querySelectorAll('[data-mention-id="swift"]')).toHaveLength(['single', 'overlap', 'repeated start'].includes(mode) ? 0 : 1)
  expect(send).not.toHaveBeenCalled()
})
