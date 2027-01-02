import { afterEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { act } from 'react'
import type { GroupAgentItem } from '@gugu/core/shared/types/chat'
import { AVATAR_PX } from '@/components/Avatar'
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
  return { id, name: id === 'swift' ? 'Swift' : 'Tern', avatarUrl: null, avatarSeed: id, mine }
}
const identitiesById = {
  swift: displayIdentity('swift', { type: 'agent', display_name: 'Swift', owner_user_id: 'user-1', bio: 'Summarizes mobile design feedback.' }),
  tern: displayIdentity('tern', { type: 'agent', display_name: 'Tern', owner_user_id: 'another-owner' }),
}
const preview = () => document.querySelector<HTMLElement>('[data-slot="message-preview"]')
const avatar = (id: string) => document.querySelector<HTMLElement>(`[data-message-sender-id="${id}"]`)!
const mentionTile = () => document.querySelector<HTMLElement>('[data-testid="agent-card-mention"]')
const sessionTile = () => document.querySelector<HTMLElement>('[data-testid="agent-card-open-session"]')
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

async function showPreview(id: string) {
  await until('the running pill is shown', () => Boolean(pill(id)?.getBoundingClientRect().width))
  await userEvent.hover(pill(id))
  await until('the real running preview opens', () => preview() !== null)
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
    expect(mentionTile()?.textContent).toBe('Mention')
    expect(sessionTile()?.textContent).toBe('Open')
    expect(sessionTile()?.title).toBe('Open session')
    await userEvent.click(mentionTile()!)
    await until('the scoped draft contains the mention node', () => !!draft().element().querySelector('[data-mention-id="swift"]'))
    expect(draft().element().textContent).toContain('Keep these words')
    expect(harness!.container.textContent).toContain('notes.txt')
    expect(send).not.toHaveBeenCalled()
    expect(open).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(draft().element())
  })
}

function expectPreviewAvatar(id: string) {
  const face = preview()!.querySelector<HTMLElement>('.mp-hd [data-agent]')!
  expect([face.offsetWidth, face.offsetHeight]).toEqual([AVATAR_PX.md, AVATAR_PX.md])
  expect(pill(id).querySelector<HTMLElement>('[data-agent]')!.offsetWidth).toBe(AVATAR_PX.xs)
}

it('desktop running preview has no action row: its top line opens the session, and the pill itself is the @', async () => {
  await mount(false)
  await showPreview('swift')
  expectPreviewAvatar('swift')
  await page.screenshot({ animations: 'disabled', path: '__screenshots__/agent-card/desktop-preview.png' })
  expect(mentionTile() ?? sessionTile()).toBeNull()
  await userEvent.click(preview()!.querySelector('[data-preview-open]')!)
  expect(open).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'swift', session: { projectId: 'p1', sessionId: 'session-swift' } }))
  await showPreview('tern')
  expectPreviewAvatar('tern')
  expect(mentionTile() ?? sessionTile()).toBeNull()
  expect(preview()!.querySelector('[data-preview-open]')).toBeNull()
  await userEvent.keyboard('{Escape}')
  await userEvent.click(pill('tern'))
  await until('the pill put the mention in the draft', () => !!draft().element().querySelector('[data-mention-id="tern"]'))
  expect(open).toHaveBeenCalledTimes(1)
  expect(send).not.toHaveBeenCalled()
})

it('phone opens the owned session from the header roster without sending or mentioning', async () => {
  await mount(true)
  expect(pill('swift')).toBeNull()
  await page.getByTestId('phone-room-agents').click()
  await userEvent.click(page.getByTestId('phone-room-agent').elements().find(row => row.getAttribute('data-agent-id') === 'swift')!)
  await page.getByTestId('agent-card-open-session').click()
  expect(open).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'swift', session: { projectId: 'p1', sessionId: 'session-swift' } }))
  expect(draft().element().querySelector('[data-mention-id]')).toBeNull()
  expect(send).not.toHaveBeenCalled()
})

it('an owned agent in a private chat offers only its existing session', async () => {
  await mount(false, 'dm')
  await showProfile('swift')
  expect(mentionTile()).toBeNull()
  expect(sessionTile()?.textContent).toBe('Open')
  await userEvent.click(sessionTile()!)
  expect(open).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'swift', session: { projectId: 'p1', sessionId: 'session-swift' } }))
})

it('when no draft or session navigation is offered neither tile is drawn', async () => {
  await mount(true, 'dm', false)
  await showProfile('swift')
  expect(mentionTile() ?? sessionTile()).toBeNull()
})

it('a phone room roster profile mentions in the room draft and dismisses both sheets', async () => {
  await mount(true)
  await page.getByTestId('phone-room-agents').click()
  await userEvent.click(page.getByTestId('phone-room-agent').elements().find(row => row.getAttribute('data-agent-id') === 'tern')!)
  await until('the roster opens Tern’s profile', () => !!document.querySelector('.gg-pop'))
  expect(sessionTile()).toBeNull()
  await page.getByRole('button', { name: 'Mention', exact: true }).click()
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
  const row = document.querySelector<HTMLElement>('.gg-pop-pacts')!
  const buttons = [...row.querySelectorAll('button')]
  expect(buttons.map(button => button.textContent)).toEqual(appearance.locale === 'zh-CN' ? ['提及', '打开会话', '悄悄话', '查找'] : ['Mention', 'Open', 'Whisper', 'Search'])
  await page.screenshot({ animations: 'disabled', path: `__screenshots__/agent-card-insets/${appearance.locale}-${appearance.theme}.png` })
  for (const property of ['backgroundColor', 'color', 'height', 'borderWidth', 'fontSize'] as const) {
    expect(new Set(buttons.map(button => getComputedStyle(button)[property])).size, `one kind of button: ${property}`).toBe(1)
  }
  const grid = row.firstElementChild!.getBoundingClientRect()
  const boxes = buttons.map(button => button.getBoundingClientRect())
  const overflow = buttons.map(button => button.scrollWidth - button.clientWidth)
  const widths = boxes.map(box => box.width)
  expect(new Set(boxes.map(box => box.top)).size, 'one row').toBe(1)
  expect.soft(Math.max(...widths) - Math.min(...widths), JSON.stringify({ ...appearance, widths, overflow })).toBeLessThan(0.5)
  expect.soft([boxes[0].left, boxes.at(-1)!.right], 'the buttons take the whole row').toEqual([grid.left, grid.right])
  expect(overflow).toEqual([0, 0, 0, 0])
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
