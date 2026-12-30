// @vitest-environment jsdom
import { act, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { PendingPrompt } from '@gugu/session-chat-ui'
import type { TranscriptTurn } from '@gugu/session-core/acp/client'

const loadChatUi = vi.hoisted(() => vi.fn())
const createContext = vi.hoisted(() => vi.fn<() => { dispose: () => void }>())

vi.mock('@renderer/lib/chat/chat-transcript', () => ({ loadChatUi }))
vi.mock('@renderer/lib/chat/shared-chat-context', () => ({ createSessionChatContext: createContext }))
vi.mock('@renderer/lib/chat/use-session-chat-layout', () => ({ useSessionChatLayout: () => ({}) }))
vi.mock('@renderer/lib/chat/agent-conversation-view', () => ({
  AgentConversationView: ({ state }: { state: { uri: string } }) => <div data-uri={state.uri} />,
}))
vi.mock('@/lib/replica', async () => {
  const { QueryClient } = await import('@tanstack/react-query')
  return { queryClient: new QueryClient() }
})

const { SessionTranscriptView } = await import('@/components/assistant-ui/session-transcript-view.aui')

function createChatState(_context: unknown, { uri }: { uri: string }) {
  const state = {
    uri,
    transcript: {
      history: { seed: vi.fn(), append: vi.fn(), prepend: vi.fn() },
      activeTurn: { set: vi.fn() },
    },
    session: { setPendingPrompt: vi.fn(), setPendingMessages: vi.fn(), setBackgroundTasks: vi.fn(), setCondition: vi.fn() },
    dispose: vi.fn(),
  }
  states.set(uri, state)
  return state
}

const states = new Map<string, ReturnType<typeof createChatState>>()
const chatUi = { createChatState }
const finished: TranscriptTurn = { id: 'finished', seq: 1, initiator: 'user', items: [], outcome: { kind: 'done' } }
const recent: TranscriptTurn = { id: 'recent', seq: 2, initiator: 'agent', items: [] }
const turns = [finished, recent]

let root: Root
let container: HTMLDivElement

beforeEach(() => {
  states.clear()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  loadChatUi.mockReset().mockResolvedValue(chatUi)
  createContext.mockReset().mockImplementation(() => ({ dispose: vi.fn() }))
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

function render(props: Partial<ComponentProps<typeof SessionTranscriptView>> = {}) {
  return act(async () => root.render(<SessionTranscriptView uri="first" turns={turns} {...props} />))
}

it('uses the last unfinished turn as active and applies optimistic inputs on the same update', async () => {
  const pending: PendingPrompt = { id: 'send', text: 'Draft' }
  const pendingMessages = [{ id: 'queue', text: 'Queued' }]
  await render({ pendingPrompt: pending, pendingMessages })
  const state = states.get('first')!
  expect(state.transcript.history.seed).toHaveBeenCalledExactlyOnceWith([finished])
  expect(state.transcript.activeTurn.set).toHaveBeenCalledExactlyOnceWith(recent, 'generating')
  expect(state.session.setPendingPrompt).toHaveBeenCalledExactlyOnceWith(pending)
  expect(state.session.setPendingMessages).toHaveBeenCalledExactlyOnceWith(pendingMessages)

  await render({ pendingPrompt: null, pendingMessages })
  expect(state.transcript.activeTurn.set).toHaveBeenCalledTimes(1)
  expect(state.session.setPendingPrompt).toHaveBeenLastCalledWith(null)
  expect(state.session.setPendingMessages).toHaveBeenCalledTimes(1)
})

it('honours an explicit active turn and treats an explicit null as settled history', async () => {
  await render({ activeTurnId: finished.id })
  const state = states.get('first')!
  expect(state.transcript.history.seed).toHaveBeenCalledExactlyOnceWith([recent])
  expect(state.transcript.activeTurn.set).toHaveBeenLastCalledWith(finished, 'generating')

  await render({ activeTurnId: null })
  expect(state.transcript.history.prepend).toHaveBeenCalledExactlyOnceWith([finished])
  expect(state.transcript.activeTurn.set).toHaveBeenLastCalledWith(null, undefined)
})

it('discards a slow load for an obsolete URI and disposes the next session when leaving it', async () => {
  const pending = Promise.withResolvers<typeof chatUi>()
  const disposeContext = vi.fn()
  loadChatUi.mockReturnValueOnce(pending.promise)
  createContext.mockReturnValueOnce({ dispose: disposeContext })
  await render()
  await render({ uri: 'second' })
  await act(async () => pending.resolve(chatUi))
  expect(states.has('first')).toBe(false)
  expect(container.querySelector('[data-uri="second"]')).not.toBeNull()
  const state = states.get('second')!

  await render({ uri: 'third' })
  expect(state.dispose).toHaveBeenCalledOnce()
  expect(disposeContext).toHaveBeenCalledOnce()
  expect(container.querySelector('[data-uri="third"]')).not.toBeNull()
})
