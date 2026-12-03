import { afterEach, expect, it, vi } from 'vitest'
import { createVoiceAccess, VoiceAccessError, type VoiceAccessInvoke } from '../../../../apps/desktop/src/lib/voice/voice-access'
import type { VoiceSocket } from '../../../../apps/desktop/src/lib/voice/realtime-transcription'
const socket = (): VoiceSocket => ({ readyState: 0, onopen: null, onmessage: null, onclose: null, send: vi.fn(), close: vi.fn() })
function issue(body: Record<string, unknown>) {
  return { session_id: body.session_id, model_id: 'gpt-4o-transcribe', token: 'test-voice-ticket', ws_url: 'wss://gateway.example.test/prefix/v1/realtime?model=gpt-4o-transcribe', expires_at: new Date(Date.now() + 600000).toISOString(), renew_at: new Date(Date.now() + 300000).toISOString() }
}
afterEach(() => vi.useRealTimers())
it('uses only purpose/session_id for issue, renew and revoke, and never puts a token in the URL', async () => {
  vi.useFakeTimers()
  const invoke = vi.fn<VoiceAccessInvoke>(async body => body.action === 'issue' ? issue(body) : body.action === 'renew' ? issue(body) : { revoked: true })
  const ws = socket(), factory = vi.fn(() => ws), access = createVoiceAccess(invoke, factory)
  const connection = await access.connect()
  expect(factory).toHaveBeenCalledWith('wss://gateway.example.test/prefix/v1/realtime?model=gpt-4o-transcribe', ['realtime', 'openai-insecure-api-key.test-voice-ticket'])
  await vi.advanceTimersByTimeAsync(300000)
  connection.release(); await Promise.resolve()
  expect(invoke.mock.calls.map(([body]) => body.action)).toEqual(['issue', 'renew', 'revoke'])
  const ids = invoke.mock.calls.map(([body]) => body.session_id)
  expect(new Set(ids).size).toBe(1)
  for (const [body] of invoke.mock.calls) expect(Object.keys(body).sort()).toEqual(['action', 'purpose', 'session_id'])
  access.dispose(); expect(invoke).toHaveBeenCalledTimes(3)
})
it('retries a lost issue response with the same UUID and closes a ticket that arrives after cancellation', async () => {
  const requests: Record<string, unknown>[] = []
  let resolve: ((value: Record<string, unknown>) => void) | undefined
  const access = createVoiceAccess(async body => {
    requests.push(body)
    if (body.action === 'revoke') return { revoked: true }
    if (requests.length === 1) throw new VoiceAccessError('gateway_unreachable', true)
    return new Promise(done => { resolve = done })
  }, () => socket())
  await expect(access.connect()).rejects.toMatchObject({ retryable: true })
  const pending = access.connect()
  access.dispose(); resolve!(issue(requests[1]))
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  expect(requests[0].session_id).toBe(requests[1].session_id)
  expect(requests[2]).toMatchObject({ action: 'revoke', session_id: requests[0].session_id })
})
it('revokes an issued ticket if validation or WebSocket creation fails', async () => {
  for (const unsafe of [true, false]) {
    const invoke = vi.fn<VoiceAccessInvoke>(async body => body.action === 'revoke' ? { revoked: true } : { ...issue(body), ...(unsafe ? { ws_url: 'ws://unsafe.test/v1/realtime' } : {}) })
    const access = createVoiceAccess(invoke, () => { throw new Error('WebSocket unavailable') })
    await expect(access.connect()).rejects.toBeInstanceOf(VoiceAccessError)
    expect(invoke.mock.calls.map(([body]) => body.action)).toEqual(['issue', 'revoke'])
    access.dispose()
  }
})
it('does not connect when the ticket is spend-blocked or has an unsafe URL', async () => {
  const factory = vi.fn(() => socket())
  for (const extra of [{ spend_blocked: { reason: 'no_credits' } }, { ws_url: 'ws://gateway.example.test/v1/realtime?model=gpt-4o-transcribe' }, { ws_url: 'wss://gateway.example.test/v1/realtime?model=gpt-4o-transcribe&token=bad' }]) {
    const access = createVoiceAccess(async body => ({ ...issue(body), ...extra }), factory)
    await expect(access.connect()).rejects.toBeInstanceOf(VoiceAccessError)
    access.dispose()
  }
  expect(factory).not.toHaveBeenCalled()
})
it('releases the request UUID on cancel even when its issue response was lost', async () => {
  const invoke = vi.fn<VoiceAccessInvoke>(async body => {
    if (body.action === 'issue') throw new VoiceAccessError('gateway_unreachable', true)
    return { revoked: true }
  })
  const access = createVoiceAccess(invoke, () => socket())
  await expect(access.connect()).rejects.toMatchObject({ retryable: true })
  access.dispose()
  expect(invoke.mock.calls.map(([body]) => body.action)).toEqual(['issue', 'revoke'])
  expect(invoke.mock.calls[0][0].session_id).toBe(invoke.mock.calls[1][0].session_id)
})
it('keeps a valid ticket and connection through a temporary renewal failure', async () => {
  vi.useFakeTimers()
  let renewals = 0
  const invoke = vi.fn<VoiceAccessInvoke>(async body => {
    if (body.action === 'renew' && ++renewals === 1) throw new VoiceAccessError('gateway_busy', true)
    return body.action === 'revoke' ? { revoked: true } : issue(body)
  })
  const ws = socket(), access = createVoiceAccess(invoke, () => ws)
  await access.connect(); await vi.advanceTimersByTimeAsync(300000)
  expect(ws.close).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(5000)
  expect(invoke.mock.calls.map(([body]) => body.action)).toEqual(['issue', 'renew', 'renew'])
  access.dispose()
})
