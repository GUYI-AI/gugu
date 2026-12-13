import { describe, expect, it, vi } from 'vitest'
import { createDeviceRpcRequester } from '@gugu/core/cloud/deviceRpcRequester'

describe('recording RPC consent', () => {
  it('does not open a connection if revoked while awaiting account identity', async () => {
    const identity = Promise.withResolvers<string>()
    const openPipe = vi.fn()
    const cancel = new AbortController()
    const requester = createDeviceRpcRequester({ userId: () => identity.promise, openPipe })
    const pending = requester.call('desktop', 'recording-stream.chunk', {}, { timeoutMs: 500, signal: cancel.signal })
    cancel.abort()
    identity.resolve('old-account')
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    expect(openPipe).not.toHaveBeenCalled()
  })

  it('checks consent immediately before sending a queued chunk', async () => {
    const opening = Promise.withResolvers<void>()
    const send = vi.fn()
    let consent = true
    const requester = createDeviceRpcRequester({
      userId: async () => 'owner',
      openPipe: async () => { await opening.promise; return { send, close() {} } },
    })
    const pending = requester.call('desktop', 'recording-stream.chunk', {}, { timeoutMs: 500, beforeSend: async () => consent })
    consent = false
    opening.resolve()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    expect(send).not.toHaveBeenCalled()
  })
})
