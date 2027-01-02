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

it('sends a page reply through the same gate as the composer: not while stopping, once while one is on its way', async () => {
  await page.viewport(390, 844)
  let arrive = () => {}
  const onSend = vi.fn((_text: string) => new Promise<void>(resolve => { arrive = resolve }))
  harness = createReactHarness()
  harness.container.style.cssText = 'height:800px;width:390px;display:flex;flex-direction:column'
  const show = (stopping: boolean) => renderWithAppProviders(harness!, <SessionConversation timeline={timeline} deviceId="device" sessionId="task" agentName="Agent" sessionRuntime="acp"
    respondingItemId={null} onRespond={vi.fn()} onSend={onSend} agentWorking={false} onStop={vi.fn()} stopping={stopping} onLoadOlder={async () => {}} />, { contacts: {} })
  const pressAndConfirm = async () => {
    await page.frameLocator(page.getByTitle('Rendered page')).getByText('ship').click()
    await until('the reader is asked', () => !!document.querySelector('.gg-md-page-reply'))
    await page.getByRole('button', { name: 'Send', exact: true }).click()
  }

  await show(true)
  await until('the page mounts', () => !!document.querySelector('iframe.gg-md-page'))
  const composer = () => document.querySelector('[contenteditable="true"]')
  await until('the composer mounts', () => !!composer())
  await act(async () => writeComposer(composer(), 'half written'))
  await pressAndConfirm()
  expect(onSend).not.toHaveBeenCalled()

  await show(false)
  await pressAndConfirm()
  await pressAndConfirm()
  expect(onSend).toHaveBeenCalledTimes(1)
  await act(async () => arrive())
  await pressAndConfirm()
  expect(onSend.mock.calls.map(call => call[0])).toEqual(['Ship it', 'Ship it'])
  await act(async () => arrive())
  expect(readComposer(composer())).toBe('half written')
})
