import { readFileSync } from 'node:fs'
import type { RecoverRecording } from '../../../../apps/desktop/src/lib/voice/whole-transcription'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RealtimeTranscription, type VoiceSocket } from '../../../../apps/desktop/src/lib/voice/realtime-transcription'
import { explicitLanguage, transcriptConverter, transcriptionLanguage, transcriptScript, type TranscriptionLanguage } from '../../../../apps/desktop/src/lib/voice/voice-language'
import { VOICE_INPUT_LANGUAGES, type VoiceInputLanguage } from '../../../../apps/desktop/shared/device-preferences'

class Socket implements VoiceSocket {
  readyState = 0
  sent: Record<string, unknown>[] = []
  onopen: (() => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null
  onclose: ((event: { code: number }) => void) | null = null
  send(data: string) { this.sent.push(JSON.parse(data)) }
  close() { this.readyState = 3 }
  event(type: string, extra = {}) { this.onmessage?.({ data: JSON.stringify({ type, ...extra }) }) }
}
function fixture(language: TranscriptionLanguage = {}) {
  const sockets: Socket[] = []
  const recover = vi.fn<RecoverRecording>().mockResolvedValue('补回')
  const append = vi.fn(), partial = vi.fn(), failure = vi.fn(), changed = vi.fn()
  const client = new RealtimeTranscription({
    connect: async () => { const socket = new Socket(); sockets.push(socket); return { socket, model: 'gpt-live-transcribe', release: vi.fn() } },
    language,
    recover,
    append, partial, failure, changed,
  })
  return { client, sockets, recover, append, partial, failure, changed }
}
async function settle() { for (let i = 0; i < 12; i++) await Promise.resolve() }
const drain = () => new Promise(resolve => setImmediate(resolve))
async function ready(f: ReturnType<typeof fixture>) {
  await f.client.start(); const socket = f.sockets.at(-1)!
  socket.onopen?.(); socket.event('session.updated'); return socket
}
// A byte fill of 0x22 is PCM16 8738, above the speech threshold.
const speech = (value = 0x22, bytes = 14400) => new Uint8Array(bytes).fill(value)
const pause = () => new Uint8Array(14400)
function say(f: { client: RealtimeTranscription }, value = 0x22) { f.client.audio(speech(value)); f.client.audio(pause()) }
const commits = (s: Socket) => s.sent.filter(e => e.type === 'input_audio_buffer.commit')
function complete(s: Socket, item_id: string, transcript: string) {
  s.event('input_audio_buffer.committed', { item_id })
  s.event('conversation.item.input_audio_transcription.completed', { item_id, content_index: 0, transcript })
}
const appended = (socket: Socket) => Buffer.concat(socket.sent.filter(e => e.type === 'input_audio_buffer.append').map(e => Buffer.from(e.audio as string, 'base64')))
afterEach(() => vi.useRealTimers())
describe('Voice input language', () => {
  it('keeps automatic detection and explicit choices separate from UI language suggestions', async () => {
    const sent = async (choice: VoiceInputLanguage) => {
      const f = fixture(transcriptionLanguage(choice, 'zh-CN')); await f.client.start(); const s = f.sockets[0]; s.onopen?.(); await settle()
      return ((s.sent[0].session as { audio: { input: { transcription: Record<string, unknown> } } }).audio.input.transcription)
    }
    const expected: Record<VoiceInputLanguage, Record<string, unknown>> = {
      follow: { model: 'gpt-live-transcribe', languages: ['zh', 'en'] },
      auto: { model: 'gpt-live-transcribe' },
      'zh-CN': { model: 'gpt-live-transcribe', languages: ['zh'] },
      'zh-TW': { model: 'gpt-live-transcribe', languages: ['zh'] },
      en: { model: 'gpt-live-transcribe', languages: ['en'] },
      ja: { model: 'gpt-live-transcribe', languages: ['ja'] },
    }
    expect(transcriptionLanguage('follow', 'en-US', ['en-US', 'fr-CA', 'fr-FR', 'ja-JP'])).toEqual({ languages: ['en', 'fr', 'ja'] })
    for (const choice of VOICE_INPUT_LANGUAGES) {
      expect(await sent(choice), choice).toEqual(expected[choice])
      const languages = expected[choice].languages as string[] | undefined
      expect(explicitLanguage(choice)).toBe(languages?.length === 1 ? languages[0] : undefined)
    }
  })
  it('converts transcripts to the picked script, or the interface script by default', async () => {
    const convert = async (choice: VoiceInputLanguage, locale: 'zh-CN' | 'en-US') => (await transcriptConverter(transcriptScript(choice, locale)))('這是測試，这是测试')
    expect(await convert('follow', 'zh-CN')).toBe('这是测试，这是测试')
    expect(await convert('zh-CN', 'en-US')).toBe('这是测试，这是测试')
    expect(await convert('zh-TW', 'zh-CN')).toBe('這是測試，這是測試')
    expect(await convert('follow', 'en-US')).toBe('這是測試，这是测试')
    expect(await convert('auto', 'zh-CN')).toBe('這是測試，这是测试')
  })
})
describe('Realtime dictation', () => {
  it('streams saved audio across pauses, shows early deltas and commits only once on stop', async () => {
    const f = fixture(); await f.client.start(); await f.client.start()
    expect(f.sockets).toHaveLength(1)
    const s = f.sockets[0]; s.onopen?.()
    say(f); await drain()
    expect(s.sent.map(e => e.type)).toEqual(['session.update'])
    s.event('session.updated')
    expect(appended(s).equals(Buffer.concat([speech(), pause()]))).toBe(true)
    s.event('conversation.item.input_audio_transcription.delta', { item_id: 'one', content_index: 0, delta: '你' })
    expect(f.partial).toHaveBeenLastCalledWith('你')
    expect(f.append).not.toHaveBeenCalled()
    say(f, 0x33); await drain()
    expect(commits(s)).toHaveLength(0)
    expect(appended(s).equals(Buffer.concat([speech(), pause(), speech(0x33), pause()]))).toBe(true)
    const done = f.client.finish()
    expect(f.client.finish()).toBe(done)
    expect(commits(s)).toHaveLength(1)
    s.event('conversation.item.input_audio_transcription.completed', { item_id: 'one', content_index: 0, transcript: '你好。' })
    expect(f.append).not.toHaveBeenCalled()
    s.event('input_audio_buffer.committed', { item_id: 'one' })
    await done
    expect(f.append).toHaveBeenCalledExactlyOnceWith('你好。')
    expect(f.recover).not.toHaveBeenCalled()
    expect(s.readyState).toBe(3)
  })
  it.each([1006, 1011])('preserves previews, resumes with fresh frames only and recovers the entire recording on close %i', async code => {
    const f = fixture(); const s = await ready(f)
    let samples: Uint8Array | undefined
    f.recover.mockImplementationOnce(async recording => {
      samples = new Uint8Array(await [...recording.files()][0].arrayBuffer()).subarray(44)
      return '补回'
    })
    say(f)
    s.event('conversation.item.input_audio_transcription.delta', { item_id: 'old', content_index: 0, delta: '未完' })
    s.onclose?.({ code })
    expect(f.partial).toHaveBeenLastCalledWith('未完')
    say(f, 0x33)
    f.client.reconnectNow(); await drain()
    const again = f.sockets[1]; again.onopen?.(); again.event('session.updated')
    expect(appended(again)).toHaveLength(0)
    say(f, 0x44)
    expect(appended(again).equals(Buffer.concat([speech(0x44), pause()]))).toBe(true)
    expect(f.recover).not.toHaveBeenCalled()
    complete(s, 'old', '迟到')
    await f.client.finish()
    expect(f.recover).toHaveBeenCalledTimes(1)
    expect(Buffer.concat([speech(), pause(), speech(0x33), pause(), speech(0x44), pause()]).equals(samples!)).toBe(true)
    expect(f.append).toHaveBeenCalledExactlyOnceWith('补回')
    expect(f.failure).not.toHaveBeenCalled()
    expect([...f.recover.mock.calls[0][0].files()]).toHaveLength(0)
  })
  it('keeps a long recording provisional and replaces it once even on a lost final commit', async () => {
    const f = fixture(); const s = await ready(f)
    f.client.audio(speech(0x11, 120 * 48000)); say(f)
    expect(appended(s)).toHaveLength(120 * 48000)
    expect(commits(s)).toHaveLength(1)
    complete(s, 'first', '前段')
    expect(f.partial).toHaveBeenLastCalledWith('前段')
    expect(f.append).not.toHaveBeenCalled()
    const done = f.client.finish()
    expect(commits(s)).toHaveLength(2)
    s.event('input_audio_buffer.committed', { item_id: 'second' })
    s.onclose?.({ code: 1006 })
    await done
    expect(f.append).toHaveBeenCalledExactlyOnceWith('补回')
  })
  it.each([true, false])('checks for six seconds of speech without text only at the end (caught up: %s)', async caughtUp => {
    const f = fixture(); const s = await ready(f)
    say(f)
    s.event('conversation.item.input_audio_transcription.delta', { item_id: 'a', content_index: 0, delta: '前' })
    f.client.audio(speech(0x22, 6 * 48000))
    expect(f.recover).not.toHaveBeenCalled()
    const done = f.client.finish()
    if (caughtUp) s.event('conversation.item.input_audio_transcription.delta', { item_id: 'a', content_index: 0, delta: '后' })
    complete(s, 'a', caughtUp ? '前后' : '前。')
    await done
    expect(f.recover).toHaveBeenCalledTimes(caughtUp ? 0 : 1)
    expect(f.append).toHaveBeenCalledExactlyOnceWith(caughtUp ? '前后' : '补回')
  })
  it('checks the billed duration against audio sent, excluding omitted silence', async () => {
    const f = fixture(); const s = await ready(f)
    f.client.audio(speech(0x22, 4 * 48000))
    const done = f.client.finish()
    s.event('response.done', { response: { usage: { input_token_details: { audio_tokens: 2000 } } } })
    complete(s, 'short', '不全')
    await done
    expect(f.append).toHaveBeenCalledExactlyOnceWith('补回')
  })
  it.each(['네모', 'אב'])('does not finalize an unexpected script (%s)', async transcript => {
    const f = fixture({ languages: ['zh', 'en'] }); const s = await ready(f)
    say(f); const done = f.client.finish(); complete(s, 'wrong', transcript)
    await done
    expect(f.append).toHaveBeenCalledExactlyOnceWith('补回')
  })
  it('keeps the preview on timeout, ignores the late response and lets the user retry', async () => {
    vi.useFakeTimers()
    const f = fixture(); const s = await ready(f)
    let late!: (text: string) => void
    f.recover.mockImplementationOnce(() => new Promise(resolve => { late = resolve }))
    say(f); s.event('conversation.item.input_audio_transcription.delta', { item_id: 'a', content_index: 0, delta: '前' })
    s.onclose?.({ code: 1006 })
    const done = f.client.finish()
    await vi.advanceTimersByTimeAsync(30199)
    expect(f.failure).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1); await done
    expect(f.failure).toHaveBeenCalledExactlyOnceWith('incomplete')
    expect(f.recover.mock.calls[0][1].aborted).toBe(true)
    late('迟到'); await settle()
    expect(f.append).not.toHaveBeenCalled()
    expect(f.client.incomplete).toBe(true)
    await f.client.retry()
    expect(f.append).toHaveBeenCalledExactlyOnceWith('补回')
  })
  it('limits the live final on direct Send to 15 seconds without sending a partial draft', async () => {
    vi.useFakeTimers()
    const f = fixture(); const s = await ready(f)
    say(f)
    s.event('conversation.item.input_audio_transcription.delta', { item_id: 'a', content_index: 0, delta: '半句' })
    const done = f.client.finish('send')
    await vi.advanceTimersByTimeAsync(14999)
    expect(f.failure).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1); await done
    expect(f.failure).toHaveBeenCalledExactlyOnceWith('incomplete')
    complete(s, 'a', '迟到')
    expect(f.append).not.toHaveBeenCalled()
    expect(f.recover).not.toHaveBeenCalled()
    f.client.dispose()
  })
  it.each(['send', 'stop'] as const)('gives file recovery its own time after %s', async mode => {
    vi.useFakeTimers()
    const f = fixture(); const s = await ready(f)
    let finish!: (text: string) => void
    f.recover.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    f.client.audio(speech(0x22, 90 * 48000))
    const done = f.client.finish(mode)
    await vi.advanceTimersByTimeAsync(9000)
    complete(s, 'a', '。')
    expect(f.recover).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(59999)
    expect(f.failure).not.toHaveBeenCalled()
    expect(f.recover.mock.calls[0][1].aborted).toBe(false)
    finish('补全'); await done
    expect(f.append).toHaveBeenCalledExactlyOnceWith('补全')
  })
  it('recovers a missing live final in the background after Stop', async () => {
    vi.useFakeTimers()
    const f = fixture(); await ready(f)
    say(f)
    const done = f.client.finish()
    await vi.advanceTimersByTimeAsync(29999)
    expect(f.recover).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1); await done
    expect(f.append).toHaveBeenCalledExactlyOnceWith('补回')
    expect(f.failure).not.toHaveBeenCalled()
  })
  it.each([
    ['短句…… ！', '一二三四五六七八'],
    ['一二三四五六', '一二三四五六'],
  ])('protects the visible preview if the file result is truncated (%s)', async (result, expected) => {
    const f = fixture(); const s = await ready(f)
    f.recover.mockResolvedValueOnce(result)
    say(f)
    s.event('conversation.item.input_audio_transcription.delta', { item_id: 'a', content_index: 0, delta: '一二三四五六七八' })
    s.onclose?.({ code: 1006 })
    await f.client.finish()
    expect(f.append).toHaveBeenCalledExactlyOnceWith(expected)
  })
  it('skips extended silence, keeps a lead-in on resumption and never commits a click', async () => {
    const f = fixture(); const s = await ready(f)
    f.client.audio(speech(0x22, 4800)); f.client.audio(new Uint8Array(10 * 48000)); await drain()
    expect(appended(s)).toHaveLength(0)
    f.client.audio(speech()); f.client.audio(new Uint8Array(30 * 48000)); f.client.audio(speech(0x33)); await drain()
    expect(commits(s)).toHaveLength(0)
    expect(appended(s).equals(Buffer.concat([pause(), speech(), new Uint8Array(48000), pause(), speech(0x33)]))).toBe(true)
    f.client.dispose()
  })
  it('does not insert the wrong item or index, and clears storage and late callbacks on cancel', async () => {
    const f = fixture(); const s = await ready(f); say(f); await drain()
    const done = f.client.finish()
    s.event('input_audio_buffer.committed', { item_id: 'one' })
    s.event('conversation.item.input_audio_transcription.completed', { item_id: 'other', content_index: 0, transcript: 'wrong' })
    s.event('conversation.item.input_audio_transcription.completed', { item_id: 'one', content_index: 1, transcript: 'wrong' })
    f.client.dispose(); await done; await drain()
    complete(s, 'one', '迟到')
    expect(f.append).not.toHaveBeenCalled(); expect(f.recover).not.toHaveBeenCalled()
  })
  it('stops on a service error without exposing the server message', async () => {
    const f = fixture(); const s = await ready(f); say(f); await drain()
    s.event('error', { error: { code: 'invalid_api_key', message: 'do not expose this' } })
    expect(f.failure).toHaveBeenCalledExactlyOnceWith('transcription')
    expect(s.readyState).toBe(3)
  })
  it.each([
    [{ type: 'insufficient_quota', code: 'credit_balance_exhausted', message: 'do not expose this' }, 'credit_balance_exhausted'],
    [{ type: 'insufficient_quota', message: 'do not expose this' }, 'insufficient_quota'],
  ])('names an upstream credit refusal, which no retry can fix (%o)', async (error, reason) => {
    const f = fixture(); const s = await ready(f); say(f); await drain()
    s.event('error', { error })
    expect(f.failure).toHaveBeenCalledExactlyOnceWith('transcription', reason)
    expect(s.readyState).toBe(3)
  })
  it('keeps a failed transcription item an ordinary failure, whatever its error names', async () => {
    const f = fixture(); const s = await ready(f); say(f); await drain()
    s.event('conversation.item.input_audio_transcription.failed', { item_id: 'one', content_index: 0, error: { type: 'insufficient_quota', code: 'credit_balance_exhausted' } })
    expect(f.failure).toHaveBeenCalledExactlyOnceWith('transcription')
  })
  it('does not issue concurrent tickets when online notifications arrive during connection', async () => {
    let resolve: ((connection: { socket: Socket; model: string; release(): void }) => void) | undefined
    const connect = vi.fn(() => new Promise<{ socket: Socket; model: string; release(): void }>(done => { resolve = done }))
    const client = new RealtimeTranscription({ connect, language: {}, recover: vi.fn(), append: vi.fn(), partial: vi.fn(), changed: vi.fn(), failure: vi.fn() })
    const pending = client.start(); client.reconnectNow(); client.reconnectNow()
    expect(connect).toHaveBeenCalledOnce()
    resolve!({ socket: new Socket(), model: 'gpt-live-transcribe', release: vi.fn() }); await pending
    client.dispose()
  })
  it('stops capture after two offline minutes, keeps the draft and local pending turn', async () => {
    vi.useFakeTimers(); const f = fixture(); const s = await ready(f)
    s.onclose?.({ code: 1006 }); say(f); await settle()
    await vi.advanceTimersByTimeAsync(120000)
    expect(f.failure).toHaveBeenCalledExactlyOnceWith('offline-timeout')
    expect(f.changed).toHaveBeenLastCalledWith(expect.objectContaining({ recording: false }))
    expect(f.recover).toHaveBeenCalledTimes(1)
    expect(f.append).toHaveBeenCalledExactlyOnceWith('补回')
  })
})

type Trace = {
  reportedSeconds: number
  frames: [at: number, activeSteps: number, rms: number][]
  events: [at: number, type: string, value: number][]
}

function trace(name: string): Trace {
  return JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'))
}

// Each captured 100 ms frame is represented by the count of 10 ms steps
// above the threshold and their RMS. Constant samples preserve the energy
// decision without reconstructing the speaker or retaining any audio.
function frame(steps: number, rms: number) {
  return new Uint8Array(new Int16Array(2400).fill(rms, 0, 240 * steps).buffer)
}

async function replay(data: Trace, replacement = '乙'.repeat(1024)) {
  vi.useFakeTimers()
  const f = fixture()
  f.recover.mockResolvedValue(replacement)
  await f.client.start()
  let socket = f.sockets[0]
  let clock = 0, connections = 0
  let done: Promise<void> | undefined
  const frames = data.frames.map(([at, steps, rms]) => [at, 'frame', steps, rms] as const)
  const timeline = [...frames, ...data.events].sort((a, b) => a[0] - b[0])
  for (const [at, type, n, rms] of timeline) {
    vi.advanceTimersByTime(at - clock)
    clock = at
    const item = { item_id: 'item', content_index: 0 }
    switch (type) {
      case 'frame': f.client.audio(frame(n, rms!)); break
      case 'update':
        // A second outbound update is the recorded restart boundary.
        if (connections++) {
          socket.onclose?.({ code: 1006 })
          f.client.reconnectNow(); await settle()
          socket = f.sockets.at(-1)!
          expect(appended(socket)).toHaveLength(0)
        }
        socket.onopen?.(); break
      case 'updated': socket.event('session.updated'); break
      case 'commit': done = f.client.finish(); break
      case 'committed': socket.event('input_audio_buffer.committed', item); break
      case 'delta': socket.event('conversation.item.input_audio_transcription.delta', { ...item, delta: '甲'.repeat(n) }); break
      case 'completed': socket.event('conversation.item.input_audio_transcription.completed', { ...item, transcript: '甲'.repeat(n) }); break
      case 'done': socket.event('response.done', { response: { usage: { seconds: n } } }); break
      default: throw new Error('Unknown trace event')
    }
  }
  expect(done).toBeDefined()
  await done
  expect(f.failure).not.toHaveBeenCalled()
  return { ...f, replacement }
}

describe('Recorded gateway events', () => {
  it.each([
    ['stalled', 22702], ['conversation', 10375],
  ] as const)('detects a stalled stream in %s', async (name, cutoff) => {
    const data = trace(name)
    expect(data.events.filter(([, type]) => type === 'delta').at(-1)?.[0]).toBe(cutoff)
    const f = await replay(data)
    expect(f.recover).toHaveBeenCalledOnce()
    expect(f.append).toHaveBeenCalledExactlyOnceWith(f.replacement)
  })
  it.each(['interrupted', 'restarted'])('recovers once after a new session in %s', async name => {
    const f = await replay(trace(name))
    expect(f.sockets).toHaveLength(2)
    expect(f.recover).toHaveBeenCalledOnce()
    expect(f.append).toHaveBeenCalledExactlyOnceWith(f.replacement)
  })
  it('catches a short service duration even without a close or a stalled preview', async () => {
    const data = trace('restarted')
    const f = fixture(); const s = await ready(f)
    for (const [, count, rms] of data.frames) f.client.audio(frame(count, rms))
    expect(appended(s).length).toBeGreaterThan((data.reportedSeconds + 1) * 48000)
    const done = f.client.finish()
    s.event('response.done', { response: { usage: { seconds: data.reportedSeconds } } })
    complete(s, 'a', '甲')
    await done
    expect(f.recover).toHaveBeenCalledOnce()
  })
  it('allows background recovery when instrumental music follows speech', async () => {
    const f = await replay(trace('instrumental-tail'))
    expect(f.recover).toHaveBeenCalledOnce()
    expect(f.append).toHaveBeenCalledExactlyOnceWith(f.replacement)
  })
  it('keeps an instrumental recording empty after an empty file response', async () => {
    const f = await replay(trace('instrumental'), '')
    expect(f.recover).toHaveBeenCalledOnce()
    expect(f.append).not.toHaveBeenCalled()
  })
})
