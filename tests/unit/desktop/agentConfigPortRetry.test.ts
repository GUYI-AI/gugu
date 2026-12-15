// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Review of #5696: a retried credential read asked for the agent-config port again. Ports carry no request id and the host
 * serves the latest connect, so two connects on one channel cannot be told apart: over the WebSocket host bridge (one waiter
 * per channel) the second ask displaced the wait the client was on, and a delivered port then made no credential request.
 * One handshake per channel now: a stalled read's retry reads again on the same handshake (❌ a second connect), and a read
 * reset while it waited sends nothing when the client comes. Driven through the real host bridge client.
 */
const modelCredential = vi.hoisted(() => vi.fn(async () => ({ success: true, data: 'credentialed' })))
const clientsMade = vi.hoisted(() => ({ count: 0 }))

vi.mock('@/lib/connection', () => import('../../support/quietConnection'))
vi.mock('@gugu/session-wire', async (original) => ({
  ...(await original<object>()),
  domPortTransport: () => ({}),
  connect: () => ({}),
  client: () => { clientsMade.count += 1; return { modelCredential } },
}))

import { createSessionHostClient, type SessionHostPipeOpener } from '../../../apps/desktop/src/session/shared/lib/ipc/session-host-client'
import { decodeHostWsMessage, encodeHostWsMessage } from '../../../apps/desktop/src/session/shared/lib/ipc/host-ws-protocol'
import { SESSION_HOST_BRIDGE_KEY } from '@renderer/lib/electron-api'
import { followRendererSession, queryClient, stalledRetry } from '@/lib/replica'
import { harnessModelCredential } from '@renderer/lib/stores/agent-replicas'

const CONNECT = 'agent-config-wire:connect'
const settle = async () => { for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0)) }

let host: ReturnType<typeof createSessionHostClient>
let frames: unknown[] = []
let toPage: Parameters<SessionHostPipeOpener>[0] | null = null
beforeEach(() => {
  queryClient.clear()
  followRendererSession('SIGNED_IN', 'fixture-owner')
  modelCredential.mockClear()
  clientsMade.count = 0
  frames = []
  host = createSessionHostClient(async (handlers) => {
    toPage = handlers
    return { send: (frame: string) => { frames.push(decodeHostWsMessage(frame)) }, close: () => {} }
  }, { deliverPortToPage: (channel, port) => window.postMessage({ kind: channel }, '*', [port]) })
  ;(window as unknown as Record<string, unknown>)[SESSION_HOST_BRIDGE_KEY] = host.api
})
afterEach(() => {
  host.close()
  delete (window as unknown as Record<string, unknown>)[SESSION_HOST_BRIDGE_KEY]
})

const connects = () => frames.filter((frame): frame is { t: 'invoke'; id: number; channel: string } =>
  (frame as { t?: string }).t === 'invoke' && (frame as { channel?: string }).channel === CONNECT)

describe('a stalled credential read retried while its agent-config port has not come', () => {
  it('reads again on the one handshake: one connect, one client, one credential request, and the value', async () => {
    const release = harnessModelCredential.hold(null, 'claude', 'claude-model')
    await settle()
    expect(connects()).toHaveLength(1)

    // The retry a stalled reading offers is the entry's reset; three of them while the connect is held.
    for (let retry = 0; retry < 3; retry += 1) {
      void harnessModelCredential.reset(null, 'claude', 'claude-model')
      await settle()
    }
    expect(connects()).toHaveLength(1)
    expect(stalledRetry(harnessModelCredential.peek(null, 'claude', 'claude-model'))).toBeUndefined()

    // The host delivers the channel's port and answers the connect.
    toPage!.onFrame(encodeHostWsMessage({ t: 'port', channel: 'agent-config-wire:port', port: 7 }))
    toPage!.onFrame(encodeHostWsMessage({ t: 'result', id: connects()[0]!.id, ok: true, value: undefined }))
    await settle()

    expect(clientsMade.count).toBe(1)
    expect(modelCredential).toHaveBeenCalledTimes(1)
    expect(harnessModelCredential.peek(null, 'claude', 'claude-model')).toEqual(expect.objectContaining({ state: 'value', value: 'credentialed' }))
    release()
  })
})
