// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Review of #5696 at 9e977fee: a stalled credential read's retry dropped only the cached client, so every retry left
 * another window listener waiting for the agent-config port, and one late port built a client and sent a credential
 * request per retry. A retry now asks main for the port again on the one wait already listening, and a read that was reset
 * while it waited asks nothing when the client comes.
 */
const requestWirePort = vi.hoisted(() => vi.fn(async () => {}))
const modelCredential = vi.hoisted(() => vi.fn(async () => ({ success: true, data: 'credentialed' })))
const clientsMade = vi.hoisted(() => ({ count: 0 }))

vi.mock('@/lib/connection', () => import('../../support/quietConnection'))
vi.mock('@renderer/lib/electron-api', () => ({ electronApi: () => ({ requestWirePort }) }))
vi.mock('@gugu/session-wire', async (original) => ({
  ...(await original<object>()),
  domPortTransport: () => ({}),
  connect: () => ({}),
  client: () => { clientsMade.count += 1; return { modelCredential } },
}))

import { followRendererSession, queryClient } from '@/lib/replica'
import { harnessModelCredential } from '@renderer/lib/stores/agent-replicas'

const PORT_CHANNEL = 'agent-config-wire:port'
const settle = async () => { for (let i = 0; i < 5; i += 1) await Promise.resolve(); await new Promise((resolve) => setTimeout(resolve, 0)) }

let listeners = 0
const add = window.addEventListener.bind(window)
const remove = window.removeEventListener.bind(window)
beforeEach(() => {
  queryClient.clear()
  followRendererSession('SIGNED_IN', 'fixture-owner')
  listeners = 0
  requestWirePort.mockClear()
  modelCredential.mockClear()
  clientsMade.count = 0
  vi.spyOn(window, 'addEventListener').mockImplementation((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => {
    if (type === 'message') listeners += 1
    add(type, listener, options)
  })
  vi.spyOn(window, 'removeEventListener').mockImplementation((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | EventListenerOptions) => {
    if (type === 'message') listeners -= 1
    remove(type, listener, options)
  })
})
afterEach(() => { vi.restoreAllMocks() })

describe('a stalled credential read retried while the agent-config port has not come', () => {
  it('asks for the port again on one wait, and a late port makes one client and one credential request', async () => {
    const release = harnessModelCredential.hold(null, 'claude', 'claude-model')
    await settle()
    expect(requestWirePort).toHaveBeenCalledTimes(1)
    expect(listeners).toBe(1)

    for (let retry = 0; retry < 4; retry += 1) {
      void harnessModelCredential.reset(null, 'claude', 'claude-model')
      await settle()
    }
    expect(requestWirePort).toHaveBeenCalledTimes(5)
    expect(listeners).toBe(1)

    window.dispatchEvent(new MessageEvent('message', { data: { kind: PORT_CHANNEL } }))
    await settle()
    expect(listeners).toBe(0)
    expect(clientsMade.count).toBe(1)
    expect(modelCredential).toHaveBeenCalledTimes(1)
    expect(harnessModelCredential.peek(null, 'claude', 'claude-model')).toEqual(expect.objectContaining({ state: 'value', value: 'credentialed' }))
    release()
  })
})
