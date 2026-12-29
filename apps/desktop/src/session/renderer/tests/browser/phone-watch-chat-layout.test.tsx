import { act, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { LocalizationProvider } from '@/i18n'
import { AgentWatchScreen } from '@/components/session-watch/AgentWatchChrome'
import { PhoneWatchWindow } from '@/components/session-watch/PhoneWatchWindow'
import { AgentConversationView } from '@renderer/lib/chat/agent-conversation-view'
import { loadChatUi } from '@renderer/lib/chat/chat-transcript'
import { LiveWindowModel } from '@renderer/features/live-window/model'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@/styles/tokens.css'
import '@/mobile/phone-shell.css'
import '@/components/session-watch/agent-watch.css'
import '@/components/session-watch/phone-conversation.css'

it('keeps the floating picture above the shared composer through header hiding and enlargement', async () => {
  await page.viewport(390, 844)
  const { createChatContext, createChatState } = await loadChatUi()
  const context = createChatContext({ locale: () => 'en-US' })
  const state = createChatState(context)
  const host = document.body.appendChild(document.createElement('div'))
  host.setAttribute('data-phone-shell', '')
  host.style.cssText = 'display:flex;width:390px;height:700px;overflow:hidden'
  const root = createRoot(host)
  const model = new LiveWindowModel('phone')
  const live = { conversationId: 'private', deviceId: 'machine', sessionId: 'task', agentId: 'agent', privateAgentChat: true, shown: true }
  model.activate(live)
  model.observe(live, [{ id: 'web', kind: 'browser', deviceId: 'machine', sessionId: 'task', agentId: 'agent', title: 'Page',
    size: { width: 1280, height: 900 }, status: 'operating' }])
  function View() {
    const snapshot = useSyncExternalStore(model.subscribe, model.getSnapshot)
    return <LocalizationProvider><AgentWatchScreen title="Agent" testId="phone-watch-chat" bodyFill onBack={vi.fn()}>
      <div data-phone-live-conversation style={{ position: 'relative', display: 'flex', flex: 1, minHeight: 0, flexDirection: 'column' }}>
        <PhoneWatchWindow sources={snapshot.sources.map(source => ({ ...source, picture: <div /> }))}
          selectedId={snapshot.source!.id} presentation={snapshot.presentation!} visible={snapshot.visible}
          dispatch={action => model.dispatch(action)} onError={error => { throw error }}>
          <div style={{ position: 'relative', flex: 1, minHeight: 0 }}>
            <AgentConversationView context={context} state={state} composerPlacement="bottom" style={{ position: 'absolute', inset: 0 }}
              composerContent={<div style={{ height: 108 }}><textarea aria-label="Reply" /></div>} />
          </div>
        </PhoneWatchWindow>
      </div>
    </AgentWatchScreen></LocalizationProvider>
  }
  try {
    await act(async () => root.render(<View />))
    const window = () => host.querySelector<HTMLElement>('[data-phone-watch-window]')!
    const composer = () => host.querySelector<HTMLElement>('[data-chat-composer-placement="bottom"]')!
    await until('floating picture clears the measured composer', () => ({ height: composer()?.getBoundingClientRect().height, width: window()?.offsetWidth,
      pictureBottom: window()?.getBoundingClientRect().bottom, composerTop: composer()?.getBoundingClientRect().top }),
      value => (value.height ?? 0) >= 108 && value.width === 160 && value.pictureBottom <= value.composerTop - 15)
    const body = host.querySelector<HTMLElement>('.gg-aw-body')!.getBoundingClientRect()
    const layout = host.querySelector<HTMLElement>('[data-phone-watch-layout]')!.getBoundingClientRect()
    expect(layout.left).toBe(body.left)
    expect(layout.right).toBe(body.right)
    expect(window().getBoundingClientRect().bottom).toBeLessThanOrEqual(composer().getBoundingClientRect().top - 15)
    await act(async () => model.dispatch({ type: 'toggle-window' }))
    expect(window().hidden).toBe(true)
    expect(host.querySelector('[data-phone-watch-handle]')).toBeNull()
    await act(async () => model.dispatch({ type: 'toggle-window' }))
    expect(window().hidden).toBe(false)
    await act(async () => model.dispatch({ type: 'enlarge' }))
    await until('chat flows below the enlarged picture', () => host.querySelector('[data-chat-scroll]')!.getBoundingClientRect().top >= window().getBoundingClientRect().bottom)
    expect(composer().getBoundingClientRect().bottom).toBeLessThanOrEqual(body.bottom)
  } finally {
    await act(async () => root.unmount())
    host.remove(); state.dispose(); context.dispose()
  }
})

it('opens the floating picture at the top right, clear of the title bar and the turn header', async () => {
  await page.viewport(375, 812)
  const { createChatContext, createChatState } = await loadChatUi()
  const context = createChatContext({ locale: () => 'en-US' })
  const state = createChatState(context)
  state.transcript.history.seed([{ id: 't', seq: 1, initiator: 'user', outcome: { kind: 'done' }, items: [
    { kind: 'message', id: 'ask', seq: 0, role: 'user', text: 'Open the login page and fill my saved password.' },
    { kind: 'mcp-tool-call', id: 'open', seq: 1, toolCallId: 'open', title: 'browser_open', server: 'gugu', tool: 'browser_open', status: 'done', rawInput: '{}', rawOutput: 'opened' },
    { kind: 'message', id: 'reply', seq: 2, role: 'assistant', text: 'The fill request is pending; checking its outcome.' },
  ] }])
  const host = document.body.appendChild(document.createElement('div'))
  host.setAttribute('data-phone-shell', '')
  host.style.cssText = 'display:flex;width:375px;height:700px;overflow:hidden'
  const root = createRoot(host)
  const model = new LiveWindowModel('phone')
  const live = { conversationId: 'private', deviceId: 'machine', sessionId: 'task', agentId: 'agent', privateAgentChat: true, shown: true }
  model.activate(live)
  model.observe(live, [{ id: 'web', kind: 'browser', deviceId: 'machine', sessionId: 'task', agentId: 'agent', title: 'Page',
    size: { width: 1280, height: 900 }, status: 'operating' }])
  function View() {
    const snapshot = useSyncExternalStore(model.subscribe, model.getSnapshot)
    return <LocalizationProvider><AgentWatchScreen title="Agent" testId="phone-watch-chat" bodyFill onBack={vi.fn()}
      actions={<button type="button" aria-label="More" style={{ width: 44, height: 44 }} />}>
      <div data-phone-live-conversation style={{ position: 'relative', display: 'flex', flex: 1, minHeight: 0, flexDirection: 'column' }}>
        <PhoneWatchWindow sources={snapshot.sources.map(source => ({ ...source, picture: <div /> }))}
          selectedId={snapshot.source!.id} presentation={snapshot.presentation!} visible={snapshot.visible}
          dispatch={action => model.dispatch(action)} onError={error => { throw error }}>
          <div style={{ position: 'relative', flex: 1, minHeight: 0 }}>
            <AgentConversationView context={context} state={state} composerPlacement="bottom" style={{ position: 'absolute', inset: 0 }}
              composerContent={<div style={{ height: 108 }}><textarea aria-label="Reply" /></div>} />
          </div>
        </PhoneWatchWindow>
      </div>
    </AgentWatchScreen></LocalizationProvider>
  }
  const overlaps = (a: DOMRect, b: DOMRect) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
  try {
    await act(async () => root.render(<View />))
    const window = () => host.querySelector<HTMLElement>('[data-phone-watch-window]')!
    await until('the turn header and the picture mount', () => ({ turn: host.querySelector('[data-item-id="t:process:head"]'), width: window()?.offsetWidth }),
      value => !!value.turn && value.width === 160)
    const picture = window().getBoundingClientRect()
    const titleBar = host.querySelector<HTMLElement>('.gg-aw-body')!.previousElementSibling!.getBoundingClientRect()
    const more = host.querySelector<HTMLElement>('[aria-label="More"]')!.getBoundingClientRect()
    // The header's drawn line (agent name and steps), not its row box, which carries spacing above it.
    const header = document.createRange()
    header.selectNodeContents(host.querySelector<HTMLElement>('[data-item-id="t:process:head"]')!)
    const turn = header.getBoundingClientRect()
    const body = host.querySelector<HTMLElement>('.gg-aw-body')!.getBoundingClientRect()
    expect(picture.top - titleBar.bottom).toBe(16)
    expect(body.right - picture.right).toBe(16)
    expect(overlaps(picture, more)).toBe(false)
    expect(overlaps(picture, turn)).toBe(false)
  } finally {
    await act(async () => root.unmount())
    host.remove(); state.dispose(); context.dispose()
  }
})
