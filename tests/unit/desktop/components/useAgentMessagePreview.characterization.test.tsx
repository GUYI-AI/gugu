// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act } from 'react'
import { useAgentMessagePreview } from '@/hooks/useAgentMessagePreview'
import { createReactHarness } from '../../../support/testHarness'

const preview = vi.hoisted(() => ({
  receive: (_message: { payload?: unknown }) => {}, rpc: vi.fn(), unsubscribe: vi.fn(),
}))
vi.mock('@/lib/supabase', () => ({ dataClient: {
  schema: () => ({ rpc: preview.rpc }),
  channel: () => ({ on: (_type: string, _filter: unknown, receive: typeof preview.receive) => {
    preview.receive = receive
    return {}
  } }),
} }))
vi.mock('@/lib/agentPresenceStore', () => ({ getAgentPresenceSnapshot: () => undefined }))
vi.mock('@/lib/realtimeChannel', () => ({
  subscribeAuthenticatedRealtimeChannel: (create: () => unknown, _name: string, options: { onSubscribed: () => void }) => {
    const channel = create()
    options.onSubscribed()
    return channel
  },
  unsubscribeAuthenticatedRealtimeChannel: preview.unsubscribe,
}))

function View({ enabled = true }: { enabled?: boolean }) {
  const state = useAgentMessagePreview('chat', 'agent', enabled)
  return <output>{state.status === 'live' ? `${state.preview.epoch}/${state.preview.rev}` : state.status}</output>
}

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => {
  harness = createReactHarness()
  preview.rpc.mockReset().mockResolvedValue({ error: null })
  preview.unsubscribe.mockClear()
})
afterEach(async () => {
  harness.cleanup()
  await Promise.resolve()
})

const send = (epoch: string, rev: number, chatId = 'chat') => act(async () => {
  preview.receive({ payload: { chatId, agentId: 'agent', rev, epoch, entries: [] } })
})

it('keeps the current subject and revision, then accepts the host’s new epoch', async () => {
  await harness.render(<View />)
  await send('other', 9, 'unrelated-chat')
  expect(harness.container.textContent).toBe('connecting')
  await send('current', 3)
  await send('current', 2)
  expect(harness.container.textContent).toBe('current/3')
  await send('restarted', 1)
  expect(harness.container.textContent).toBe('restarted/1')
})

it('queues unsubscribe behind an unfinished subscribe for the same lease', async () => {
  const subscribe = Promise.withResolvers<{ error: null }>()
  preview.rpc.mockReturnValueOnce(subscribe.promise)
  await harness.render(<View />)
  await harness.render(<View enabled={false} />)
  expect(harness.container.textContent).toBe('idle')
  expect(preview.unsubscribe).toHaveBeenCalledOnce()
  expect(preview.rpc).toHaveBeenCalledOnce()

  await act(async () => { subscribe.resolve({ error: null }) })
  const subscription = preview.rpc.mock.calls[0][1]
  expect(preview.rpc).toHaveBeenNthCalledWith(1, 'message_preview_subscribe', subscription)
  expect(preview.rpc).toHaveBeenNthCalledWith(2, 'message_preview_unsubscribe', subscription)
})
