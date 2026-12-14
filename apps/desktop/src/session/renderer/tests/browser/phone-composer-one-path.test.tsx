import { act, type ReactNode } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { ChatAreaPanel } from '@/components/ChatAreaPanel'
import { SessionConversation } from '@/components/session-watch/SessionConversation'
import { emptyAgentWatchTimeline } from '@/components/session-watch/agent-watch-store'
import { PhoneViewportShell } from '@/mobile/PhoneViewportShell'
import { publishRendererSession } from '@/lib/sessionPublication'
import { LocalizationProvider, setLocalePreference } from '@/i18n'
import { chat, createReactHarness, message, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { writeComposer } from '../../../../../../../tests/support/composerEditor'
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

// Every phone conversation (group, topic, thread, private chat, agent session) draws one composer: the same keys,
// glyphs, trays and their heights, with or without a draft. Only remote reads are fixtures; the surfaces draw the rest.
vi.mock('@/platform', () => import('../../../../../../../tests/support/capacitorPlatformTestDouble'))
vi.mock('@/lib/chat', async original => ({ ...await original<object>(), ...await import('../../../../../../../tests/support/contactsChatServiceTestDouble') }))
vi.mock('@/lib/topics', async original => ({ ...await original<object>(), topicService: { listTopicsOfChat: vi.fn(async () => []) } }))
vi.mock('@/hooks/useRoomCollab', async original => ({ ...await original<object>(), useRoomCollab: () => ({ snapshot: null, error: null, reload: vi.fn(), authorityRevision: 0 }) }))
vi.mock('@/components/chat/useConversationOptions', () => ({ useConversationOptions: () => ({
  props: { permissionModeOptions: { full: { name: 'Full access' } }, selectedPermissionMode: 'full', modelOptions: { model: { name: 'Model' } }, selectedModel: 'model' },
  confirmation: null, steers: false,
}) }))
vi.mock('@/components/session-watch/useSessionLifeView', () => ({ useSessionLifeView: () => ({ view: null, error: null }) }))

let harness: ReturnType<typeof createReactHarness> | undefined
afterEach(() => { harness?.cleanup(); harness = undefined; document.documentElement.removeAttribute('data-phone-shell') })

const chats = [
  { name: 'group', chat: { id: 'one-group', kind: 'group', name: 'Group' }, thread: false },
  { name: 'topic', chat: { id: 'one-topic', kind: 'topic', name: 'Topic', source_chat_id: 'one-group' }, thread: false },
  { name: 'thread', chat: { id: 'one-thread', kind: 'group', name: 'Group' }, thread: true },
  { name: 'dm', chat: { id: 'one-dm', kind: 'dm', name: 'Kim', peer_user_id: 'kim' }, thread: false },
] as const

// VITE_PHONE_COMPOSER_CAPTURE names a run that keeps each conversation's picture, empty and with a draft.
const capture = import.meta.env.VITE_PHONE_COMPOSER_CAPTURE as string | undefined
const snap = (root: HTMLElement, name: string) => page.screenshot({ element: root, path: `__screenshots__/phone-composer-one-path/${capture}/${name}.png` })
const html = (element: Element | null | undefined) => element?.innerHTML ?? null
const height = (element: Element | null) => element ? Math.round(element.getBoundingClientRect().height) : null
const settled = (element: Element) => Promise.allSettled(element.getAnimations({ subtree: true }).map(animation => animation.finished))
const shown = (element: HTMLElement | null) => !!element && element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden'
const phone = (node: ReactNode) => <LocalizationProvider><PhoneViewportShell mobile style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>{node}</PhoneViewportShell></LocalizationProvider>

async function mount(name: string): Promise<HTMLElement> {
  await page.viewport(390, 844)
  setLocalePreference('en-US')
  document.documentElement.setAttribute('data-phone-shell', '')
  harness = createReactHarness()
  Object.assign(harness.container.style, { position: 'fixed', inset: '0', display: 'flex', flexDirection: 'column' })
  const line = chats.find(one => one.name === name)
  if (line) {
    const room = chat(line.chat)
    await renderWithAppProviders(harness, phone(<ChatAreaPanel mobile imPage />), { chat: {
      activeChat: room, activeChatId: room.id, activeThreadRootId: line.thread ? `${room.id}-root` : null,
      messages: [message({ id: `${room.id}-root`, chat_id: room.id, content: 'The same composer everywhere.' })],
    } })
  } else {
    publishRendererSession('SIGNED_IN', { user: { id: 'user-1' } } as never)
    await renderWithAppProviders(harness, phone(<SessionConversation timeline={emptyAgentWatchTimeline()} deviceId="machine"
      sessionId="one-session" agentName="Codex" agentUserId="agent" harness="codex" sessionRuntime="acp"
      respondingItemId={null} onRespond={vi.fn()} onSend={vi.fn()} pendingSends={[]} sending={false}
      agentWorking={false} onStop={vi.fn()} stopping={false} onLoadOlder={vi.fn()} />))
  }
  return harness.container
}

// A capture run only keeps the pictures, so it also runs where a kind has no tray to open.
async function picture(root: HTMLElement, name: string) {
  await snap(root, `${name}-empty`)
  const editor = root.querySelector<HTMLElement>('[data-slot="composer"] [contenteditable]')!
  await act(async () => writeComposer(editor, 'A draft'))
  await until('the draft is in the composer', () => editor.textContent?.includes('A draft') ?? false)
  await settled(root)
  await snap(root, `${name}-draft`)
  harness!.cleanup()
  harness = undefined
  return null
}

async function readComposer(name: string) {
  const root = await mount(name)
  await until('the phone composer', () => !!root.querySelector('[data-slot="composer"] [contenteditable]'))
  const composer = root.querySelector<HTMLElement>('[data-slot="composer"]')!
  const attach = () => root.querySelector<HTMLElement>('[data-testid="chat-composer-attach-menu"]')
  const expressions = () => root.querySelector<HTMLElement>('[data-testid="chat-composer-expressions"]')
  const panelOf = () => root.querySelector<HTMLElement>('[data-testid="chat-composer-phone-panel"]')
  const empty = {
    draft: composer.hasAttribute('data-phone-chat-draft'),
    attachShown: shown(attach()), attachGlyph: html(attach()), expressionsGlyph: html(expressions()),
    keys: [attach(), expressions()].map(key => key && [Math.round(key.getBoundingClientRect().width), Math.round(key.getBoundingClientRect().height)]),
    keyHits: [attach(), expressions()].map(key => {
      if (!key) return false
      const box = key.getBoundingClientRect()
      return [box.top - 1.5, box.top + box.height / 2, box.bottom + 1.5]
        .every(y => key.contains(document.elementFromPoint(box.left + box.width / 2, y)))
    }),
    roomControlsInComposer: !!composer.querySelector('[data-testid="phone-room-composer-controls"]'),
    roomControlsOutside: !!root.querySelector('[data-chat-composer] > [data-testid="phone-room-composer-controls"], [data-chat-composer] > .gg-phone-room-controls'),
  }
  if (capture) return await picture(root, name)
  await act(async () => attach()?.click())
  await until('the attachment tray', () => !!panelOf())
  await settled(panelOf()!)
  const attachTray = {
    entries: Array.from(panelOf()!.querySelectorAll('[data-testid^="chat-composer-attach-"]:not([data-testid="chat-composer-attach-original"], [data-testid="chat-composer-attach-panel"])')).map(button => button.outerHTML),
    original: !!panelOf()!.querySelector('[data-testid="chat-composer-attach-original"]'),
    height: height(panelOf()), keyboardGlyph: html(attach()),
  }
  await act(async () => expressions()!.click())
  await until('the expression tray', () => !!panelOf()?.querySelector('[data-testid="chat-composer-expression-panel"]'))
  await settled(panelOf()!)
  const expressionTray = { height: height(panelOf()), keyboardGlyph: html(expressions()) }
  await act(async () => expressions()!.click())
  await act(async () => writeComposer(root.querySelector('[data-slot="composer"] [contenteditable]'), 'A draft'))
  await until('the draft is in the composer', () => composer.hasAttribute('data-phone-draft-send'))
  const withDraft = {
    attachShown: shown(attach()), attachGlyph: html(attach()), expressionsGlyph: html(expressions()),
    send: shown(composer.querySelector<HTMLElement>('[data-phone-send]')),
  }
  await act(async () => attach()?.click())
  const trayWithDraft = !!panelOf()
  await act(async () => attach()?.click())
  await until('the tray has fallen', () => !panelOf())
  const expandJump = await expandAndCollapse(root, composer)
  harness!.cleanup()
  harness = undefined
  return { empty, attachTray, expressionTray, withDraft, trayWithDraft, expandJump }
}

// Send and Expand stay exactly where they are on every frame while the editor expands and collapses again.
async function expandAndCollapse(root: HTMLElement, composer: HTMLElement) {
  await act(async () => writeComposer(root.querySelector('[data-slot="composer"] [contenteditable]'), 'One\nTwo\nThree'))
  await until('Expand is offered', () => !!composer.querySelector('[data-phone-editor-toggle]'))
  await settled(composer)
  const keys = () => ['[data-phone-send]', '[data-phone-editor-toggle]'].map(selector => composer.querySelector(selector)!.getBoundingClientRect())
  const before = keys()
  let jump = 0
  for (const step of ['expand', 'collapse']) {
    await act(async () => composer.querySelector<HTMLElement>('[data-phone-editor-toggle]')!.click())
    const started = performance.now()
    while (performance.now() - started < 600) {
      await new Promise(requestAnimationFrame)
      for (const [index, box] of keys().entries()) {
        const was = before[index]!
        jump = Math.max(jump, Math.abs(box.left - was.left), Math.abs(box.top - was.top), Math.abs(box.right - was.right), Math.abs(box.bottom - was.bottom))
      }
    }
    expect(composer.hasAttribute('data-phone-expanded'), step).toBe(step === 'expand')
  }
  return Math.round(jump * 10) / 10
}

it('draws one phone composer in a group, a topic, a thread, a private chat and an agent session, with and without a draft', async () => {
  const read: Record<string, NonNullable<Awaited<ReturnType<typeof readComposer>>>> = {}
  for (const name of [...chats.map(one => one.name), 'agent']) {
    const one = await readComposer(name)
    if (one) read[name] = one
  }
  if (capture) return
  const group = read.group!
  expect(group.empty.draft).toBe(true)
  expect(group.empty.attachShown).toBe(true)
  expect(group.withDraft.attachShown).toBe(true)
  expect(group.trayWithDraft).toBe(true)
  expect(group.attachTray.original).toBe(true)
  expect(group.expressionTray.height).toBeGreaterThan(0)
  expect(group.empty.keys).toEqual([[36, 40], [36, 40]])
  expect(group.empty.keyHits).toEqual([true, true])
  expect(group.expandJump, 'Send and Expand move while the editor expands or collapses').toBe(0)
  for (const [name, one] of Object.entries(read)) {
    const room = name !== 'dm' && name !== 'agent'
    expect.soft(one.empty.roomControlsInComposer, `${name}: room controls in the tool row`).toBe(room)
    expect.soft(one.empty.roomControlsOutside, `${name}: no room controls above the composer`).toBe(false)
    // Room controls belong to rooms and Original to people's chats (an agent gets the photo as it is); the rest is the group's.
    const same = (value: typeof one) => ({ ...value, empty: { ...value.empty, roomControlsInComposer: null }, attachTray: { ...value.attachTray, original: null } })
    expect.soft(same(one), name).toEqual(same(group))
    if (name !== 'agent') expect.soft(one.attachTray.original, `${name}: Original in the tray`).toBe(true)
  }
}, 240_000)
