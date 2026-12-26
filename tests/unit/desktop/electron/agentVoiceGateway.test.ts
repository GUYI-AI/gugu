import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createVoiceCallGateway, openRecognition, synthesize, transcribe, type CallTicket } from '../../../../apps/desktop/electron/agent-voice-call/gateway'

const { fetch, webSocket, invoke, warn, info, serverNow } = vi.hoisted(() => ({ fetch: vi.fn(), webSocket: vi.fn(), invoke: vi.fn(), warn: vi.fn(), info: vi.fn(), serverNow: vi.fn() }))
vi.mock('@gugu/core/shared/serverClock', () => ({ serverNow }))
vi.mock('@gugu/core/shared/egress', () => ({ egress: { fetch, webSocket } }))
vi.mock('@gugu/core', () => ({ requireRuntimeAuth: async () => ({ accessToken: 'login' }) }))
vi.mock('../../../../apps/desktop/electron/lib/logger', () => ({ createLogger: () => ({ warn, info }) }))
vi.mock('../../../../apps/desktop/electron/model-access', () => ({
  invokeVoiceCallTicket: invoke,
  ModelAccessHttpError: class extends Error {
    constructor(message: string, readonly status: number, readonly reason: string | null = null) { super(message) }
  },
}))
const { ModelAccessHttpError } = await import('../../../../apps/desktop/electron/model-access') as unknown as {
  ModelAccessHttpError: new (message: string, status: number, reason: string | null) => Error
}

beforeEach(() => { serverNow.mockImplementation(() => Date.now()) })
afterEach(() => { vi.resetAllMocks(); vi.useRealTimers() })

const ticket = (): CallTicket => ({ sessionId: crypto.randomUUID(), token: 'gma-ticket',
  relayUrl: 'https://relay.example.invalid/base', wsUrl: 'wss://relay.example.invalid/base/v1/voice-call/recognition',
  renewAt: Date.now() + 300_000, expiresAt: Date.now() + 600_000 })
function wav(pcm = Buffer.alloc(3200)) {
  const header = Buffer.alloc(44)
  header.write('RIFF', 0); header.writeUInt32LE(36 + pcm.length, 4); header.write('WAVEfmt ', 8)
  header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22)
  header.writeUInt32LE(16000, 24); header.writeUInt32LE(32000, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34)
  header.write('data', 36); header.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([header, pcm])
}
function sse(...events: [string, object][]) {
  return new Response(events.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join(''),
    { headers: { 'Content-Type': 'text/event-stream' } })
}
const requestId = () => JSON.parse(String(fetch.mock.calls[0][1].body)).request_id as string

it('issues a call ticket, renews it only once past renew_at and revokes it, all by its id', async () => {
  const gateway = createVoiceCallGateway(() => ({}) as never)
  invoke.mockImplementation(async (_auth, body: Record<string, unknown>) => ({
    session_id: body.session_id, token: body.action === 'issue' ? 'gma-ticket' : undefined,
    relay_url: 'https://relay.example.invalid/', ws_url: 'wss://relay.example.invalid/v1/voice-call/recognition',
    renew_at: new Date(Date.now() + (body.action === 'renew' ? 300_000 : -1)).toISOString(),
    expires_at: new Date(Date.now() + 600_000).toISOString(),
  }))
  const held = await gateway.issue(AbortSignal.timeout(1000))
  expect(invoke.mock.calls[0][1]).toEqual({ action: 'issue', session_id: held.sessionId })
  expect(held).toMatchObject({ token: 'gma-ticket', relayUrl: 'https://relay.example.invalid' })
  // Past renew_at a report renews (same token); before it, a report asks the service nothing.
  expect(await gateway.keep(held, AbortSignal.timeout(1000))).toBe(true)
  expect(invoke.mock.calls[1][1]).toEqual({ action: 'renew', session_id: held.sessionId })
  expect(held.token).toBe('gma-ticket')
  expect(await gateway.keep(held, AbortSignal.timeout(1000))).toBe(true)
  expect(invoke).toHaveBeenCalledTimes(2)
  await gateway.revoke(held)
  expect(invoke.mock.calls[2][1]).toEqual({ action: 'revoke', session_id: held.sessionId })
})

it('ends the call when the service ends the ticket, and rides out a failed renewal until it expires', async () => {
  const gateway = createVoiceCallGateway(() => ({}) as never)
  const due = { ...ticket(), renewAt: Date.now() - 1 }
  invoke.mockRejectedValueOnce(new ModelAccessHttpError('refused', 409, 'session_ended'))
  expect(await gateway.keep(due, AbortSignal.timeout(1000))).toBe(false)
  invoke.mockRejectedValueOnce(new Error('offline'))
  expect(await gateway.keep(due, AbortSignal.timeout(1000))).toBe(true)
  invoke.mockRejectedValueOnce(new Error('offline'))
  expect(await gateway.keep({ ...due, expiresAt: Date.now() - 1 }, AbortSignal.timeout(1000))).toBe(false)
})

it('judges renew_at and expiry on the backend clock, not the local one', async () => {
  const gateway = createVoiceCallGateway(() => ({}) as never)
  const held = ticket()
  invoke.mockImplementation(async (_auth, body: Record<string, unknown>) => ({ session_id: body.session_id,
    relay_url: held.relayUrl, ws_url: held.wsUrl, renew_at: new Date(Date.now() + 900_000).toISOString(),
    expires_at: new Date(Date.now() + 1_200_000).toISOString() }))
  // This computer is 6 minutes behind: by the backend's clock the ticket is past renew_at.
  serverNow.mockImplementation(() => Date.now() + 360_000)
  expect(await gateway.keep(held, AbortSignal.timeout(1000))).toBe(true)
  expect(invoke.mock.calls[0][1].action).toBe('renew')
  // Past expiry by the backend's clock, a transient failure ends the call instead of retrying.
  serverNow.mockImplementation(() => Date.now() + 1_300_000)
  invoke.mockRejectedValueOnce(new Error('offline'))
  expect(await gateway.keep(held, AbortSignal.timeout(1000))).toBe(false)
})

it('passes on what the service says about the ordinary call, each time, and never takes a failed question for a no', async () => {
  const gateway = createVoiceCallGateway(() => ({}) as never)
  invoke.mockResolvedValueOnce({ ordinary: { available: false, reason: 'credits_exhausted' } })
  expect(await gateway.offer()).toEqual({ available: false, reason: 'credits_exhausted' })
  invoke.mockResolvedValueOnce({ ordinary: { available: true, reason: null }, realtime: { available: false } })
  expect(await gateway.offer()).toEqual({ available: true, reason: null })
  invoke.mockRejectedValueOnce(new Error('offline'))
  await expect(gateway.offer()).rejects.toThrow('offline')
  await expect(createVoiceCallGateway(() => null).offer()).rejects.toThrow('signed-in')
})

it('transcribes one WAV on the ticket ingress with the ticket and a request id', async () => {
  fetch.mockImplementationOnce(async (_url, init: RequestInit) => Response.json({
    request_id: (init.headers as Record<string, string>)['X-Request-Id'], text: '测试一句。' }))
  const audio = wav()
  expect(await transcribe(ticket(), audio, AbortSignal.timeout(1000))).toBe('测试一句。')
  const [url, init] = fetch.mock.calls[0]
  expect(url).toBe('https://relay.example.invalid/base/v1/voice-call/transcriptions')
  expect(init.headers).toMatchObject({ Authorization: 'Bearer gma-ticket', 'Content-Type': 'audio/wav' })
  expect(Buffer.from(init.body)).toEqual(audio)
  fetch.mockResolvedValueOnce(Response.json({ code: 'credits_exhausted', retryable: false }, { status: 402 }))
  await expect(transcribe(ticket(), audio, AbortSignal.timeout(1000))).rejects.toMatchObject({ code: 'credits_exhausted' })
})

it('plays synthesized audio in order and succeeds only on the matching done', async () => {
  const audio = (seq: number, id: string) => ['audio', { request_id: id, seq, sampleRate: 24000, pcmBase64: Buffer.alloc(4, seq + 1).toString('base64') }] as [string, object]
  const chunks: Buffer[] = []
  fetch.mockImplementationOnce(async (_url, init: RequestInit) => {
    const id = JSON.parse(String(init.body)).request_id
    return sse(audio(0, id), audio(1, id), ['done', { request_id: id, seq: 2 }])
  })
  await synthesize(ticket(), '你好', 'vivi', -25, 1 << 20, AbortSignal.timeout(1000), pcm => { chunks.push(pcm) })
  expect(JSON.parse(String(fetch.mock.calls[0][1].body))).toEqual({ request_id: requestId(), text: '你好', voice: 'vivi', speed: -25 })
  expect(chunks).toEqual([Buffer.alloc(4, 1), Buffer.alloc(4, 2)])
  // How long each part took, and never what was said.
  const ms = expect.any(Number)
  expect(info.mock.calls.map(call => call[0])).toEqual([
    { requestId: requestId(), at: ms, characters: 2, acceptedMs: ms, firstAudioMs: ms, doneMs: ms }])

  for (const ending of [
    (id: string) => sse(audio(0, id)),
    (id: string) => sse(audio(0, id), ['error', { request_id: id, seq: 1, code: 'upstream_unavailable' }]),
    (id: string) => sse(audio(1, id), ['done', { request_id: id, seq: 2 }]),
  ]) {
    fetch.mockReset()
    fetch.mockImplementationOnce(async (_url, init: RequestInit) => ending(JSON.parse(String(init.body)).request_id))
    await expect(synthesize(ticket(), '你好', 'default', 0, 1 << 20, AbortSignal.timeout(1000), () => {}))
      .rejects.toMatchObject({ code: expect.stringMatching(/stream_interrupted|upstream_unavailable/) })
  }
  expect(info).toHaveBeenCalledOnce()
})

class Socket extends EventTarget {
  OPEN = 1
  readyState = 1
  bufferedAmount = 0
  sent: unknown[] = []
  send = vi.fn((data: unknown) => { this.sent.push(data) })
  close = vi.fn()
  event(data: object) { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(data) })) }
}

it('streams a sentence on the ingress socket and commits it only on done', async () => {
  const ws = new Socket()
  webSocket.mockReturnValue(ws)
  const disposed = vi.fn()
  const stream = openRecognition(ticket(), disposed)
  expect(webSocket).toHaveBeenCalledWith('wss://relay.example.invalid/base/v1/voice-call/recognition',
    { protocols: ['realtime', 'openai-insecure-api-key.gma-ticket'] })
  ws.dispatchEvent(new Event('open'))
  const start = JSON.parse(String(ws.sent[0]))
  expect(start).toEqual({ type: 'start', request_id: expect.any(String), sampleRate: 16000 })
  await stream.send(new Uint8Array(640), false)
  const result = stream.send(new Uint8Array(640), true)
  await Promise.resolve()
  expect(ws.sent.slice(1).map(data => typeof data === 'string' ? JSON.parse(data).type : 'pcm')).toEqual(['pcm', 'pcm', 'finish'])
  const id = start.request_id
  ws.event({ type: 'partial', request_id: id, seq: 0, text: '测' })
  ws.event({ type: 'final', request_id: id, seq: 1, text: '测试。' })
  expect(disposed).not.toHaveBeenCalled()
  ws.event({ type: 'done', request_id: id, seq: 2 })
  expect(await result).toEqual({ text: '测试。' })
  expect(disposed).toHaveBeenCalledOnce()
})

it('fails a streamed sentence on an error, a gap or a dropped socket', async () => {
  for (const fail of [
    (ws: Socket, id: string) => ws.event({ type: 'error', request_id: id, seq: 0, code: 'timeout' }),
    (ws: Socket, id: string) => ws.event({ type: 'final', request_id: id, seq: 1, text: '跳号' }),
    (ws: Socket) => ws.dispatchEvent(new Event('close')),
  ]) {
    const ws = new Socket()
    webSocket.mockReturnValue(ws)
    const stream = openRecognition(ticket(), () => {})
    ws.dispatchEvent(new Event('open'))
    const result = stream.send(new Uint8Array(640), true)
    await Promise.resolve()
    fail(ws, JSON.parse(String(ws.sent[0])).request_id)
    await expect(result).rejects.toThrow('interrupted')
  }
})
