import { afterEach, expect, it, vi } from 'vitest'
import { BYTES_PER_SECOND, Recording, wholeTranscriber } from '../../../../apps/desktop/src/lib/voice/whole-transcription'

const setup = (blocked = false) => {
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
  return { invoke, request, recording, recover: wholeTranscriber('fixture', invoke) }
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
