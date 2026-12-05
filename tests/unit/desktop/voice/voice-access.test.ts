import { afterEach, expect, it, vi } from 'vitest'
import { chosenVoiceModel, createVoiceAccess, VoiceAccessError, voiceModels, type VoiceAccessInvoke } from '../../../../apps/desktop/src/lib/voice/voice-access'
import { RealtimeTranscription, type VoiceSocket } from '../../../../apps/desktop/src/lib/voice/realtime-transcription'
const model = async () => 'test-transcribe'
const socket = (): VoiceSocket => ({ readyState: 0, onopen: null, onmessage: null, onclose: null, send: vi.fn(), close: vi.fn() })
function issue(body: Record<string, unknown>) {
  return { session_id: body.session_id, model_id: 'test-transcribe', token: 'test-voice-ticket', ws_url: 'wss://gateway.example.test/prefix/v1/realtime?model=test-transcribe', expires_at: new Date(Date.now() + 600000).toISOString(), renew_at: new Date(Date.now() + 300000).toISOString() }
}
afterEach(() => vi.useRealTimers())
it('uses only purpose/session_id (and the model on issue) for issue, renew and revoke, and never puts a token in the URL', async () => {
  vi.useFakeTimers()
  const invoke = vi.fn<VoiceAccessInvoke>(async body => body.action === 'issue' ? issue(body) : body.action === 'renew' ? issue(body) : { revoked: true })
  const ws = socket(), factory = vi.fn(() => ws), access = createVoiceAccess(invoke, model, factory)
  const connection = await access.connect()
  expect(factory).toHaveBeenCalledWith('wss://gateway.example.test/prefix/v1/realtime?model=test-transcribe', ['realtime', 'openai-insecure-api-key.test-voice-ticket'])
  await vi.advanceTimersByTimeAsync(300000)
  connection.release(); await Promise.resolve()
  expect(invoke.mock.calls.map(([body]) => body.action)).toEqual(['issue', 'renew', 'revoke'])
  const ids = invoke.mock.calls.map(([body]) => body.session_id)
  expect(new Set(ids).size).toBe(1)
  for (const [body] of invoke.mock.calls) expect(body).toEqual({ action: body.action, purpose: 'voice_transcription', session_id: ids[0], ...(body.action === 'issue' ? { model_id: 'test-transcribe' } : {}) })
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
  }, model, () => socket())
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
    const access = createVoiceAccess(invoke, model, () => { throw new Error('WebSocket unavailable') })
    await expect(access.connect()).rejects.toBeInstanceOf(VoiceAccessError)
    expect(invoke.mock.calls.map(([body]) => body.action)).toEqual(['issue', 'revoke'])
    access.dispose()
  }
})
it('does not connect when the ticket is spend-blocked or has an unsafe URL', async () => {
  const factory = vi.fn(() => socket())
  for (const extra of [{ spend_blocked: { reason: 'no_credits' } }, { ws_url: 'ws://gateway.example.test/v1/realtime?model=test-transcribe' }, { ws_url: 'wss://gateway.example.test/v1/realtime?model=test-transcribe&token=bad' }]) {
    const access = createVoiceAccess(async body => ({ ...issue(body), ...extra }), model, factory)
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
  const access = createVoiceAccess(invoke, model, () => socket())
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
  const ws = socket(), access = createVoiceAccess(invoke, model, () => ws)
  await access.connect(); await vi.advanceTimersByTimeAsync(300000)
  expect(ws.close).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(5000)
  expect(invoke.mock.calls.map(([body]) => body.action)).toEqual(['issue', 'renew', 'renew'])
  access.dispose()
})
it('stops renewing a ticket the service ended mid-recording and reconnects with a new one, or ends the recording when signed out', async () => {
  vi.useFakeTimers()
  for (const signedOut of [false, true]) {
    let revoked = false
    const invoke = vi.fn<VoiceAccessInvoke>(async body => {
      if (body.action === 'revoke') return { revoked: true }
      if (body.action === 'renew' && revoked) throw new VoiceAccessError('session_ended', true)
      if (body.action === 'issue' && revoked && signedOut) throw new VoiceAccessError('signed_out')
      return issue(body)
    })
    // A live socket: open at once, answers session.update, and reports its own close like a WebSocket does.
    const factory = () => {
      const ws: VoiceSocket = { readyState: 1, onopen: null, onmessage: null, onclose: null, close: vi.fn(() => ws.onclose?.({ code: 1005 } as CloseEvent)),
        send: vi.fn(data => { if (JSON.parse(data).type === 'session.update') ws.onmessage?.({ data: JSON.stringify({ type: 'session.updated' }) } as MessageEvent) }) }
      return ws
    }
    const access = createVoiceAccess(invoke, model, factory), failure = vi.fn()
    const client = new RealtimeTranscription({ connect: () => access.connect(), language: {}, append: vi.fn(), partial: vi.fn(), changed: vi.fn(), failure,
      journal: { save: async () => {}, remove: async () => {}, clear: async () => {} } })
    await client.start()
    revoked = true
    await vi.advanceTimersByTimeAsync(300000 + 60000)
    const actions = invoke.mock.calls.map(([body]) => body.action)
    expect(actions.filter(action => action === 'renew')).toHaveLength(1)
    expect(actions).toEqual(['issue', 'renew', 'revoke', 'issue'])
    expect(invoke.mock.calls[3][0].session_id).not.toBe(invoke.mock.calls[0][0].session_id)
    if (signedOut) expect(failure).toHaveBeenCalledWith('transcription', 'signed_out')
    else expect(failure).not.toHaveBeenCalled()
    client.dispose(); access.dispose()
  }
})

it('issues for the resolved model and refuses a ticket for another one', async () => {
  const run = async (answer: string) => {
    const invoke = vi.fn<VoiceAccessInvoke>(async body => body.action === 'revoke' ? { revoked: true }
      : { ...issue(body), model_id: answer, ws_url: `wss://gateway.example.test/v1/realtime?model=${answer}` })
    const resolve = vi.fn(async () => 'test-chosen'), factory = vi.fn(() => socket()), access = createVoiceAccess(invoke, resolve, factory)
    const connected = await access.connect().catch((error: unknown) => error)
    access.dispose()
    return { connected, issued: invoke.mock.calls.find(([body]) => body.action === 'issue')?.[0], factory, resolve }
  }
  const same = await run('test-chosen')
  expect(same.issued).toMatchObject({ model_id: 'test-chosen' })
  expect(same.connected).toMatchObject({ model: 'test-chosen' })
  const swapped = await run('test-other')
  expect(swapped.connected).toBeInstanceOf(VoiceAccessError)
  expect(swapped.factory).not.toHaveBeenCalled()
  expect(swapped.resolve).toHaveBeenCalledTimes(1)
})
it('reads the offered models and keeps the device choice only while it is offered', async () => {
  const models = [{ id: 'test-recommended', name: 'A', tagline: 'a' }, { id: 'test-chosen', name: 'B', tagline: '' }]
  const offered = await voiceModels(async body => body.action === 'voice_models' ? { models, default: 'test-recommended' } : {})
  expect(offered).toEqual({ models, default: 'test-recommended' })
  expect(chosenVoiceModel('test-chosen', offered)).toBe('test-chosen')
  expect(chosenVoiceModel('test-retired', offered)).toBe('test-recommended')
  expect(chosenVoiceModel('', offered)).toBe('test-recommended')
  await expect(voiceModels(async () => ({ models, default: 'missing' }))).rejects.toBeInstanceOf(VoiceAccessError)
  await expect(voiceModels(async () => ({ models: [], default: '' }))).rejects.toBeInstanceOf(VoiceAccessError)
})
