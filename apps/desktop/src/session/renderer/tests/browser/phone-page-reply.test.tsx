import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { SessionConversation } from '@/components/session-watch/SessionConversation'
import { emptyAgentWatchTimeline, type AgentWatchTimeline } from '@/components/session-watch/agent-watch-store'
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { readComposer, writeComposer } from '../../../../../../../tests/support/composerEditor'
import { until } from '../../../../../../../tests/support/awaitCondition'
import { state, changed, EMPTY } from '@/lib/outbox/kinds/sessionInput'
import { publishRendererSession } from '@/lib/sessionPublication'
import '@/styles/tokens.css'
import '@renderer/index.css'

vi.mock('@/components/session-watch/sessionpage-rpc', async original => ({
  ...(await original<object>()), fetchSessionOptions: vi.fn(() => new Promise(() => {})), fetchBackgroundTasks: vi.fn(async () => []),
}))
vi.mock('@/components/session-watch/useSessionLifeView', () => ({ useSessionLifeView: () => ({ view: null, error: null, current: () => null }) }))

let harness: ReturnType<typeof createReactHarness> | null = null
afterEach(() => {
  harness?.cleanup(); harness = null
  const own = state()
  own.accountId = null; own.rows = EMPTY; own.valid = () => false; changed()
})

const pageOf = (words: string): AgentWatchTimeline => ({ ...emptyAgentWatchTimeline(), turns: [{ id: words + ':turn:s0', seq: 0, initiator: 'user', startedAt: 1, endedAt: 2, items: [
  { kind: 'message', role: 'assistant', id: words + ':answer', seq: 0, text: '```html-render\n<button onclick="gugu.reply(\'' + words + '\')">' + words + '</button>\n```' },
] }] })

it('sends a page button once a click, into the session it is drawn in, as the send button would', async () => {
  await page.viewport(390, 844)
  publishRendererSession('SIGNED_IN', { user: { id: 'owner' } } as never)
  const own = state()
  own.accountId = 'owner'; own.rows = EMPTY; own.valid = () => true; changed()
  // Past the quiet time a page keeps after a send.
  const now = performance.now.bind(performance)
  let waited = 0
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => now() + waited)
  let arrive = () => {}
  const held = (_text: string) => new Promise<void>(resolve => { arrive = resolve })
  const first = vi.fn(held)
  const second = vi.fn(held)
  harness = createReactHarness()
  harness.container.style.cssText = 'height:800px;width:390px;display:flex;flex-direction:column'
  const show = (sessionId: string, words: string, onSend: typeof first, stopping = false) => renderWithAppProviders(harness!,
    <SessionConversation timeline={pageOf(words)} deviceId="device" sessionId={sessionId} agentName="Agent" sessionRuntime="acp"
      respondingItemId={null} onRespond={vi.fn()} onSend={onSend} agentWorking={false} onStop={vi.fn()} stopping={stopping} onLoadOlder={async () => {}} />, { contacts: {} })
  const press = async (words: string, later = 6000) => {
    waited += later
    await page.frameLocator(page.getByTitle('Rendered page')).getByText(words).click()
  }
  const settle = () => act(() => new Promise<void>(resolve => setTimeout(resolve, 200)))
  const composer = () => document.querySelector('[contenteditable="true"]')

  await show('one', 'Ship', first, true)
  await until('the page and composer mount', () => !!document.querySelector('iframe.gg-md-page') && !!composer())
  await act(async () => writeComposer(composer(), 'half written'))
  await settle()
  expect(first).not.toHaveBeenCalled() // nothing without a click
  await press('Ship')
  await settle()
  expect(first).not.toHaveBeenCalled() // stopping, as the send button

  await show('one', 'Ship', first)
  await press('Ship', 0) // a refused click does not use up the page's quiet time
  await until('it goes', () => first.mock.calls.length === 1)
  await press('Ship') // one send on its way: as the send button
  await settle()
  expect(first.mock.calls.map(call => call[0])).toEqual(['Ship'])
  await act(async () => arrive())
  expect(readComposer(composer())).toBe('half written')

  await show('two', 'Other', second)
  await until('the other page is drawn', () => document.querySelector('iframe.gg-md-page')?.getAttribute('srcdoc')?.includes('Other') === true)
  second.mockRejectedValueOnce(new Error('the host is gone'))
  await press('Other')
  await until('a failed send comes back', () => readComposer(composer()).includes('Other'))
  expect(second.mock.calls.map(call => call[0])).toEqual(['Other'])
  expect(first).toHaveBeenCalledTimes(1)
  clock.mockRestore()
})
