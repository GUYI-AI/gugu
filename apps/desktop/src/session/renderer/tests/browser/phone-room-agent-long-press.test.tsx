import { afterEach, expect, it, vi } from 'vitest'
import { cdp, page } from 'vitest/browser'
import type { GroupAgentItem } from '@gugu/core/shared/types/chat'
import { ChatAreaPanel } from '@/components/ChatAreaPanel'
import { PhoneViewportShell } from '@/mobile/PhoneViewportShell'
import { LocalizationProvider, setLocalePreference } from '@/i18n'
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
vi.mock('@/components/session-watch/useAgentSessionRow', () => ({ useAgentSessionEntry: () => undefined,
  useAgentSessionRow: (id: string | null) => id ? { session: { projectId: 'p1', conversationId: 'session-' + id } } : null }))
vi.mock('@/mobile/chat/phone-sidebar-navigation', async original => ({ ...await original<object>(), openPhoneSidebarSession: () => false }))
vi.mock('@/hooks/useAgentMessagePreview', () => ({ useAgentMessagePreview: () => ({ status: 'unavailable', error: 'record_not_found' }) }))


// The phone room's Agents menu: a short press is what it was (your own agent's session, anyone else's profile card), a
// long press puts the @ in the room's draft. The presses here are real touches, so the click a touch ends in is real too.
const group = chat({ id: 'design-room', kind: 'group', name: 'Design studio' })
const agent = (id: string): GroupAgentItem => ({ id, role: 'member', type: 'agent', account_status: null, client: 'opencode',
  model_source: null, tools: [], permission_scope: null, current_task_id: null, current_task_title: null, last_action: null, last_active_at: null, listen_mode: 'passive' })
const snapshot = { scheduler: { chat_id: group.id, paused: false, queue_count: 0, blocked_count: 0, summary: null, updated_at: '' },
  humans: [{ id: 'user-1', role: 'owner', type: 'human', account_status: null }], agents: [agent('swift'), agent('tern')], sessions: [] }
const identitiesById = {
  swift: displayIdentity('swift', { type: 'agent', display_name: 'Swift', owner_user_id: 'user-1' }),
  tern: displayIdentity('tern', { type: 'agent', display_name: 'Tern', owner_user_id: 'another-owner' }),
}
const draft = () => page.getByTestId('chat-composer').element()
const mentioned = (id: string) => draft().querySelector(`[data-mention-id="${id}"]`) !== null
const menu = () => document.querySelector<HTMLElement>('[data-testid="phone-room-controls-sheet"]')
const row = (id: string) => document.querySelector<HTMLElement>(`[data-testid="phone-room-agent"][data-agent-id="${id}"]`)!
const card = () => document.querySelector('.gg-pop')
const open = vi.fn()
const rest = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
let harness: ReturnType<typeof createReactHarness> | undefined

afterEach(() => {
  harness?.cleanup()
  harness = undefined
  open.mockClear()
  document.documentElement.removeAttribute('data-phone-shell')
})

type Session = { send: (method: string, params: object) => Promise<unknown> }
/** CDP takes top-page coordinates; map through every test frame's offset and scale. */
function toPage(x: number, y: number) {
  for (let current: Window = window; current.frameElement; current = current.parent) {
    const frame = current.frameElement as HTMLElement, box = frame.getBoundingClientRect()
    const scale = box.width / frame.offsetWidth
    x = box.left + (frame.clientLeft + x) * scale
    y = box.top + (frame.clientTop + y) * scale
  }
  return { x, y }
}
const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', at?: { x: number; y: number }) =>
  (cdp() as unknown as Session).send('Input.dispatchTouchEvent', { type, touchPoints: at ? [toPage(at.x, at.y)] : [] })
const middle = (element: Element) => { const box = element.getBoundingClientRect(); return { x: box.left + box.width / 2, y: box.top + box.height / 2 } }
/** A finger down on the row for `hold` ms, then up; `drift` moves it that far first, as a scroll starts. */
async function hold(id: string, ms: number, drift = 0) {
  const at = middle(row(id))
  await touch('touchStart', at)
  if (drift) await touch('touchMove', { x: at.x, y: at.y - drift })
  await rest(ms)
  await touch('touchEnd')
  await rest(450)
}

async function mount() {
  await page.viewport(390, 844)
  setLocalePreference('en-US')
  document.documentElement.setAttribute('data-phone-shell', '')
  harness = createReactHarness()
  Object.assign(harness.container.style, { position: 'fixed', inset: '0', display: 'flex', flexDirection: 'column', background: 'var(--bg)' })
  await renderWithAppProviders(harness, <LocalizationProvider><PhoneViewportShell mobile style={{ height: '100%', display: 'flex', flexDirection: 'column' }}><ChatAreaPanel mobile onOpenUserChat={open} /></PhoneViewportShell></LocalizationProvider>, {
    chat: { activeChat: group, activeChatId: group.id, identitiesById,
      messages: [message({ id: 'm1', chat_id: group.id, sender_user_id: 'swift', content: 'I have reviewed the three entry points.' })] },
  })
  await until('the composer is shown', () => page.getByTestId('chat-composer').elements().length === 1)
  await page.getByTestId('phone-room-agents').click()
  await until('both agents are listed', () => !!row('swift') && !!row('tern'))
  expect([row('swift').dataset.entry, row('tern').dataset.entry]).toEqual(['session', 'profile'])
  await rest(250)
}

it.each(['swift', 'tern'])('a long press on %s puts the @ in the draft and closes the menu, and lifting the finger is not a short press', async id => {
  await mount()
  // The menu is gone from under the finger by the time it lifts: that lift must not click what the menu covered, nor
  // take the focus the mention gave the draft.
  const clicks: string[] = []
  const seen = (event: Event) => { clicks.push((event.target as Element).tagName) }
  document.addEventListener('click', seen)
  await hold(id, 800)
  document.removeEventListener('click', seen)
  expect(clicks).toEqual([])
  expect(document.activeElement).toBe(draft())
  expect(mentioned(id)).toBe(true)
  expect(menu()).toBeNull()
  expect(open).not.toHaveBeenCalled()
  expect(card()).toBeNull()
  // The next press is an ordinary one again.
  const taps: EventTarget[] = []
  const tapped = (event: Event) => { if (event.target) taps.push(event.target) }
  document.addEventListener('click', tapped)
  await touch('touchStart', middle(page.getByTestId('chat-message-list').element()))
  await touch('touchEnd')
  await rest(300)
  document.removeEventListener('click', tapped)
  expect(taps).toHaveLength(1)
})

it('a short press is what it was: your own agent opens its session, another opens its card, and neither mentions', async () => {
  await mount()
  await hold('swift', 80)
  expect(open).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'swift', session: { projectId: 'p1', sessionId: 'session-swift' } }))
  expect(mentioned('swift')).toBe(false)
  harness!.cleanup()
  await mount()
  await hold('tern', 80)
  await until('the card of the other agent opens', () => card() !== null)
  expect(mentioned('tern')).toBe(false)
})

it('a finger that moves, as it does to scroll the list, mentions no one; a still one after it does', async () => {
  await mount()
  await hold('tern', 800, 24)
  expect(mentioned('tern')).toBe(false)
  expect(menu()).not.toBeNull()
  expect(card()).toBeNull()
  await hold('tern', 800)
  expect(mentioned('tern')).toBe(true)
})

it('a long press brings up no system menu and selects no text', async () => {
  await mount()
  const asked = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
  row('tern').dispatchEvent(asked)
  expect(asked.defaultPrevented).toBe(true)
  expect(getComputedStyle(row('tern')).userSelect).toBe('none')
  await hold('tern', 800)
  expect(getSelection()?.toString() ?? '').toBe('')
  expect(mentioned('tern')).toBe(true)
})

it('a finger still held after the menu closed opens no menu of the message it now rests on', async () => {
  await mount()
  // The system's long press of that finger arrives after the row is gone; it must not reach the message below.
  const at = middle(row('tern'))
  await touch('touchStart', at)
  await rest(650)
  expect(mentioned('tern')).toBe(true)
  const asked = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: at.x, clientY: at.y })
  const under = document.elementFromPoint(at.x, at.y)!
  under.dispatchEvent(asked)
  await rest(650)
  await touch('touchEnd')
  await rest(450)
  expect(asked.defaultPrevented).toBe(true)
  expect(document.querySelector('[data-testid="message-action-menu"]')).toBeNull()
})
