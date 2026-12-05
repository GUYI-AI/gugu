import { beforeEach, describe, expect, test, vi } from 'vitest'

const { fetch, relay, credential } = vi.hoisted(() => ({
  fetch: vi.fn<(_url: string, _init: RequestInit) => Promise<Response>>(),
  relay: vi.fn<(_session: string, _route: string, _models: string[]) => string | undefined>(),
  credential: vi.fn<() => Promise<string>>(),
}))

vi.mock('@gugu/core/shared/egress', () => ({ egress: { fetch } }))
vi.mock('../../../../apps/desktop/electron/sessionpage/sessionpage-platform-model', () => ({
  credentialForRuntimeRequest: credential, platformToolRelayForSession: relay,
}))

import { platformAudioTranscriptionForSession } from '../../../../apps/desktop/electron/sessionpage/sessionpage-platform-transcription'

const audio = new File(['sample'], 'audio.wav', { type: 'audio/wav' })
const signal = () => new AbortController().signal
const tool = () => platformAudioTranscriptionForSession('session-id')

beforeEach(() => {
  vi.resetAllMocks()
  credential.mockResolvedValue('fixture-token')
})

describe('platform audio transcription', () => {
  test('uses the granted route and fixed multipart parameters, and emits plain Markdown', async () => {
    relay.mockReturnValue('https://staging.example.test/')
    fetch.mockResolvedValue(Response.json({ text: 'A [spoken] transcript.' }))

    expect(tool().available()).toBe(true)
    const markdown = await tool().run(audio, false, signal())
    const [url, request] = fetch.mock.calls[0]
    expect(url).toBe('https://staging.example.test/v1/audio/transcriptions')
    expect(request).toMatchObject({ method: 'POST', headers: { Authorization: 'Bearer fixture-token' }, redirect: 'error' })
    const form = request.body as FormData
    expect(form.get('model')).toBe('gpt-transcribe')
    expect(form.get('file')).toBe(audio)
    expect(form.get('response_format')).toBe('json')
    expect(form.has('chunking_strategy')).toBe(false)
    expect(relay).toHaveBeenLastCalledWith('session-id', '/v1/audio/transcriptions', ['gpt-transcribe'])
    expect(new TextDecoder().decode(markdown)).toBe('# Transcript\n\nA &#91;spoken&#93; transcript.\n')
  })

  test('requests the granted speaker model and formats actual timestamps', async () => {
    relay.mockReturnValue('https://staging.example.test')
    fetch.mockResolvedValue(Response.json({ text: 'Hello.', segments: [{ start: 0.8, end: 65.2, speaker: 'A', text: 'Hello.' }] }))

    const result = await tool().run(audio, true, signal())
    const form = fetch.mock.calls[0][1].body as FormData
    expect(form.get('model')).toBe('gpt-4o-transcribe-diarize')
    expect(form.get('response_format')).toBe('diarized_json')
    expect(form.get('chunking_strategy')).toBe('auto')
    expect(new TextDecoder().decode(result)).toContain('00:00–01:05 · **A**: Hello.')
  })

  test('refuses the unavailable route before spending quota and checks the grant again after renewal', async () => {
    expect(tool().available()).toBe(false)
    await expect(tool().run(audio, false, signal())).rejects.toThrow('does not grant')
    expect(credential).not.toHaveBeenCalled()
    relay.mockReturnValueOnce('https://staging.example.test')
    await expect(tool().run(audio, false, signal())).rejects.toThrow('no longer available')
    expect(credential).toHaveBeenCalledOnce()
    expect(fetch).not.toHaveBeenCalled()
  })

  test('does not report a provider error body or emit a malformed transcript', async () => {
    relay.mockReturnValue('https://staging.example.test')
    fetch.mockResolvedValueOnce(new Response('private provider detail', { status: 403 }))
    await expect(tool().run(audio, false, signal())).rejects.toThrow(/^The transcription service refused the request \(HTTP 403\)\. This was not charged\. Try again in a moment; if it keeps failing, the recording may be unsupported or too long\.$/)
    fetch.mockResolvedValueOnce(Response.json({ text: 'Hello.', segments: [] }))
    await expect(tool().run(audio, true, signal())).rejects.toThrow('invalid transcript')
  })
})
