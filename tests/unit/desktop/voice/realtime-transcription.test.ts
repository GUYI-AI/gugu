import type { RecoverRecording } from '../../../../apps/desktop/src/lib/voice/whole-transcription'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RealtimeTranscription, type VoiceSocket } from '../../../../apps/desktop/src/lib/voice/realtime-transcription'
import { transcriptConverter, transcriptionLanguage, transcriptScript, type TranscriptionLanguage } from '../../../../apps/desktop/src/lib/voice/voice-language'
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
    for (const choice of VOICE_INPUT_LANGUAGES) expect(await sent(choice), choice).toEqual(expected[choice])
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
  it.each([false, true])('discounts a sustained instrumental tail only for the no-word check (disconnect: %s)', async disconnected => {
    const f = fixture(); const s = await ready(f)
    say(f)
    s.event('conversation.item.input_audio_transcription.delta', { item_id: 'a', content_index: 0, delta: '前' })
    const tail = new Int16Array(12 * 24000)
    for (let i = 0; i < tail.length; i++) {
      const frequency = [262, 330, 392, 523][Math.floor(i / 12000) % 4]
      tail[i] = Math.round(6000 * Math.sin(2 * Math.PI * frequency * i / 24000))
    }
    f.client.audio(new Uint8Array(tail.buffer))
    if (disconnected) s.onclose?.({ code: 1006 })
    const done = f.client.finish()
    if (!disconnected) complete(s, 'a', '前。')
    await done
    expect(f.recover).toHaveBeenCalledTimes(disconnected ? 1 : 0)
    expect(f.append).toHaveBeenCalledExactlyOnceWith(disconnected ? '补回' : '前。')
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
  it.each(['안녕', 'כן'])('does not finalize an unexpected script (%s)', async transcript => {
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
    await vi.advanceTimersByTimeAsync(15000); await done
    expect(f.failure).toHaveBeenCalledExactlyOnceWith('incomplete')
    expect(f.recover.mock.calls[0][1].aborted).toBe(true)
    late('迟到'); await settle()
    expect(f.append).not.toHaveBeenCalled()
    expect(f.client.incomplete).toBe(true)
    await f.client.retry()
    expect(f.append).toHaveBeenCalledExactlyOnceWith('补回')
  })
  it('shares the 15 second Send deadline between the live response and recovery', async () => {
    vi.useFakeTimers()
    const f = fixture(); const s = await ready(f)
    f.recover.mockImplementationOnce(() => new Promise(() => {}))
    f.client.audio(speech(0x22, 6 * 48000))
    s.event('conversation.item.input_audio_transcription.delta', { item_id: 'a', content_index: 0, delta: '。' })
    const done = f.client.finish()
    await vi.advanceTimersByTimeAsync(9000)
    complete(s, 'a', '。')
    expect(f.recover).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(5999)
    expect(f.failure).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    await done
    expect(f.failure).toHaveBeenCalledExactlyOnceWith('incomplete')
    expect(f.recover.mock.calls[0][1].aborted).toBe(true)
    f.client.dispose()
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
