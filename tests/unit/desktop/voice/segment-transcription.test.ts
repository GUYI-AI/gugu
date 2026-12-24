import { afterEach, expect, it, vi } from 'vitest'
import { BYTES_PER_SECOND, segmentTranscriber } from '../../../../apps/desktop/src/lib/voice/segment-transcription'
import type { TranscriptionLanguage } from '../../../../apps/desktop/src/lib/voice/voice-language'

const setup = ({ blocked = false, language = {} as TranscriptionLanguage } = {}) => {
  const invoke = vi.fn(async (body: Record<string, unknown>) => ({
    session_id: body.session_id, relay_url: 'https://relay.example.test/', token: `fixture-${invoke.mock.calls.length}`,
    callable_routes: { '/v1/audio/transcriptions': ['gpt-transcribe'] }, spend_blocked: blocked,
    renew_at: new Date(Date.now() + 300_000).toISOString(),
  }))
  const request = vi.fn(async (_url: string, _options: RequestInit) => Response.json({ text: '完整' }))
  vi.stubGlobal('fetch', request)
  const recording = new AbortController()
  const actions = () => invoke.mock.calls.map(([body]) => body.action)
  return { invoke, request, recording, actions, ...segmentTranscriber('fixture', language, invoke) }
}
const second = () => new Uint8Array(BYTES_PER_SECOND).fill(34)
const body = (request: ReturnType<typeof setup>['request'], call = 0) => request.mock.calls[call][1].body as FormData
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

it('sends one segment as a WAV with the languages and the words before it', async () => {
  const { request, recording, transcribe } = setup({ language: { languages: ['zh', 'en'] } })
  expect(await transcribe([second(), second()], '上一段。', recording.signal)).toBe('完整')
  const [url, init] = request.mock.calls[0]
  expect(url).toBe('https://relay.example.test/v1/audio/transcriptions')
  expect(init.redirect).toBe('error')
  expect(body(request).get('model')).toBe('gpt-transcribe')
  expect(body(request).getAll('languages[]')).toEqual(['zh', 'en'])
  expect(body(request).get('prompt')).toBe('Previous text: 上一段。')
  const bytes = Buffer.from(await (body(request).get('file') as File).arrayBuffer())
  expect(bytes.readUInt32LE(24)).toBe(24000)
  expect(bytes.readUInt32LE(40)).toBe(2 * BYTES_PER_SECOND)
  expect(bytes.subarray(44).equals(Buffer.alloc(2 * BYTES_PER_SECOND, 34))).toBe(true)
})
it('sends no language or prompt when there is none', async () => {
  const { request, recording, transcribe } = setup()
  await transcribe([second()], '', recording.signal)
  expect([...body(request).keys()]).toEqual(['file', 'model', 'response_format'])
})
it('uses one ticket for the recording and revokes it when the recording ends', async () => {
  const { invoke, recording, actions, transcribe } = setup()
  await Promise.all([transcribe([second()], '', recording.signal), transcribe([second()], '', recording.signal)])
  await transcribe([second()], '', recording.signal)
  expect(actions()).toEqual(['issue'])
  expect(invoke.mock.calls[0][0]).toMatchObject({ purpose: 'account_tools' })
  recording.abort()
  expect(invoke.mock.calls[1][0]).toEqual({ ...invoke.mock.calls[0][0], action: 'revoke' })
})
it('takes a new ticket in a recording that outlasts the first, and after a retry', async () => {
  vi.useFakeTimers()
  const { request, recording, actions, transcribe } = setup()
  await transcribe([second()], '', recording.signal)
  vi.advanceTimersByTime(300_000)
  await transcribe([second()], '', recording.signal)
  expect(actions()).toEqual(['issue', 'issue'])
  recording.abort()
  expect(actions()).toEqual(['issue', 'issue', 'revoke', 'revoke'])
  await transcribe([second()], '', new AbortController().signal)
  expect(request.mock.calls.map(([, { headers }]) => (headers as Record<string, string>).Authorization))
    .toEqual(['Bearer fixture-1', 'Bearer fixture-2', 'Bearer fixture-5'])
})
it('never uploads when spending is blocked, and asks again next time', async () => {
  const { request, recording, actions, transcribe } = setup({ blocked: true })
  await expect(transcribe([second()], '', recording.signal)).rejects.toThrow()
  await expect(transcribe([second()], '', recording.signal)).rejects.toThrow()
  expect(request).not.toHaveBeenCalled()
  recording.abort()
  expect(actions()).toEqual(['issue', 'issue', 'revoke', 'revoke'])
})
it('gets the ticket before the first upload, and tells why the account has none', async () => {
  const { invoke, recording, actions, open, transcribe } = setup()
  await open(recording.signal); await transcribe([second()], '', recording.signal)
  expect(actions()).toEqual(['issue'])
  for (const [answer, reason] of [
    [{ spend_blocked: { reason: 'credits_exhausted' } }, 'credits_exhausted'], [{ spend_blocked: { reason: 'no_credits' } }, 'no_credits'],
    [{ callable_routes: {} }, 'model_unavailable'],
  ] as const) {
    const refused = segmentTranscriber('fixture', {}, async body => ({ ...await invoke(body), ...answer }))
    await expect(refused.open(recording.signal)).rejects.toMatchObject({ reason, retryable: false })
  }
})
it('gives up on an upload after 15 seconds, and at once when the recording ends', async () => {
  vi.useFakeTimers()
  const { request, recording, transcribe } = setup()
  request.mockImplementation((_url, { signal }) => new Promise((_resolve, reject) => {
    signal!.addEventListener('abort', () => reject(signal!.reason))
  }))
  const slow = vi.fn(), ended = vi.fn()
  transcribe([second()], '', recording.signal).catch(slow)
  await vi.advanceTimersByTimeAsync(14_999)
  expect(slow).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(slow).toHaveBeenCalledOnce()
  transcribe([second()], '', recording.signal).catch(ended)
  await vi.advanceTimersByTimeAsync(1)
  recording.abort()
  await vi.advanceTimersByTimeAsync(0)
  expect(ended).toHaveBeenCalledOnce()
})
it('rejects a failed response', async () => {
  const { request, recording, transcribe } = setup()
  request.mockResolvedValueOnce(new Response(null, { status: 503 }))
  await expect(transcribe([second()], '', recording.signal)).rejects.toThrow()
  expect(await transcribe([second()], '', recording.signal)).toBe('完整')
})
it('opens the connection at the start of a recording only after an idle minute, and never waits for it', async () => {
  vi.resetModules()
  vi.useFakeTimers()
  const { segmentTranscriber: fresh, WARM_AFTER_IDLE_MS, WARM_UP_FORMAT } = await import('../../../../apps/desktop/src/lib/voice/segment-transcription')
  const invoke = vi.fn(async (body: Record<string, unknown>) => ({
    session_id: body.session_id, relay_url: 'https://relay.example.test/', token: 'fixture',
    callable_routes: { '/v1/audio/transcriptions': ['gpt-transcribe'] }, renew_at: new Date(Date.now() + 300_000).toISOString(),
  }))
  const request = vi.fn((_url: string, _options: RequestInit) => new Promise<Response>(() => {}))
  vi.stubGlobal('fetch', request)
  const record = async () => { const recording = new AbortController(); await fresh('fixture', {}, invoke).open(recording.signal); recording.abort() }
  await record()
  expect(request).toHaveBeenCalledOnce()
  const [url, init] = request.mock.calls[0]
  expect(url).toBe('https://relay.example.test/v1/audio/transcriptions')
  expect((init.body as FormData).get('response_format')).toBe(WARM_UP_FORMAT)
  expect((init.body as FormData).get('model')).toBe('gpt-transcribe')
  expect(((init.body as FormData).get('file') as File).size).toBe(44)
  expect(init.signal!.aborted).toBe(true)
  vi.advanceTimersByTime(WARM_AFTER_IDLE_MS - 1)
  await record()
  expect(request).toHaveBeenCalledOnce()
  vi.advanceTimersByTime(WARM_AFTER_IDLE_MS)
  await record()
  expect(request).toHaveBeenCalledTimes(2)
})
it.each([59, 60, 75, 89, 120])('uploads the first segment over an open connection after %i idle seconds', async idle => {
  // The gateway closes a connection idle for 90 seconds, and the longest first segment is uploaded 20 seconds in.
  vi.resetModules()
  vi.useFakeTimers()
  const { segmentTranscriber: fresh } = await import('../../../../apps/desktop/src/lib/voice/segment-transcription')
  const used: number[] = []
  vi.stubGlobal('fetch', async () => { used.push(Date.now()); return Response.json({ text: '完整' }) })
  const invoke = async (body: Record<string, unknown>) => ({
    session_id: body.session_id, relay_url: 'https://relay.example.test/', token: 'fixture',
    callable_routes: { '/v1/audio/transcriptions': ['gpt-transcribe'] }, renew_at: new Date(Date.now() + 300_000).toISOString(),
  })
  const record = async () => {
    const recording = new AbortController()
    const transcriber = fresh('fixture', {}, invoke)
    await transcriber.open(recording.signal)
    vi.advanceTimersByTime(20_000)
    await transcriber.transcribe([second()], '', recording.signal)
    recording.abort()
  }
  await record()
  vi.advanceTimersByTime(idle * 1000)
  await record()
  expect(used.at(-1)! - used.at(-2)!).toBeLessThan(90_000)
})
it.each([
  ['offline', async () => { throw new TypeError('offline') }],
  ['refused', async () => new Response('{"error":{}}', { status: 400 })],
  ['unreadable', async () => ({ body: { cancel: async () => { throw new Error('gone') } } }) as unknown as Response],
])('starts the recording and transcribes as usual when the warm-up is %s, and never retries it', async (_case, warmUp) => {
  vi.resetModules()
  const { segmentTranscriber: fresh } = await import('../../../../apps/desktop/src/lib/voice/segment-transcription')
  const unhandled = vi.fn()
  process.on('unhandledRejection', unhandled)
  const request = vi.fn(warmUp)
  vi.stubGlobal('fetch', request)
  const invoke = async (body: Record<string, unknown>) => ({
    session_id: body.session_id, relay_url: 'https://relay.example.test/', token: 'fixture',
    callable_routes: { '/v1/audio/transcriptions': ['gpt-transcribe'] }, renew_at: new Date(Date.now() + 300_000).toISOString(),
  })
  const recording = new AbortController()
  const transcriber = fresh('fixture', {}, invoke)
  await expect(transcriber.open(recording.signal)).resolves.toMatchObject({ token: 'fixture' })
  request.mockImplementation(async () => Response.json({ text: '完整' }))
  expect(await transcriber.transcribe([second()], '', recording.signal)).toBe('完整')
  await new Promise(resolve => setTimeout(resolve, 0))
  process.off('unhandledRejection', unhandled)
  expect(unhandled).not.toHaveBeenCalled()
  expect(request).toHaveBeenCalledTimes(2)
})
it('sends one warm-up when two recordings open at the same moment', async () => {
  vi.resetModules()
  const { segmentTranscriber: fresh, WARM_UP_FORMAT } = await import('../../../../apps/desktop/src/lib/voice/segment-transcription')
  const request = vi.fn((_url: string, _options: RequestInit) => new Promise<Response>(() => {}))
  vi.stubGlobal('fetch', request)
  const invoke = async (body: Record<string, unknown>) => ({
    session_id: body.session_id, relay_url: 'https://relay.example.test/', token: 'fixture',
    callable_routes: { '/v1/audio/transcriptions': ['gpt-transcribe'] }, renew_at: new Date(Date.now() + 300_000).toISOString(),
  })
  const recording = new AbortController()
  await Promise.all([fresh('fixture', {}, invoke).open(recording.signal), fresh('fixture', {}, invoke).open(recording.signal)])
  expect(request.mock.calls.filter(([, init]) => (init.body as FormData).get('response_format') === WARM_UP_FORMAT)).toHaveLength(1)
  recording.abort()
})
it('uploads to the China build model, without a warm-up', async () => {
  vi.resetModules()
  vi.doMock('@gugu/core/shared/region', () => ({ CN_BUILD: true }))
  const { segmentTranscriber: fresh } = await import('../../../../apps/desktop/src/lib/voice/segment-transcription')
  vi.doUnmock('@gugu/core/shared/region')
  const request = vi.fn(async (_url: string, _options: RequestInit) => Response.json({ text: '完整' }))
  vi.stubGlobal('fetch', request)
  const invoke = async (body: Record<string, unknown>) => ({
    session_id: body.session_id, relay_url: 'https://relay.example.test/', token: 'fixture',
    callable_routes: { '/v1/audio/transcriptions': ['glm-asr-2512'] }, renew_at: new Date(Date.now() + 300_000).toISOString(),
  })
  const transcriber = fresh('fixture', {}, invoke)
  const recording = new AbortController()
  await transcriber.open(recording.signal)
  expect(await transcriber.transcribe([second()], '', recording.signal)).toBe('完整')
  expect(request.mock.calls.map(([, init]) => (init.body as FormData).get('model'))).toEqual(['glm-asr-2512'])
  recording.abort()
})
