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
  const saved = new Map<string, Uint8Array>()
  const append = vi.fn(), partial = vi.fn(), failure = vi.fn(), changed = vi.fn()
  const client = new RealtimeTranscription({
    connect: async () => { const socket = new Socket(); sockets.push(socket); return { socket, release: vi.fn() } },
    language,
    journal: { save: async (id, audio) => { saved.set(id, audio) }, remove: async id => { saved.delete(id) }, clear: async () => { saved.clear() } },
    append, partial, failure, changed,
  })
  return { client, sockets, saved, append, partial, failure, changed }
}
async function settle() { for (let i = 0; i < 12; i++) await Promise.resolve() }
/** Many chunks queue many journal writes before transmission; let all of them finish. */
const drain = () => new Promise(resolve => setImmediate(resolve))
async function ready(f: ReturnType<typeof fixture>) {
  await f.client.start(); const socket = f.sockets.at(-1)!
  socket.onopen?.(); socket.event('session.updated'); return socket
}
// A byte fill of 0x22 is PCM16 8738, speech; zeros are quiet. 300 ms of quiet ends a 3 s phrase, split between its two sides.
const speech = (value = 0x22, bytes = 144000) => new Uint8Array(bytes).fill(value)
const pause = () => new Uint8Array(14400)
const half = () => new Uint8Array(7200)
/** A phrase that follows another one: half of each pause on either side. */
const phrase = (value = 0x22) => Buffer.concat([half(), speech(value), half()])
function say(f: { client: RealtimeTranscription }, value = 0x22) { f.client.audio(speech(value)); f.client.audio(pause()) }
const appended = (socket: Socket) => Buffer.concat(socket.sent.filter(e => e.type === 'input_audio_buffer.append').map(e => Buffer.from(e.audio as string, 'base64')))
afterEach(() => vi.useRealTimers())
describe('Voice input language', () => {
  it('sends the picked language, the interface language by default, none for auto, and never a prompt', async () => {
    const sent = async (choice: VoiceInputLanguage, locale: 'zh-CN' | 'en-US' = 'zh-CN') => {
      const f = fixture(transcriptionLanguage(choice, locale)); await f.client.start(); const s = f.sockets[0]; s.onopen?.(); await settle()
      return ((s.sent[0].session as { audio: { input: { transcription: Record<string, unknown> } } }).audio.input.transcription)
    }
    const expected: Record<VoiceInputLanguage, Record<string, unknown>> = {
      follow: { model: 'gpt-4o-transcribe', language: 'zh' },
      auto: { model: 'gpt-4o-transcribe' },
      'zh-CN': { model: 'gpt-4o-transcribe', language: 'zh' },
      'zh-TW': { model: 'gpt-4o-transcribe', language: 'zh' },
      en: { model: 'gpt-4o-transcribe', language: 'en' },
      ja: { model: 'gpt-4o-transcribe', language: 'ja' },
    }
    for (const choice of VOICE_INPUT_LANGUAGES) expect(await sent(choice), choice).toEqual(expected[choice])
    expect(await sent('follow', 'en-US'), 'follow, English interface').toEqual({ model: 'gpt-4o-transcribe', language: 'en' })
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
  it('waits for session.updated, commits PCM turns and keeps partials out of the editable draft', async () => {
    const f = fixture(); await f.client.start(); const s = f.sockets[0]; s.onopen?.()
    say(f); await settle()
    expect(s.sent.map(e => e.type)).toEqual(['session.update'])
    s.event('session.updated'); await settle()
    expect(s.sent.filter(e => e.type === 'input_audio_buffer.append')).toHaveLength(32)
    expect(s.sent.at(-1)?.type).toBe('input_audio_buffer.commit')
    s.event('input_audio_buffer.committed', { item_id: 'one' })
    s.event('conversation.item.input_audio_transcription.delta', { item_id: 'one', content_index: 0, delta: '你' })
    expect(f.partial).toHaveBeenLastCalledWith('你'); expect(f.append).not.toHaveBeenCalled()
    s.event('conversation.item.input_audio_transcription.completed', { item_id: 'one', content_index: 0, transcript: '你好。' })
    await settle(); expect(f.append).toHaveBeenCalledExactlyOnceWith('你好。'); expect(f.saved.size).toBe(0)
    f.client.dispose()
  })
  it.each([1006, 1011])('replays an unacknowledged turn after close %i without duplicating confirmed words', async closeCode => {
    vi.useFakeTimers(); const f = fixture(); const s = await ready(f)
    say(f, 0x11); await settle(); s.event('input_audio_buffer.committed', { item_id: 'one' })
    s.event('conversation.item.input_audio_transcription.completed', { item_id: 'one', content_index: 0, transcript: '已完成。' }); await settle()
    say(f, 0x22); await settle(); s.event('input_audio_buffer.committed', { item_id: 'two' })
    s.event('conversation.item.input_audio_transcription.delta', { item_id: 'two', content_index: 0, delta: '未完' })
    s.onclose?.({ code: closeCode }); say(f, 0x33); await settle()
    expect(f.saved.size).toBe(2)
    await vi.advanceTimersByTimeAsync(1000); const again = f.sockets[1]; again.onopen?.(); again.event('session.updated'); await settle()
    expect(appended(again)).toEqual(phrase(0x22))
    // A delayed event from the old socket must not finalize the replayed turn.
    s.event('conversation.item.input_audio_transcription.completed', { item_id: 'two', content_index: 0, transcript: '旧事件' })
    again.event('input_audio_buffer.committed', { item_id: 'new' })
    again.event('conversation.item.input_audio_transcription.completed', { item_id: 'new', content_index: 0, transcript: '补回。' }); await settle()
    expect(appended(again)).toEqual(Buffer.concat([phrase(0x22), phrase(0x33)]))
    expect(f.append.mock.calls).toEqual([['已完成。'], ['补回。']])
    expect(f.failure).not.toHaveBeenCalled(); f.client.dispose()
  })
  it('stop commits the tail, waits for completion; cancel removes local audio and invalidates late events', async () => {
    const f = fixture(); const s = await ready(f); f.client.audio(speech(0x22, 12000)); await settle()
    let done = false; void f.client.finish().then(() => { done = true }); await settle(); expect(done).toBe(false)
    s.event('input_audio_buffer.committed', { item_id: 'tail' })
    s.event('conversation.item.input_audio_transcription.completed', { item_id: 'tail', content_index: 0, transcript: '尾句' }); await settle()
    expect(done).toBe(true); expect(s.readyState).toBe(3)
    const g = fixture(); const t = await ready(g); say(g); await settle(); g.client.dispose(); await settle()
    t.event('conversation.item.input_audio_transcription.completed', { item_id: 'late', transcript: '迟到' })
    expect(g.append).not.toHaveBeenCalled(); expect(g.saved.size).toBe(0)
  })
  it('does not accept a different item or content index and terminates on a server error', async () => {
    const f = fixture(); const s = await ready(f); say(f); await settle()
    s.event('input_audio_buffer.committed', { item_id: 'one' })
    s.event('conversation.item.input_audio_transcription.completed', { item_id: 'other', content_index: 0, transcript: 'wrong' })
    s.event('conversation.item.input_audio_transcription.completed', { item_id: 'one', content_index: 1, transcript: 'wrong' })
    expect(f.append).not.toHaveBeenCalled()
    s.event('error', { error: { code: 'invalid_api_key', message: 'do not expose this' } }); await settle()
    expect(f.failure).toHaveBeenCalledExactlyOnceWith('transcription'); expect(s.readyState).toBe(3)
    f.client.dispose()
  })
  it('retains transcription events that arrive before their committed item identifier', async () => {
    const f = fixture(); const s = await ready(f); say(f); await settle()
    s.event('conversation.item.input_audio_transcription.delta', { item_id: 'early', content_index: 0, delta: '提前' })
    s.event('conversation.item.input_audio_transcription.completed', { item_id: 'early', content_index: 0, transcript: '提前完成。' })
    expect(f.append).not.toHaveBeenCalled()
    s.event('input_audio_buffer.committed', { item_id: 'early' }); await settle()
    expect(f.append).toHaveBeenCalledExactlyOnceWith('提前完成。')
    f.client.dispose()
  })
  it('ends turns at pauses: a short dip stays inside the phrase, quiet alone is never sent', async () => {
    const f = fixture(); const s = await ready(f)
    f.client.audio(pause()); f.client.audio(pause())
    f.client.audio(speech(0x22, 72000)); f.client.audio(new Uint8Array(9600)); f.client.audio(speech(0x33, 72000)); f.client.audio(pause()); await drain()
    expect(s.sent.filter(e => e.type === 'input_audio_buffer.commit')).toHaveLength(1)
    // One pause of the quiet before speech is its lead-in; the 200 ms dip does not split the phrase.
    expect(appended(s)).toEqual(Buffer.concat([pause(), speech(0x22, 72000), new Uint8Array(9600), speech(0x33, 72000), half()]))
    s.event('input_audio_buffer.committed', { item_id: 'one' })
    s.event('conversation.item.input_audio_transcription.completed', { item_id: 'one', content_index: 0, transcript: '一句。' }); await drain()
    f.client.audio(pause()); f.client.audio(pause())
    let done = false; void f.client.finish().then(() => { done = true }); await drain()
    expect(done).toBe(true); expect(s.sent.filter(e => e.type === 'input_audio_buffer.commit')).toHaveLength(1); expect(f.saved.size).toBe(0)
  })
  it('keeps a short phrase open across a pause until the turn is long enough, unless the speaker stops for a second', async () => {
    const f = fixture(); const s = await ready(f)
    // A second of speech is too little context: a 300 ms pause does not end it, the next phrase joins it.
    f.client.audio(speech(0x22, 48000)); f.client.audio(pause()); f.client.audio(speech(0x33, 48000)); f.client.audio(pause()); await drain()
    expect(s.sent.filter(e => e.type === 'input_audio_buffer.commit')).toHaveLength(0)
    f.client.audio(speech(0x44, 48000)); f.client.audio(pause()); await drain()
    expect(appended(s)).toEqual(Buffer.concat([speech(0x22, 48000), pause(), speech(0x33, 48000), pause(), speech(0x44, 48000), half()]))
    s.event('input_audio_buffer.committed', { item_id: 'one' })
    s.event('conversation.item.input_audio_transcription.completed', { item_id: 'one', content_index: 0, transcript: '三句。' }); await drain()
    // A second of quiet ends even a short phrase.
    f.client.audio(speech(0x55, 48000)); f.client.audio(new Uint8Array(48000)); await drain()
    expect(s.sent.filter(e => e.type === 'input_audio_buffer.commit')).toHaveLength(2)
    expect(appended(s).subarray(-(7200 + 48000 + 24000))).toEqual(Buffer.concat([half(), speech(0x55, 48000), new Uint8Array(24000)]))
    f.client.dispose()
  })
  it('does not send a click between pauses or at the end: too little speech to be a word', async () => {
    const f = fixture(); const s = await ready(f)
    f.client.audio(speech(0x22, 4800)); f.client.audio(new Uint8Array(48000)); await drain()
    expect(s.sent.filter(e => e.type === 'input_audio_buffer.commit')).toHaveLength(0); expect(f.saved.size).toBe(0)
    f.client.audio(speech(0x22, 4800))
    let done = false; void f.client.finish().then(() => { done = true }); await drain()
    expect(done).toBe(true); expect(s.sent.filter(e => e.type === 'input_audio_buffer.commit')).toHaveLength(0); expect(f.saved.size).toBe(0)
  })
  it('measures a pause to 10 ms, so one that straddles 100 ms chunks still ends the phrase', async () => {
    const f = fixture(); const s = await ready(f)
    // A 310 ms gap starting 50 ms into a chunk fills only two whole chunks; its edges make up the rest.
    // Each phrase ends in the middle of its pause.
    const stream = Buffer.concat([speech(0x22, 146400), new Uint8Array(14880), speech(0x33, 144000), new Uint8Array(19200)])
    for (let at = 0; at < stream.length; at += 4800) f.client.audio(stream.subarray(at, at + 4800))
    await drain()
    expect(appended(s)).toEqual(stream.subarray(0, 152400))
    s.event('input_audio_buffer.committed', { item_id: 'one' })
    s.event('conversation.item.input_audio_transcription.completed', { item_id: 'one', content_index: 0, transcript: '一句，' }); await drain()
    expect(appended(s)).toEqual(stream.subarray(0, 313440))
    f.client.dispose()
  })
  it('cuts a phrase without pauses in the quietest 50 ms of its last second', async () => {
    const f = fixture(); const s = await ready(f)
    // 15 s without a pause; a quieter 50 ms (still speech) starts 14.53 s in, across a chunk boundary.
    const stream = Buffer.from(speech(0x22, 720000)); stream.fill(0x08, 697440, 699840)
    for (let at = 0; at < stream.length; at += 4800) f.client.audio(stream.subarray(at, at + 4800))
    await drain()
    expect(appended(s)).toEqual(stream.subarray(0, 698640))
    s.event('input_audio_buffer.committed', { item_id: 'one' })
    s.event('conversation.item.input_audio_transcription.completed', { item_id: 'one', content_index: 0, transcript: '前半' }); await drain()
    f.client.audio(new Uint8Array(48000)); await drain()
    expect(appended(s)).toEqual(Buffer.concat([stream, new Uint8Array(24000)]))
    f.client.dispose()
  })
  it('does not issue concurrent tickets when online notifications arrive during connection', async () => {
    let resolve: ((connection: { socket: Socket; release(): void }) => void) | undefined
    const connect = vi.fn(() => new Promise<{ socket: Socket; release(): void }>(done => { resolve = done }))
    const client = new RealtimeTranscription({ connect, language: {}, journal: { save: async () => {}, remove: async () => {}, clear: async () => {} }, append: vi.fn(), partial: vi.fn(), changed: vi.fn(), failure: vi.fn() })
    const pending = client.start(); client.reconnectNow(); client.reconnectNow()
    expect(connect).toHaveBeenCalledOnce()
    resolve!({ socket: new Socket(), release: vi.fn() }); await pending
    client.dispose()
  })
  it('stops capture after two offline minutes, keeps the draft and local pending turn', async () => {
    vi.useFakeTimers(); const f = fixture(); const s = await ready(f)
    s.onclose?.({ code: 1006 }); say(f); await settle()
    await vi.advanceTimersByTimeAsync(120000)
    expect(f.failure).toHaveBeenCalledExactlyOnceWith('offline-timeout')
    expect(f.changed).toHaveBeenLastCalledWith(expect.objectContaining({ recording: false }))
    expect(f.saved.size).toBe(1)
    const again = f.sockets.at(-1)!; again.onopen?.(); again.event('session.updated'); await settle()
    again.event('input_audio_buffer.committed', { item_id: 'after-two-minutes' })
    again.event('conversation.item.input_audio_transcription.completed', { item_id: 'after-two-minutes', content_index: 0, transcript: '没有丢的话' }); await settle()
    expect(f.append).toHaveBeenCalledExactlyOnceWith('没有丢的话')
    f.client.dispose()
  })
})
