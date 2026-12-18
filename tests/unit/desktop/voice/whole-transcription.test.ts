import { afterEach, expect, it, vi } from 'vitest'
import { BYTES_PER_SECOND, Recording, wholeTranscriber } from '../../../../apps/desktop/src/lib/voice/whole-transcription'

const setup = (blocked = false, language?: string) => {
  const invoke = vi.fn(async (body: Record<string, unknown>) => ({
    session_id: body.session_id, relay_url: 'https://relay.example.test/', token: 'fixture',
    callable_routes: { '/v1/audio/transcriptions': ['gpt-transcribe'] },
    spend_blocked: blocked,
  }))
  const request = vi.fn(async (_url: string, _options: RequestInit) => Response.json({ text: '完整' }))
  vi.stubGlobal('fetch', request)
  const recording = new Recording()
  const audio = new Uint8Array(BYTES_PER_SECOND).fill(34)
  recording.add(audio, audio.length)
  return { invoke, request, recording, recover: wholeTranscriber('fixture', language, invoke) }
}
afterEach(() => vi.unstubAllGlobals())

it('uses a separate scoped ticket and sends only the original PCM in a WAV file', async () => {
  const { invoke, request, recording, recover } = setup()
  const signal = new AbortController().signal
  expect(await recover(recording, signal)).toBe('完整')
  const [url, init] = request.mock.calls[0]
  expect(url).toBe('https://relay.example.test/v1/audio/transcriptions')
  expect(init.signal).toBe(signal)
  expect(init.redirect).toBe('error')
  const body = init.body as FormData
  expect([...body.keys()]).toEqual(['file', 'model', 'response_format'])
  expect(body.get('model')).toBe('gpt-transcribe')
  const bytes = Buffer.from(await (body.get('file') as File).arrayBuffer())
  expect(bytes.readUInt32LE(24)).toBe(24000)
  expect(bytes.readUInt32LE(40)).toBe(BYTES_PER_SECOND)
  expect(bytes.subarray(44).equals(Buffer.alloc(BYTES_PER_SECOND, 34))).toBe(true)
  const [issue, revoke] = invoke.mock.calls
  expect(issue[0]).toMatchObject({ action: 'issue', purpose: 'account_tools' })
  expect(revoke[0]).toEqual({ ...issue[0], action: 'revoke' })
})
it('never uploads when spending is blocked, and revokes the ticket', async () => {
  const { invoke, request, recording, recover } = setup(true)
  await expect(recover(recording, new AbortController().signal)).rejects.toThrow()
  expect(request).not.toHaveBeenCalled()
  expect(invoke.mock.calls.at(-1)?.[0].action).toBe('revoke')
})
it('splits long WAV uploads at a quiet interval without losing or duplicating samples', () => {
  const recording = new Recording()
  const speech = new Uint8Array(BYTES_PER_SECOND / 10).fill(42)
  const quiet = new Uint8Array(speech.length)
  for (let i = 0; i < 5000; i++) recording.add(i >= 4810 && i < 4820 ? quiet : speech, i >= 4810 && i < 4820 ? 0 : speech.length)
  const files = [...recording.files()]
  expect(files).toHaveLength(2)
  expect(files[0].size).toBe(4811 * speech.length + 44)
  expect(files.reduce((n, f) => n + f.size - 44, 0)).toBe(5000 * speech.length)
  recording.clear()
  expect([...recording.files()]).toHaveLength(0)
})

it('retries only the failed file and sends the explicit language on every upload', async () => {
  const { recording, request, recover } = setup(false, 'ja')
  const frame = new Uint8Array(BYTES_PER_SECOND).fill(34)
  for (let i = 1; i < 480; i++) recording.add(frame, frame.length)
  for (let i = 0; i < 4; i++) recording.add(new Uint8Array(4800), 0)
  expect(recording.durationMs).toBe(480400)
  request.mockResolvedValueOnce(Response.json({ text: '前段' }))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ text: '后段' }))
  await expect(recover(recording, new AbortController().signal)).rejects.toThrow()
  expect(await recover(recording, new AbortController().signal)).toBe('前段后段')
  const bodies = request.mock.calls.map(([, options]) => options.body as FormData)
  expect(bodies.map(body => body.get('language'))).toEqual(['ja', 'ja', 'ja'])
  const sizes = bodies.map(body => (body.get('file') as File).size - 44)
  expect(sizes).toEqual([480 * BYTES_PER_SECOND + 4800, 14400, 14400])
  recording.clear()
  expect(recording.durationMs).toBe(0)
  expect(await recording.transcribe(vi.fn(), new AbortController().signal)).toBe('')
})

it('reuses a completed upload if the deadline expires before its result is processed', async () => {
  const { recording } = setup()
  const controller = new AbortController()
  const upload = vi.fn(async () => '已收到')
  const first = recording.transcribe(upload, controller.signal)
  controller.abort()
  await expect(first).rejects.toMatchObject({ name: 'AbortError' })
  expect(await recording.transcribe(upload, new AbortController().signal)).toBe('已收到')
  expect(upload).toHaveBeenCalledOnce()
})

it('can retry an empty response when a preview exists', async () => {
  const { request, recording, recover } = setup()
  request.mockResolvedValueOnce(Response.json({ text: '' }))
  expect(await recover(recording, new AbortController().signal)).toBe('')
  expect(await recover(recording, new AbortController().signal)).toBe('完整')
  expect(request).toHaveBeenCalledTimes(2)
})
