import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { commands, page, userEvent } from 'vitest/browser'
import { ChatAreaPanel } from '@/components/ChatAreaPanel'
import { SessionExpressionButton } from '@/components/chat/SessionExpressionPicker'
import { pigeonPackItems } from '@/components/chat/sticker-library/pigeonPack'
import { SessionConversation } from '@/components/session-watch/SessionConversation'
import { emptyAgentWatchTimeline } from '@/components/session-watch/agent-watch-store'
import { publishRendererSession } from '@/lib/sessionPublication'
import { LocalizationProvider, setLocalePreference } from '@/i18n'
import { chat, createReactHarness, displayIdentity, message, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { readComposer, writeComposer } from '../../../../../../../tests/support/composerEditor'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@gugu/session-ui/styles/global'
import '@gugu/session-ui/theme/theme.css'
import '@gugu/session-ui/theme/semantic.css'
import '@gugu/session-ui/styles/base.css'
import '@renderer/index.css'
import '@/styles/tokens.css'
import '@/i18n/registerMessagingCatalog'

// The desktop composer of a group, a topic, a private chat and an agent session: each step of attaching, expressions, @, drafting and
// sending, as pictures (VITE_DESKTOP_COMPOSER_CAPTURE names the run) and as facts. The phone composer's one path must
// leave all of it as it was.
vi.mock('@/lib/chat', async original => ({ ...await original<object>(), ...await import('../../../../../../../tests/support/contactsChatServiceTestDouble') }))
vi.mock('@/lib/topics', async original => ({ ...await original<object>(), topicService: { listTopicsOfChat: vi.fn(async () => []) } }))
vi.mock('@/hooks/useRoomCollab', async original => ({ ...await original<object>(), useRoomCollab: () => ({ snapshot: null, error: null, reload: vi.fn(), authorityRevision: 0 }) }))
vi.mock('@/components/chat/useConversationOptions', () => ({ useConversationOptions: () => ({
  props: { permissionModeOptions: { full: { name: 'Full access' } }, selectedPermissionMode: 'full', modelOptions: { model: { name: 'Model' } }, selectedModel: 'model' },
  confirmation: null, steers: false,
}) }))
vi.mock('@/components/session-watch/useSessionLifeView', () => ({ useSessionLifeView: () => ({ view: null, error: null }) }))

let harness: ReturnType<typeof createReactHarness> | undefined
afterEach(() => { harness?.cleanup(); harness = undefined })

const capture = import.meta.env.VITE_DESKTOP_COMPOSER_CAPTURE as string | undefined
// A picture is taken once every running transition and entrance has ended.
async function still() {
  const ending = document.getAnimations().filter(animation => animation.playState === 'running' && animation.effect?.getComputedTiming().iterations !== Infinity)
  // Bounded: a long ambient transition elsewhere on the page must not hold the picture back.
  await Promise.race([Promise.allSettled(ending.map(animation => animation.finished)), new Promise(resolve => setTimeout(resolve, 3000))])
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
}
const kinds = [
  { name: 'group', chat: { id: 'desk-group', kind: 'group', name: 'Group' } },
  { name: 'topic', chat: { id: 'desk-topic', kind: 'topic', name: 'Topic', source_chat_id: 'desk-group' } },
  { name: 'dm', chat: { id: 'desk-dm', kind: 'dm', name: 'Kim', peer_user_id: 'kim' } },
] as const

for (const kind of kinds) it(`${kind.name}: the desktop composer attaches, picks expressions, mentions, drafts and sends`, async () => {
  await page.viewport(1280, 800)
  setLocalePreference('en-US')
  harness = createReactHarness()
  Object.assign(harness.container.style, { position: 'fixed', inset: '0', display: 'flex', flexDirection: 'column' })
  const line = chat(kind.chat)
  const sendMessage = vi.fn(async (_content: string, _options?: unknown) => undefined)
  await renderWithAppProviders(harness, <LocalizationProvider><ChatAreaPanel imPage /></LocalizationProvider>, { chat: {
    activeChat: line, activeChatId: line.id, sendMessage, identitiesById: { kim: displayIdentity('kim', { display_name: 'Kim' }) },
    messages: [message({ id: `${line.id}-m`, chat_id: line.id, sender_user_id: 'kim', content: 'The desktop composer stays as it is.' })],
  } })
  const root = harness.container
  await until('the desktop composer', () => !!root.querySelector('[data-testid="chat-composer"]'))
  const editor = root.querySelector<HTMLElement>('[data-testid="chat-composer"]')!
  const composer = root.querySelector<HTMLElement>('[data-chat-composer]')!
  const facts: Record<string, unknown> = {}
  const step = async (name: string) => {
    facts[name] = {
      html: composer.outerHTML.length,
      buttons: Array.from(composer.querySelectorAll('button')).map(button => button.getAttribute('aria-label') ?? button.textContent),
      placeholder: root.querySelector('[data-placeholder]')?.getAttribute('data-placeholder') ?? null,
      text: readComposer(editor),
      popups: Array.from(document.querySelectorAll('[role="dialog"], [role="listbox"], [role="menu"]')).map(popup => popup.getAttribute('aria-label') ?? popup.getAttribute('role')),
    }
    if (capture) await still()
    if (capture) await page.screenshot({ path: `__screenshots__/desktop-composer-kinds/${capture}/${kind.name}-${name}.png` })
  }
  await step('empty')
  await still()
  const bar = composer.querySelector<HTMLElement>('[data-slot="composer-bar"]')!
  expect(bar.getBoundingClientRect().height).toBeCloseTo(48, 0)

  const pickedFiles: string[] = []
  for (const input of root.querySelectorAll<HTMLInputElement>('input[type="file"]')) input.addEventListener('click', event => { event.preventDefault(); pickedFiles.push(input.accept || '*') })
  await act(async () => root.querySelector<HTMLButtonElement>('[data-chat-composer] button[aria-label="File"]')!.click())
  facts.attachPicks = [...pickedFiles]
  await step('attach')

  await userEvent.click(root.querySelector<HTMLButtonElement>('[data-slot="composer-actions-end"] [data-testid="chat-composer-expressions"]')!)
  await until('the expression popover', () => !!document.querySelector('[role="dialog"]'))
  await step('expressions')
  await userEvent.keyboard('{Escape}')
  await until('the expression popover closed', () => !document.querySelector('[role="dialog"]'))

  await userEvent.click(editor)
  await userEvent.keyboard('@')
  await step('mention')
  await userEvent.keyboard('{Escape}')

  await act(async () => writeComposer(editor, 'A desktop draft'))
  await step('draft')
  await act(async () => writeComposer(editor, 'wrapped draft '.repeat(100)))
  await until('the tools below the wrapped draft', () => !!composer.querySelector('[data-draft-stacked]'))
  expect(editor.getBoundingClientRect().top).toBeLessThan(bar.querySelector('button')!.getBoundingClientRect().top)
  await act(async () => writeComposer(editor, 'A desktop draft'))
  await until('the single row restored', () => !composer.querySelector('[data-draft-stacked]'))

  await userEvent.click(editor)
  await userEvent.keyboard('{Enter}')
  await until('the message was handed to the chat', () => sendMessage.mock.calls.length > 0)
  facts.sent = sendMessage.mock.calls.map(call => [call[0], JSON.stringify(call[1] ?? null)])
  await step('after-send')
  if (capture) await commands.writeFile(`__screenshots__/desktop-composer-kinds/${capture}/${kind.name}.facts.json`, JSON.stringify(facts))
  expect(facts.sent).toHaveLength(1)
})

// Enter adds a line in an agent draft. Only Send submits it.
it('agent: the desktop composer attaches, drafts and sends', async () => {
  await page.viewport(1280, 800)
  setLocalePreference('en-US')
  harness = createReactHarness()
  Object.assign(harness.container.style, { position: 'fixed', inset: '0', display: 'flex', flexDirection: 'column' })
  publishRendererSession('SIGNED_IN', { user: { id: 'user-1' } } as never)
  const onSend = vi.fn()
  await renderWithAppProviders(harness, <LocalizationProvider><SessionConversation timeline={emptyAgentWatchTimeline()} deviceId="machine"
    sessionId="desk-session" agentName="Codex" agentUserId="agent" harness="codex" sessionRuntime="acp"
    respondingItemId={null} onRespond={vi.fn()} onSend={onSend}
    agentWorking={false} onStop={vi.fn()} stopping={false} onLoadOlder={vi.fn()} /></LocalizationProvider>)
  const root = harness.container
  await until('the desktop agent composer', () => !!root.querySelector('[data-slot="composer"] [contenteditable]'))
  const editor = root.querySelector<HTMLElement>('[data-slot="composer"] [contenteditable]')!
  const composer = root.querySelector<HTMLElement>('[data-slot="composer"]')!
  const facts: Record<string, unknown> = {}
  const step = async (name: string) => {
    facts[name] = {
      html: composer.outerHTML.length,
      buttons: Array.from(composer.querySelectorAll('button')).map(button => button.getAttribute('aria-label') ?? button.textContent),
      text: readComposer(editor),
      popups: Array.from(document.querySelectorAll('[role="dialog"], [role="listbox"], [role="menu"]')).map(popup => popup.getAttribute('aria-label') ?? popup.getAttribute('role')),
    }
    if (capture) await still()
    if (capture) await page.screenshot({ path: `__screenshots__/desktop-composer-kinds/${capture}/agent-${name}.png` })
  }
  await step('empty')
  await userEvent.click(composer.querySelector<HTMLButtonElement>('[data-slot="composer-actions-end"] [data-testid="chat-composer-expressions"]')!)
  await until('the agent expression picker', () => !!document.querySelector('[role="dialog"]'))
  await userEvent.keyboard('{Escape}')
  await until('the agent picker closed', () => !document.querySelector('[role="dialog"]'))
  expect(onSend).not.toHaveBeenCalled()

  const pickedFiles: string[] = []
  for (const input of root.querySelectorAll<HTMLInputElement>('input[type="file"]')) input.addEventListener('click', event => { event.preventDefault(); pickedFiles.push(input.accept || '*') })
  await act(async () => composer.querySelector<HTMLButtonElement>('button[aria-label="File"]')!.click())
  facts.attachPicks = [...pickedFiles]
  await step('attach')
  await act(async () => writeComposer(editor, 'A desktop draft'))
  await step('draft')
  const send = () => Array.from(composer.querySelectorAll<HTMLButtonElement>('button')).find(button => /^send/i.test(button.getAttribute('aria-label') ?? ''))
  await until('Send is ready', () => !!send() && !send()!.disabled)
  await userEvent.click(send()!)
  await until('the message was handed to the session', () => onSend.mock.calls.length > 0)
  facts.sent = onSend.mock.calls.map(call => JSON.stringify(call[0]))
  await step('after-send')
  if (capture) await commands.writeFile(`__screenshots__/desktop-composer-kinds/${capture}/agent.facts.json`, JSON.stringify(facts))
  expect(facts.sent).toHaveLength(1)
})

it('adds the selected sticker to the agent draft once, without submitting', async () => {
  await page.viewport(1280, 800)
  setLocalePreference('en-US')
  harness = createReactHarness()
  const addFiles = vi.fn<(files: File[]) => void>()
  const submit = vi.fn()
  await renderWithAppProviders(harness, <LocalizationProvider>
    <form data-slot="composer" style={{ position: 'fixed', bottom: 16, left: 16 }}
      onSubmit={event => { event.preventDefault(); submit() }}>
      <SessionExpressionButton editor={{ current: null }} addFiles={addFiles} />
    </form>
  </LocalizationProvider>)
  const sticker = pigeonPackItems[0]!
  await page.getByTestId('chat-composer-expressions').click()
  const dialog = page.getByRole('dialog', { name: 'Emoji & stickers' })
  await dialog.getByRole('tab', { name: 'Gugu stickers' }).click()
  await dialog.getByRole('button', { name: 'Send ' + sticker.name, exact: true }).click()
  await until('the picker closed after adding the file', () => !document.querySelector('[role="dialog"]'))
  expect(addFiles).toHaveBeenCalledTimes(1)
  const files = addFiles.mock.calls[0]![0]
  expect(files).toHaveLength(1)
  expect(files[0]!.name).toBe(sticker.name + '.png')
  expect(files[0]!.type).toBe('image/png')
  expect(files[0]!.size).toBeGreaterThan(0)
  expect(submit).not.toHaveBeenCalled()
})
