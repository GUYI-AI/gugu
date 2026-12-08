import { beforeEach, describe, expect, test, vi } from 'vitest'

const { fetch, relay, credential, spendBlocked } = vi.hoisted(() => ({
  fetch: vi.fn<(_url: string, _init: RequestInit) => Promise<Response>>(),
  relay: vi.fn<(_session: string, _route: string, _models: string[]) => string | undefined>(),
  credential: vi.fn<() => Promise<string>>(),
  spendBlocked: vi.fn<(_session: string) => string | undefined>(),
}))

vi.mock('@gugu/core/shared/egress', () => ({ egress: { fetch } }))
vi.mock('../../../../apps/desktop/electron/sessionpage/sessionpage-platform-model', () => ({
  credentialForRuntimeRequest: credential, platformToolRelayForSession: relay, platformSpendBlockedForSession: spendBlocked,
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
    await expect(tool().run(audio, false, signal())).rejects.toThrow(/^The transcription service refused the request \(HTTP 403\)\. This was not charged\. Try again in a moment\.$/)
    fetch.mockResolvedValueOnce(Response.json({ text: 'Hello.', segments: [] }))
    await expect(tool().run(audio, true, signal())).rejects.toThrow('invalid transcript')
  })

  test('says the gateway\'s own words for a refusal (gugu-dev#2368)', async () => {
    relay.mockReturnValue('https://staging.example.test')
    fetch.mockResolvedValueOnce(Response.json({ error: { message: 'The file is too long.', type: 'invalid_request_error' } }, { status: 400 }))
    await expect(tool().run(audio, false, signal())).rejects.toThrow(/^The file is too long\.$/)
  })

  test('an account with no credit to spend hears the gateway\'s sentence before anything is sent (gugu-dev#2368)', async () => {
    relay.mockReturnValue('https://staging.example.test')
    spendBlocked.mockReturnValue('咕咕积分不足。充值或开通会员后再发一次，或等下个周期额度刷新。')
    await expect(tool().run(audio, false, signal())).rejects.toThrow(/^咕咕积分不足。充值或开通会员后再发一次，或等下个周期额度刷新。$/)
    expect(fetch).not.toHaveBeenCalled()
    expect(credential).not.toHaveBeenCalled()
  })
})
