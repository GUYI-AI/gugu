import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { ChatAreaPanel } from '@/components/ChatAreaPanel'
import { ChatStoreProvider } from '@/store/chatContext'
import { i18n } from '@/i18n'
import { SelectionLineLayer } from '@renderer/features/sessions/annotations/selection-line'
import { sessionAnnotations } from '@renderer/features/sessions/annotations/session-annotations'
import { chat, chatStore, createReactHarness, displayIdentity, message, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import { commandRegistry } from '@renderer/lib/commands/registry'
import '@/i18n/registerMessagingCatalog'
import '@gugu/session-ui/styles/global'
import '@gugu/session-ui/theme/theme.css'
import '@gugu/session-ui/theme/semantic.css'
import '@/styles/tokens.css'

vi.mock('@/platform', () => import('../../../../../../../tests/support/capacitorPlatformTestDouble'))
vi.mock('@/lib/chat', async original => ({ ...await original<object>(), ...await import('../../../../../../../tests/support/contactsChatServiceTestDouble') }))
vi.mock('@/lib/topics', async original => ({ ...await original<object>(), topicService: { listTopicsOfChat: vi.fn(async () => []) } }))

// A chat panel used and closed leaves the long-lived registrations as it found them, also after a comment made its
// composer bind the draft's Send and every keystroke re-rendered it: its commands are gone and nothing can send the draft.
const group = chat({ id: 'registry-group', kind: 'group', name: 'Group' } as never)
const MESSAGES = [message({ id: 'm1', chat_id: 'registry-group', sender_user_id: 'ada', seq: 1, content: 'Run the gates before merge, then tag the beta.' })]
let layerHost: HTMLDivElement, layer: Root
const draft = () => sessionAnnotations.forConversation({ kind: 'chat', chatId: 'registry-group' })

beforeEach(async () => {
  await i18n.changeLanguage('zh-CN')
  draft().clear()
  layerHost = document.createElement('div')
  document.body.append(layerHost)
  layer = createRoot(layerHost)
  await act(async () => layer.render(<ChatStoreProvider value={chatStore()}><SelectionLineLayer /></ChatStoreProvider>))
})
afterEach(async () => {
  await act(async () => layer.unmount())
  layerHost.remove()
  draft().clear()
  window.getSelection()?.removeAllRanges()
})

function select(root: Element, words: string): DOMRect {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const at = node.textContent?.indexOf(words) ?? -1
    if (at < 0) continue
    const range = document.createRange()
    range.setStart(node, at); range.setEnd(node, at + words.length)
    window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(range)
    return range.getBoundingClientRect()
  }
  throw new Error(`no "${words}" in the message`)
}

const commandIds = () => commandRegistry.commandsFor(document).map(command => command.id).sort()

it('leaves the command and annotation registrations as it found them once the chat panel is closed', async () => {
  const commandsBefore = commandIds()
  const harness = createReactHarness()
  harness.container.style.height = '640px'
  await renderWithAppProviders(harness, <div style={{ height: 640, display: 'flex', flexDirection: 'column' }}><ChatAreaPanel /></div>, {
    auth: { id: 'me' },
    chat: { activeChat: group, activeChatId: 'registry-group', identitiesById: { ada: displayIdentity('ada', { display_name: 'Ada' }) }, messages: MESSAGES } as never,
  })
  await until('the message is drawn', () => !!harness.container.querySelector('[data-msg-id="m1"]'))
  const bubble = harness.container.querySelector<HTMLElement>('[data-msg-id="m1"]')!
  const box = select(bubble, 'Run the gates')
  await act(async () => { (document.elementFromPoint(box.left + 2, box.top + box.height / 2) ?? bubble).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: box.left + 10, clientY: box.bottom + 4 })) })
  await until('the message menu', () => !!document.querySelector('[data-testid="message-action-comment"]'))
  await act(async () => { await userEvent.click(document.querySelector<HTMLElement>('[data-testid="message-action-comment"]')!) })
  await until('the numbered box', () => !!document.querySelector('[data-selection-line] [data-annotation-editor]'))
  await userEvent.keyboard('Which gates?{Enter}')
  await until('the tray counts it', () => !!harness.container.querySelector('[data-composer-annotations]'))
  // Each keystroke re-renders the composer and hands its tray a new Send.
  await userEvent.click(harness.container.querySelector<HTMLElement>('[data-testid="chat-composer"]')!)
  await userEvent.keyboard('a fresh line typed while the comment waits')
  expect(draft().canSend, 'the mounted composer can send the comment').toBe(true)
  harness.cleanup()
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  expect(draft().items.length, 'the comment itself stays in the draft').toBe(1)
  expect(draft().canSend, 'no unmounted composer stays bound to send it').toBe(false)
  expect(commandIds()).toEqual(commandsBefore)
})
