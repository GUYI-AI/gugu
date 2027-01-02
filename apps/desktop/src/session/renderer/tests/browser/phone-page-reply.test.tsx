import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { SessionConversation } from '@/components/session-watch/SessionConversation'
import { emptyAgentWatchTimeline, type AgentWatchTimeline } from '@/components/session-watch/agent-watch-store'
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { readComposer, writeComposer } from '../../../../../../../tests/support/composerEditor'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@/styles/tokens.css'
import '@renderer/index.css'

vi.mock('@/components/session-watch/sessionpage-rpc', async original => ({
  ...(await original<object>()), fetchSessionOptions: vi.fn(() => new Promise(() => {})), fetchBackgroundTasks: vi.fn(async () => []),
}))
vi.mock('@/components/session-watch/useSessionLifeView', () => ({ useSessionLifeView: () => ({ view: null, error: null, current: () => null }) }))

let harness: ReturnType<typeof createReactHarness> | null = null
afterEach(() => { harness?.cleanup(); harness = null })

const timeline: AgentWatchTimeline = { ...emptyAgentWatchTimeline(), turns: [{ id: 'task:turn:s0', seq: 0, initiator: 'user', startedAt: 1, endedAt: 2, items: [
  { kind: 'message', role: 'assistant', id: 'answer', seq: 0, text: '```html-render\n<button onclick="gugu.reply(\'Ship it\')">ship</button>\n```' },
] }] }

it('sends a page button at once, and keeps in the composer what cannot go now or did not arrive', async () => {
  await page.viewport(390, 844)
  let arrive = () => {}
  const onSend = vi.fn((_text: string) => new Promise<void>(resolve => { arrive = resolve }))
  harness = createReactHarness()
  harness.container.style.cssText = 'height:800px;width:390px;display:flex;flex-direction:column'
  const show = (stopping: boolean) => renderWithAppProviders(harness!, <SessionConversation timeline={timeline} deviceId="device" sessionId="task" agentName="Agent" sessionRuntime="acp"
    respondingItemId={null} onRespond={vi.fn()} onSend={onSend} agentWorking={false} onStop={vi.fn()} stopping={stopping} onLoadOlder={async () => {}} />, { contacts: {} })
  const press = () => page.frameLocator(page.getByTitle('Rendered page')).getByText('ship').click()
  const composer = () => document.querySelector('[contenteditable="true"]')

  await show(true)
  await until('the page and composer mount', () => !!document.querySelector('iframe.gg-md-page') && !!composer())
  await act(async () => writeComposer(composer(), 'half written'))
  // Stopping: nothing leaves, and the words join the draft.
  await press()
  await until('the words wait in the composer', () => readComposer(composer()).includes('Ship it'))
  expect(readComposer(composer())).toContain('half written')
  expect(onSend).not.toHaveBeenCalled()

  await show(false)
  await act(async () => writeComposer(composer(), 'half written'))
  const now = performance.now.bind(performance)
  const later = vi.spyOn(performance, 'now').mockImplementation(() => now() + 6000)
  await press()
  await until('it goes', () => onSend.mock.calls.length === 1)
  expect(onSend.mock.calls[0]![0]).toBe('Ship it')
  await act(async () => arrive())
  expect(readComposer(composer())).toBe('half written')

  later.mockImplementation(() => now() + 12000)
  onSend.mockRejectedValueOnce(new Error('the host is gone'))
  await press()
  await until('a failed send comes back', () => readComposer(composer()).includes('Ship it'))
  later.mockRestore()
})
