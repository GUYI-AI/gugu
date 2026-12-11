import { act } from 'react'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { ChatAreaPanel } from '@/components/ChatAreaPanel'
import { installSelectionEnd } from '@/lib/platform/selectionEnd'
import { i18n } from '@/i18n'
import { chat, createReactHarness, displayIdentity, message, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@/i18n/registerMessagingCatalog'
import '@gugu/session-ui/styles/global'
import '@gugu/session-ui/theme/theme.css'
import '@gugu/session-ui/theme/semantic.css'
import '@/styles/tokens.css'

const writeClipboardText = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('@/platform', async () => {
  const double = await import('../../../../../../../tests/support/capacitorPlatformTestDouble')
  return { ...double, platform: { ...double.platform, writeClipboardText } }
})
vi.mock('@/lib/chat', async original => ({ ...await original<object>(), ...await import('../../../../../../../tests/support/contactsChatServiceTestDouble') }))
vi.mock('@/lib/topics', async original => ({ ...await original<object>(), topicService: { listTopicsOfChat: vi.fn(async () => []) } }))

const group = chat({ id: 'copy-group', kind: 'group', name: 'Group', member_user_ids: ['me', 'ada'] } as never)
const sent = (seq: number, sender: string, content: string) => message({ id: `m${seq}`, chat_id: 'copy-group', sender_user_id: sender, is_mine: sender === 'me', seq, content })
const MESSAGES = [
  sent(1, 'me', 'Did this reach you? The reply went missing again.'),
  sent(2, 'me', 'First paragraph\n\nSecond paragraph'),
  sent(3, 'ada', '- one\n- two'),
  sent(4, 'ada', '```js\nconst a = 1\nconst b = 2\n```'),
  sent(5, 'me', 'The last message'),
]
let harness: ReturnType<typeof createReactHarness>

beforeAll(installSelectionEnd)
afterEach(() => { harness.cleanup(); window.getSelection()?.removeAllRanges(); vi.restoreAllMocks() })

async function openGroup() {
  await i18n.changeLanguage('en-US')
  harness = createReactHarness()
  harness.container.style.height = '800px'
  await renderWithAppProviders(harness, <div style={{ height: 800, display: 'flex', flexDirection: 'column' }}><ChatAreaPanel /></div>, {
    auth: { id: 'me' },
    chat: { activeChat: group, activeChatId: 'copy-group', identitiesById: { ada: displayIdentity('ada', { display_name: 'Ada' }) }, messages: MESSAGES } as never,
  })
  await until('the messages are drawn', () => !!harness.container.querySelector('[data-msg-id="m5"]'))
}
const last = (id: string, selector: string) => [...harness.container.querySelectorAll<HTMLElement>(`[data-msg-id="${id}"] .gg-md ${selector}`)].at(-1)!
const tripleClick = (target: Element) => act(async () => { await userEvent.tripleClick(target, { position: { x: 6, y: 8 } }) })

it.each([
  ['a one-line message', 'm1', 'p', 'Did this reach you? The reply went missing again.'],
  ['the last paragraph', 'm2', 'p', 'Second paragraph'],
  ['the last list item', 'm3', 'li', 'two'],
  ['the last message', 'm5', 'p', 'The last message'],
])('a triple click on %s takes its words and no blank lines', async (_name, id, selector, words) => {
  await openGroup()
  await tripleClick(last(id, selector))
  expect(window.getSelection()!.toString()).toBe(words)
})

it('a triple click on a code line takes that line', async () => {
  await openGroup()
  await tripleClick(last('m4', 'pre span'))
  expect(window.getSelection()!.toString()).toMatch(/^const [ab] = [12]$/)
})

it('a drag let go on the edge of the next message takes only the line, and one into its words takes both', async () => {
  await openGroup()
  const line = last('m1', 'p'), next = last('m2', 'p').closest('[data-message-bubble]')!
  const start = { x: 1, y: 8 }
  await act(async () => { await userEvent.dragAndDrop(line, next, { sourcePosition: start, targetPosition: { x: 4, y: 18 } }) })
  expect(window.getSelection()!.toString()).toBe('Did this reach you? The reply went missing again.')
  window.getSelection()!.removeAllRanges()
  await act(async () => { await userEvent.dragAndDrop(line, next, { sourcePosition: start, targetPosition: { x: 60, y: 18 } }) })
  expect(window.getSelection()!.toString()).toMatch(/^Did this reach you\? The reply went missing again\.\n\nFirst/)
})

it('keeps the line for a selection made from its end to its start', async () => {
  await openGroup()
  const line = last('m1', 'p').firstChild!, next = last('m5', 'p')
  window.getSelection()!.setBaseAndExtent(next, 0, last('m2', 'p').firstChild!, 0)
  document.dispatchEvent(new MouseEvent('mouseup'))
  expect(window.getSelection()!.toString()).toMatch(/const b = 2$/)
  // Made upwards, it still grows and shrinks from the top.
  const { anchorNode, focusNode, focusOffset } = window.getSelection()!
  expect([anchorNode!.parentElement!.closest('[data-msg-id]')!.getAttribute('data-msg-id'), focusNode!.textContent, focusOffset]).toEqual(['m4', 'Second paragraph', 0])
  await userEvent.keyboard('{Shift>}{ArrowRight}{/Shift}')
  expect(window.getSelection()!.toString()).toMatch(/^econd paragraph[^]*const b = 2$/)
  window.getSelection()!.setBaseAndExtent(line, 4, line, 0)
  document.dispatchEvent(new MouseEvent('mouseup'))
  expect(window.getSelection()!.toString()).toBe('Did ')
})

it('keeps every word when the selection ends after them, and a selection of blank lines alone', async () => {
  harness = createReactHarness()
  await harness.render(<div style={{ whiteSpace: 'pre-wrap' }}><p>{'one\n'}</p><div data-whole=""><p>{'two\n\n'}</p></div></div>)
  const whole = harness.container.querySelector('[data-whole]')!, text = whole.firstChild!.firstChild!
  window.getSelection()!.setBaseAndExtent(harness.container.querySelector('p')!.firstChild!, 0, whole, 1)
  document.dispatchEvent(new MouseEvent('mouseup'))
  expect(window.getSelection()!.toString()).toMatch(/^one\n+two$/)
  window.getSelection()!.setBaseAndExtent(text, 3, text, 5)
  document.dispatchEvent(new MouseEvent('mouseup'))
  expect([window.getSelection()!.anchorOffset, window.getSelection()!.focusOffset]).toEqual([3, 5])
})

it('the message menu copies the triple-clicked paragraph, not the whole message', async () => {
  await openGroup()
  await tripleClick(last('m2', 'p'))
  await act(async () => { await userEvent.click(last('m2', 'p'), { button: 'right', position: { x: 6, y: 8 } }) })
  await until('the message menu', () => !!document.querySelector('[data-testid="message-action-menu"]'))
  await act(async () => { await userEvent.click([...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(row => row.textContent?.trim() === 'Copy')!) })
  expect(writeClipboardText).toHaveBeenCalledWith('Second paragraph')
})

it('leaves a text field its own selection', async () => {
  harness = createReactHarness()
  await harness.render(<textarea defaultValue={'one\ntwo'} rows={4} />)
  const field = harness.container.querySelector('textarea')!
  const modify = vi.spyOn(Selection.prototype, 'modify')
  await userEvent.tripleClick(field, { position: { x: 12, y: 10 } })
  expect(field.selectionEnd).toBeGreaterThan(field.selectionStart)
  expect(modify).not.toHaveBeenCalled()
})

it('keeps the words of a row that scrolled out of view while the selection was made upwards', async () => {
  harness = createReactHarness()
  const row = (words: string) => `<div style="content-visibility: auto"><p>${words}</p><span style="user-select: none">8:10</span></div>`
  harness.container.innerHTML = `${row('Top')}<div style="height: 9000px"></div>${row('Out of view')}${row('Next')}`
  const [top, , next] = harness.container.querySelectorAll('p')
  const selection = window.getSelection()!
  selection.setBaseAndExtent(next, 0, top, 0)
  for (let frame = 0; frame < 3; frame++) await new Promise(requestAnimationFrame)
  expect(selection.toString()).toMatch(/^Top\n+Out of view\n+$/)
  top.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
  expect(selection.toString()).toMatch(/^Top\n+Out of view$/)
})
