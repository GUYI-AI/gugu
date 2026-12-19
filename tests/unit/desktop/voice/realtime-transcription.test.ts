import { readFileSync } from 'node:fs'
import type { SegmentTranscriber } from '../../../../apps/desktop/src/lib/voice/segment-transcription'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RealtimeTranscription, type VoiceSocket } from '../../../../apps/desktop/src/lib/voice/realtime-transcription'
import { VoiceAccessError } from '../../../../apps/desktop/src/lib/voice/voice-access'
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
/** `live`: what asking for a live session fails with. */
function fixture(language: TranscriptionLanguage = {}, { live }: { live?: Error } = {}) {
  const sockets: Socket[] = []
  /** Each uploaded segment, with its answer withheld. */
  const files: { audio: Buffer; before: string; signal: AbortSignal; answer(text: string): void; fail(): void }[] = []
  const transcribe = vi.fn<SegmentTranscriber['transcribe']>((audio, before, signal) => new Promise((answer, reject) => {
    files.push({ audio: Buffer.concat(audio), before, signal, answer, fail: () => reject(new Error('offline')) })
  }))
  const open = vi.fn<SegmentTranscriber['open']>(async () => {})
  const append = vi.fn(), partial = vi.fn(), failure = vi.fn(), changed = vi.fn()
  const client = new RealtimeTranscription({
    connect: async () => { if (live) throw live; const socket = new Socket(); sockets.push(socket); return { socket, model: 'gpt-live-transcribe', release: vi.fn() } },
    language, files: { open, transcribe }, append, partial, failure, changed,
  })
  return { client, sockets, files, open, transcribe, append, partial, failure, changed }
}
type Fixture = ReturnType<typeof fixture>
async function settle() { for (let i = 0; i < 12; i++) await Promise.resolve() }
const drain = () => new Promise(resolve => setImmediate(resolve))
async function ready(f: Fixture) {
  await f.client.start(); const socket = f.sockets.at(-1)!
  socket.onopen?.(); socket.event('session.updated'); return socket
}
// A byte fill of 0x22 is PCM16 8738, above the speech threshold.
const speech = (value = 0x22, bytes = 14400) => new Uint8Array(bytes).fill(value)
const pause = () => new Uint8Array(14400)
const second = () => speech(0x22, 48000)
const commits = (s: Socket) => s.sent.filter(e => e.type === 'input_audio_buffer.commit')
const delta = (s: Socket, item_id: string, text: string) =>
  s.event('conversation.item.input_audio_transcription.delta', { item_id, content_index: 0, delta: text })
const acknowledge = (s: Socket, item_id: string) => s.event('input_audio_buffer.committed', { item_id })
const completed = (s: Socket, item_id: string, transcript: string, fields = {}) =>
  s.event('conversation.item.input_audio_transcription.completed', { item_id, content_index: 0, transcript, ...fields })
function complete(s: Socket, item_id: string, transcript: string) { acknowledge(s, item_id); completed(s, item_id, transcript) }
/** Speaks a second per word, with the live model keeping up, then leaves the short gap a segment ends at. */
function sentence(f: Fixture, s: Socket, item: string, words = '一二三四五六') {
  for (const word of words) { f.client.audio(second()); delta(s, item, word) }
  f.client.audio(new Uint8Array(9600))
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
      follow: { model: 'gpt-live-transcribe', delay: 'low', languages: ['zh', 'en'] },
      auto: { model: 'gpt-live-transcribe', delay: 'low' },
      'zh-CN': { model: 'gpt-live-transcribe', delay: 'low', languages: ['zh'] },
      'zh-TW': { model: 'gpt-live-transcribe', delay: 'low', languages: ['zh'] },
      en: { model: 'gpt-live-transcribe', delay: 'low', languages: ['en'] },
      ja: { model: 'gpt-live-transcribe', delay: 'low', languages: ['ja'] },
    }
    expect(transcriptionLanguage('follow', 'en-US', ['en-US', 'fr-CA', 'fr-FR', 'ja-JP'])).toEqual({ languages: ['en', 'fr', 'ja'] })
    for (const choice of VOICE_INPUT_LANGUAGES) {
      expect(await sent(choice), choice).toEqual(expected[choice])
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
  it('previews a segment while it is spoken, then replaces it with the file text and goes on', async () => {
    const f = fixture(); const s = await ready(f)
    sentence(f, s, 'one')
    expect(f.partial).toHaveBeenLastCalledWith(['一二三四五六'])
    expect(commits(s)).toHaveLength(1)
    expect(f.files).toHaveLength(1)
    expect(f.files[0].before).toBe('')
    f.client.audio(second()); delta(s, 'two', '七')
    expect(f.partial).toHaveBeenLastCalledWith(['一二三四五六', '七'])
    f.files[0].answer('一二三，四五六。'); await settle()
    expect(f.partial).toHaveBeenLastCalledWith(['一二三，四五六。', '七'])
    complete(s, 'one', '迟到的预览')
    expect(f.partial).toHaveBeenLastCalledWith(['一二三，四五六。', '七'])
    expect(f.append).not.toHaveBeenCalled()
    const done = f.client.finish()
    expect(f.client.finish()).toBe(done)
    expect(commits(s)).toHaveLength(2)
    expect(f.files[1].before).toBe('一二三，四五六。')
    expect(Buffer.concat(f.files.map(file => file.audio)).equals(appended(s))).toBe(true)
    f.files[1].answer('七。'); await done
    expect(f.append).toHaveBeenCalledExactlyOnceWith(['一二三，四五六。', '七。'])
    expect(f.files[1].signal.aborted).toBe(true)
    expect(s.readyState).toBe(3)
  })
  it('sends what was said while connecting, once the session is configured', async () => {
    const f = fixture(); await f.client.start(); await f.client.start()
    expect(f.sockets).toHaveLength(1)
    const s = f.sockets[0]; s.onopen?.()
    f.client.audio(speech()); f.client.audio(pause())
    expect(s.sent.map(e => e.type)).toEqual(['session.update'])
    s.event('session.updated')
    expect(appended(s).equals(Buffer.concat([speech(), pause()]))).toBe(true)
    f.client.dispose()
  })
  it.each(['stop', 'send'] as const)('waits for the file after %s, although the live text is complete', async mode => {
    const f = fixture(); const s = await ready(f)
    f.client.audio(speech())
    const done = f.client.finish(mode)
    complete(s, 'one', '请青主看一下。'); await settle()
    expect(f.append).not.toHaveBeenCalled()
    expect(f.partial).toHaveBeenLastCalledWith(['请青主看一下。'])
    expect(f.changed).toHaveBeenLastCalledWith({ recording: false, pending: true, offline: false })
    f.files[0].answer('请青竹看一下。'); await done
    expect(f.append).toHaveBeenCalledExactlyOnceWith(['请青竹看一下。'])
  })
  it.each(['stop', 'send'] as const)('finishes on the live text three seconds after %s if the file hangs, and ignores the late file', async mode => {
    vi.useFakeTimers()
    const f = fixture(); const s = await ready(f)
    sentence(f, s, 'one'); complete(s, 'one', '一二三四五六。'); f.files[0].answer('一二三，四五六。'); await settle()
    f.client.audio(speech())
    const done = f.client.finish(mode)
    complete(s, 'two', '你好。')
    await vi.advanceTimersByTimeAsync(2999)
    expect(f.append).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1); await done
    expect(f.append).toHaveBeenCalledExactlyOnceWith(['一二三，四五六。', '你好。'])
    expect(f.files[1].signal.aborted).toBe(true)
    const shown = f.partial.mock.calls.length
    f.files[1].answer('迟到'); await settle(); await vi.advanceTimersByTimeAsync(60_000)
    expect(f.append).toHaveBeenCalledOnce()
    expect(f.partial).toHaveBeenCalledTimes(shown)
    expect(f.failure).not.toHaveBeenCalled()
  })
  it('finishes as soon as the live text is complete once the file is late', async () => {
    vi.useFakeTimers()
    const f = fixture(); const s = await ready(f)
    f.client.audio(speech()); delta(s, 'one', '你')
    const done = f.client.finish()
    await vi.advanceTimersByTimeAsync(5000)
    expect(f.append).not.toHaveBeenCalled()
    complete(s, 'one', '你好。'); await done
    expect(f.append).toHaveBeenCalledExactlyOnceWith(['你好。'])
  })
  it('finishes on the complete live text at once if the upload fails', async () => {
    vi.useFakeTimers()
    const f = fixture(); const s = await ready(f)
    f.client.audio(speech())
    const done = f.client.finish()
    complete(s, 'one', '你好。')
    f.files[0].fail(); await done
    expect(f.files).toHaveLength(1)
    expect(f.append).toHaveBeenCalledExactlyOnceWith(['你好。'])
    expect(f.failure).not.toHaveBeenCalled()
  })
  it.each([['fails', 0], ['hangs', 3000]] as const)('keeps every word if the network drops after the live text completed and the upload %s', async (how, wait) => {
    vi.useFakeTimers()
    const f = fixture(); const s = await ready(f)
    f.client.audio(speech())
    const done = f.client.finish()
    complete(s, 'one', '你好。'); s.onclose?.({ code: 1006 }); await settle()
    expect(f.append).not.toHaveBeenCalled()
    if (how === 'fails') f.files[0].fail()
    await vi.advanceTimersByTimeAsync(wait); await done
    expect(f.append).toHaveBeenCalledExactlyOnceWith(['你好。'])
    expect(f.failure).not.toHaveBeenCalled()
  })
  it('waits for the file when the live model stopped writing, and ends that segment early to revive it', async () => {
    const f = fixture(); const s = await ready(f)
    f.client.audio(second()); delta(s, 'one', '螺丝')
    f.client.audio(speech(0x22, 1.9 * 48000)); delta(s, 'one', '。')
    expect(commits(s)).toHaveLength(0)
    f.client.audio(second()); f.client.audio(new Uint8Array(9600))
    expect(commits(s)).toHaveLength(1)
    complete(s, 'one', '螺丝。但')
    f.client.audio(speech()); delta(s, 'two', '后面')
    const done = f.client.finish()
    f.files[1].answer('后面。')
    await settle()
    expect(f.append).not.toHaveBeenCalled()
    f.files[0].answer('螺丝钉。但设计师不是。'); await done
    expect(f.append).toHaveBeenCalledExactlyOnceWith(['螺丝钉。但设计师不是。', '后面。'])
  })
  it('does not count punctuation as the live model keeping up', async () => {
    const f = fixture(); const s = await ready(f)
    f.client.audio(second()); delta(s, 'one', '前')
    f.client.audio(second()); delta(s, 'one', '。'); f.client.audio(second())
    const done = f.client.finish(); complete(s, 'one', '前。'); await settle()
    expect(f.append).not.toHaveBeenCalled()
    f.files[0].answer('前后'); await done
    expect(f.append).toHaveBeenCalledExactlyOnceWith(['前后'])
  })
  it('does not wait for a quiet tail after the last cut', async () => {
    const f = fixture(); const s = await ready(f)
    sentence(f, s, 'one'); f.client.audio(pause())
    f.files[0].answer('一二三四五六。'); await settle()
    await f.client.finish()
    expect(f.files).toHaveLength(1)
    expect(f.append).toHaveBeenCalledExactlyOnceWith(['一二三四五六。', ''])
  })
  it('ends a segment at a pause of a second, so Stop after it waits for nothing new', async () => {
    const f = fixture(); const s = await ready(f)
    f.client.audio(second()); delta(s, 'one', '好'); f.client.audio(second()); delta(s, 'one', '的')
    f.client.audio(new Uint8Array(2 * 48000))
    expect(commits(s)).toHaveLength(1)
    f.files[0].answer('好的。'); await settle()
    const done = f.client.finish()
    await done
    expect(f.files).toHaveLength(1)
    expect(f.append).toHaveBeenCalledExactlyOnceWith(['好的。'])
  })
  it.each([1006, 1011])('keeps every word of a recording whose connection closes with %i', async code => {
    const f = fixture(); const s = await ready(f)
    f.client.audio(speech()); delta(s, 'old', '未完')
    s.onclose?.({ code })
    expect(f.partial).toHaveBeenLastCalledWith(['未完'])
    f.client.audio(speech(0x33))
    f.client.reconnectNow(); await drain()
    const again = f.sockets[1]; again.onopen?.(); again.event('session.updated')
    // The new connection hears a new segment only. The one it missed goes to the file endpoint.
    expect(appended(again)).toHaveLength(0)
    expect(f.files[0].audio.equals(Buffer.concat([speech(), speech(0x33)]))).toBe(true)
    f.client.audio(speech(0x44)); delta(again, 'new', '后')
    expect(appended(again).equals(Buffer.from(speech(0x44)))).toBe(true)
    complete(s, 'old', '迟到')
    const done = f.client.finish()
    f.files[1].answer('后。'); await settle()
    expect(f.append).not.toHaveBeenCalled()
    f.files[0].answer('未完，补上。'); await done
    expect(f.append).toHaveBeenCalledExactlyOnceWith(['未完，补上。', '后。'])
    expect(f.failure).not.toHaveBeenCalled()
  })
  it.each(['stopped', 'spoken over'])('takes a last word too short for a preview of its own from its file if nobody heard it live (%s)', async how => {
    const f = fixture(); const s = await ready(f)
    sentence(f, s, 'one'); complete(s, 'one', '一二三四五六。'); f.files[0].answer('一二三四五六。'); await settle()
    const word = speech(0x33, 4800)
    if (how === 'spoken over') { f.client.audio(word); delta(s, 'two', '好') }
    s.onclose?.({ code: 1006 })
    if (how === 'stopped') f.client.audio(word)
    const done = f.client.finish(); await settle()
    expect(f.files).toHaveLength(2)
    expect(f.files[1].audio.subarray(0, word.length).equals(Buffer.from(word))).toBe(true)
    expect(f.append).not.toHaveBeenCalled()
    f.files[1].answer('好的。'); await done
    expect(f.append).toHaveBeenCalledExactlyOnceWith(['一二三四五六。', '好的。'])
  })
  it('asks the user to retry, instead of dropping a last short word without a trace, when its file fails too', async () => {
    const f = fixture(); const s = await ready(f)
    sentence(f, s, 'one'); complete(s, 'one', '一二三四五六。'); f.files[0].answer('一二三四五六。'); await settle()
    s.onclose?.({ code: 1006 }); f.client.audio(speech(0x33, 4800))
    const done = f.client.finish(); await settle()
    f.files[1]?.fail(); await settle(); f.files[2]?.fail(); await done
    expect(f.failure).toHaveBeenCalledExactlyOnceWith('incomplete')
    expect(f.append).not.toHaveBeenCalled()
  })
  it.each([
    ['barely begun', 4800, ['一二三四五六。', '七八九十甲乙丙', '丁']],
    ['well under way', 14400, ['一二三四五六。', '七', '八九十甲乙丙', '丁']],
  ])('previews what follows a reconnection in its own segment, after one that had %s', async (_, spoken, preview) => {
    const f = fixture(); const s = await ready(f)
    sentence(f, s, 'one'); complete(s, 'one', '一二三四五六。'); f.files[0].answer('一二三四五六。'); await settle()
    f.client.audio(speech(0x33, spoken)); delta(s, 'two', '七')
    s.onclose?.({ code: 1006 })
    f.client.reconnectNow(); await drain()
    const again = f.sockets[1]; again.onopen?.(); again.event('session.updated')
    delta(s, 'two', '迟'); complete(s, 'two', '迟到')
    // Only a connection that hears the cut word again writes it again.
    if (appended(again).length) delta(again, 'three', '七')
    sentence(f, again, 'three', '八九十甲乙丙')
    f.client.audio(second()); delta(again, 'four', '丁')
    expect(f.partial).toHaveBeenLastCalledWith(preview)
    const done = f.client.finish()
    expect(Buffer.concat(f.files.map(file => file.audio)).equals(Buffer.concat([appended(s).subarray(0, f.files[0].audio.length),
      ...spoken === 4800 ? [] : [speech(0x33, spoken)], appended(again)]))).toBe(true)
    for (const [index, file] of f.files.entries()) file.answer(preview[index] + '。')
    await done
    expect(f.append).toHaveBeenCalledExactlyOnceWith([preview[0], ...preview.slice(1).map(text => text + '。')])
  })
  it('keeps the preview when an upload fails, and asks for it again on Stop only if the live text has a hole', async () => {
    const f = fixture(); const s = await ready(f)
    sentence(f, s, 'one'); complete(s, 'one', '一二三四五六。')
    f.client.audio(second()); delta(s, 'two', '七'); f.client.audio(speech(0x22, 3 * 48000)); f.client.audio(new Uint8Array(4800))
    complete(s, 'two', '七')
    f.files[0].fail(); f.files[1].fail(); await settle()
    expect(f.partial).toHaveBeenLastCalledWith(['一二三四五六。', '七'])
    expect(f.failure).not.toHaveBeenCalled()
    const done = f.client.finish()
    expect(f.files).toHaveLength(3)
    expect(f.files[2].audio.equals(f.files[1].audio)).toBe(true)
    f.files[2].answer('七八九十'); await done
    expect(f.append).toHaveBeenCalledExactlyOnceWith(['一二三四五六。', '七八九十'])
  })
  it('keeps the preview and lets the user retry when neither text is complete', async () => {
    const f = fixture(); const s = await ready(f)
    f.client.audio(speech()); delta(s, 'a', '前')
    s.onclose?.({ code: 1006 })
    const done = f.client.finish()
    f.files[0].fail(); await settle()
    expect(f.failure).not.toHaveBeenCalled()
    f.files[1].fail(); await done
    expect(f.failure).toHaveBeenCalledExactlyOnceWith('incomplete')
    expect(f.client.incomplete).toBe(true)
    expect(f.append).not.toHaveBeenCalled()
    expect(f.changed).toHaveBeenLastCalledWith({ recording: false, pending: false, offline: false })
    const again = f.client.retry()
    expect(f.changed).toHaveBeenLastCalledWith({ recording: false, pending: true, offline: false })
    f.files[2].answer('前后'); await again
    expect(f.append).toHaveBeenCalledExactlyOnceWith(['前后'])
  })
  it.each([['stop', 30000], ['send', 15000]] as const)('gives up on both texts after %s in %i ms, and ignores late ones', async (mode, limit) => {
    vi.useFakeTimers()
    const f = fixture(); const s = await ready(f)
    f.client.audio(speech()); delta(s, 'a', '半句')
    const done = f.client.finish(mode)
    await vi.advanceTimersByTimeAsync(limit - 1)
    expect(f.failure).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1); await done
    expect(f.failure).toHaveBeenCalledExactlyOnceWith('incomplete')
    expect(f.files[0].signal.aborted).toBe(true)
    f.files[0].answer('迟到'); complete(s, 'a', '迟到'); await settle()
    expect(f.append).not.toHaveBeenCalled()
    f.client.acceptPreview()
    expect(f.append).toHaveBeenCalledExactlyOnceWith(['半句'])
  })
  it('checks the billed duration of an item against the audio sent', async () => {
    const f = fixture(); const s = await ready(f)
    for (const word of '一二三四') { f.client.audio(second()); delta(s, 'short', word) }
    const done = f.client.finish()
    acknowledge(s, 'short'); completed(s, 'short', '不全', { usage: { type: 'duration', seconds: 2 } })
    f.files[0].answer('补全了'); await done
    expect(f.append).toHaveBeenCalledExactlyOnceWith(['补全了'])
  })
  it.each(['네모', 'אב'])('does not finalize an unexpected script (%s)', async transcript => {
    const f = fixture({ languages: ['zh', 'en'] }); const s = await ready(f)
    f.client.audio(speech()); const done = f.client.finish(); complete(s, 'wrong', transcript); await settle()
    expect(f.append).not.toHaveBeenCalled()
    f.files[0].answer('方块'); await done
    expect(f.append).toHaveBeenCalledExactlyOnceWith(['方块'])
  })
  it.each([
    ['短句…… ！', '一二三四五六七八'], ['', '一二三四五六七八'],
    ['一二三四五六', '一二三四五六'],
  ])('keeps the live text if the file text is truncated (%s)', async (result, expected) => {
    const f = fixture(); const s = await ready(f)
    f.client.audio(speech()); delta(s, 'a', '一二三四五六七八')
    const done = f.client.finish()
    f.files[0].answer(result); await settle()
    complete(s, 'a', '一二三四五六七八')
    await done
    expect(f.append).toHaveBeenCalledExactlyOnceWith([expected])
  })
  it('takes the file text when the preview took Chinese for English and has more letters', async () => {
    const f = fixture(); const s = await ready(f)
    f.client.audio(speech()); delta(s, 'a', '他拜访了 Eastling to Worcester Charter District已经允许西蒙随意翻阅他们家族档案')
    const done = f.client.finish()
    f.files[0].answer('他拜访了伊斯林和罗斯柴尔德寓居，女爵允许西蒙随意翻阅他们家族档案'); await done
    expect(f.append).toHaveBeenCalledExactlyOnceWith(['他拜访了伊斯林和罗斯柴尔德寓居，女爵允许西蒙随意翻阅他们家族档案'])
  })
  it('puts a space between English segments only', async () => {
    const f = fixture(); const s = await ready(f)
    const texts = ['Meet at 3.', 'Please bring notes', ', friend.', '中文。', '42']
    for (const [index, text] of texts.entries()) {
      sentence(f, s, `item-${index}`)
      f.files[index].answer(text); complete(s, `item-${index}`, text); await settle()
    }
    await f.client.finish()
    expect(f.append).toHaveBeenCalledExactlyOnceWith(['Meet at 3.', ' Please bring notes', ', friend.', '中文。', '42'])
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
  it('says nothing for a recording without speech', async () => {
    const f = fixture(); await ready(f)
    f.client.audio(speech(0x22, 4800)); f.client.audio(new Uint8Array(48000))
    await f.client.finish()
    expect(f.transcribe).not.toHaveBeenCalled(); expect(f.append).not.toHaveBeenCalled()
  })
  it('matches commits to segments in order while the next one is already being previewed', async () => {
    const f = fixture(); const s = await ready(f)
    sentence(f, s, 'one'); sentence(f, s, 'two', '七八九十甲乙')
    acknowledge(s, 'one'); acknowledge(s, 'two'); completed(s, 'two', '第二段。'); completed(s, 'one', '第一段。')
    expect(f.partial).toHaveBeenLastCalledWith(['第一段。', '第二段。'])
    f.client.dispose()
  })
  it('does not insert the wrong item or index, and clears storage and late callbacks on cancel', async () => {
    const f = fixture(); const s = await ready(f); f.client.audio(speech())
    const done = f.client.finish()
    acknowledge(s, 'one'); complete(s, 'other', 'wrong'); completed(s, 'one', 'wrong', { content_index: 1 })
    f.client.dispose(); await done; await drain()
    complete(s, 'one', '迟到'); f.files[0].answer('迟到'); await settle()
    expect(f.files[0].signal.aborted).toBe(true)
    expect(f.append).not.toHaveBeenCalled()
  })
  it.each([
    ['a service error', (s: Socket) => s.event('error', { error: { code: 'invalid_api_key', message: 'do not expose this' } })],
    ['a closed session', (s: Socket) => s.onclose?.({ code: 1008 })],
    ['an unreadable message', (s: Socket) => s.onmessage?.({ data: 'not JSON' })],
  ])('finishes from the file after %s in the live session', async (_, breaks) => {
    const f = fixture(); const s = await ready(f); f.client.audio(speech()); delta(s, 'a', '预')
    breaks(s)
    expect(s.readyState).toBe(3)
    const done = f.client.finish(); f.files[0].answer('定稿。'); await done
    expect(f.append).toHaveBeenCalledExactlyOnceWith(['定稿。'])
    expect(f.failure).not.toHaveBeenCalled()
  })
  it('takes one segment from its file when the live model fails on that item, and keeps the session', async () => {
    const f = fixture(); const s = await ready(f); sentence(f, s, 'a'); acknowledge(s, 'a')
    s.event('conversation.item.input_audio_transcription.failed', { item_id: 'a', content_index: 0, error: { code: 'credit_balance_exhausted' } })
    f.client.audio(second()); const done = f.client.finish(); f.files[1].answer('第二段。'); await settle()
    expect(f.append).not.toHaveBeenCalled()
    f.files[0].answer('一二三四五六。'); await done
    expect(f.append).toHaveBeenCalledExactlyOnceWith(['一二三四五六。', '第二段。'])
    expect(f.sockets).toHaveLength(1)
  })
  it.each([
    [{ type: 'insufficient_quota', code: 'credit_balance_exhausted', message: 'do not expose this' }, 'credit_balance_exhausted'],
    [{ type: 'insufficient_quota', message: 'do not expose this' }, 'insufficient_quota'],
  ])('names an upstream credit refusal, which no retry can fix (%o)', async (error, reason) => {
    const f = fixture(); const s = await ready(f); f.client.audio(speech())
    s.event('error', { error })
    expect(f.failure).toHaveBeenCalledExactlyOnceWith('transcription', reason)
    expect(s.readyState).toBe(3)
  })
  it('does not issue concurrent tickets when online notifications arrive during connection', async () => {
    let resolve: ((connection: { socket: Socket; model: string; release(): void }) => void) | undefined
    const connect = vi.fn(() => new Promise<{ socket: Socket; model: string; release(): void }>(done => { resolve = done }))
    const client = new RealtimeTranscription({ connect, language: {}, files: { open: vi.fn(), transcribe: vi.fn() }, append: vi.fn(), partial: vi.fn(), changed: vi.fn(), failure: vi.fn() })
    const pending = client.start(); client.reconnectNow(); client.reconnectNow()
    expect(connect).toHaveBeenCalledOnce()
    resolve!({ socket: new Socket(), model: 'gpt-live-transcribe', release: vi.fn() }); await pending
    client.dispose()
  })
  it('stops capture after two offline minutes and still finishes from the saved audio', async () => {
    vi.useFakeTimers(); const f = fixture(); const s = await ready(f)
    s.onclose?.({ code: 1006 }); f.client.audio(speech()); await settle()
    await vi.advanceTimersByTimeAsync(120000)
    expect(f.failure).toHaveBeenCalledExactlyOnceWith('offline-timeout')
    expect(f.changed).toHaveBeenLastCalledWith(expect.objectContaining({ recording: false }))
    f.files[0].answer('补回'); await settle()
    expect(f.append).toHaveBeenCalledExactlyOnceWith(['补回'])
  })
})
describe('Recording without the live model', () => {
  const none = () => new VoiceAccessError('model_unavailable')
  const states = (f: Fixture) => f.changed.mock.calls.map(([state]) => state)
  /** Six seconds of speech and the gap that ends a segment. */
  const say = (f: Fixture) => { for (let i = 0; i < 6; i++) f.client.audio(second()); f.client.audio(new Uint8Array(9600)) }

  it('records with the file endpoint alone where the service offers no live model', async () => {
    vi.useFakeTimers()
    const f = fixture({}, { live: none() }); await f.client.start(); await settle()
    say(f); f.files[0].answer('第一段。'); await settle()
    expect(f.partial).toHaveBeenLastCalledWith(['第一段。'])
    // Longer than the offline limit: this recording is not offline.
    await vi.advanceTimersByTimeAsync(180_000)
    say(f)
    expect(f.files[1].before).toBe('第一段。')
    const done = f.client.finish(); f.files[1].answer('第二段。'); await done
    expect(f.append).toHaveBeenCalledExactlyOnceWith(['第一段。', '第二段。'])
    expect(f.failure).not.toHaveBeenCalled()
    expect(states(f).some(({ offline }) => offline)).toBe(false)
    expect(f.sockets).toHaveLength(0)
  })
  it('keeps words said before the service answers that it has no live model', async () => {
    const f = fixture({}, { live: none() }); const started = f.client.start(); f.client.audio(speech()); await started
    const done = f.client.finish(); f.files[0].answer('很短'); await done
    expect(f.append).toHaveBeenCalledExactlyOnceWith(['很短'])
  })
  it.each(['model_unavailable', 'not_offered', 'credits_exhausted'])('says so at once when the file endpoint is refused too (%s)', async reason => {
    for (const late of [false, true]) {
      const f = fixture({}, { live: none() })
      f.open.mockImplementation(async () => { if (late) await drain(); throw new VoiceAccessError(reason) })
      await f.client.start(); await drain(); await drain()
      expect(f.failure).toHaveBeenCalledExactlyOnceWith('transcription', reason)
      expect(f.changed).toHaveBeenLastCalledWith({ recording: false, pending: false, offline: false })
      expect(states(f).some(({ offline }) => offline)).toBe(false)
    }
  })
  it('does not go on when the account is refused, which holds for both endpoints', async () => {
    const f = fixture({}, { live: new VoiceAccessError('membership_required') }); await f.client.start(); await settle()
    expect(f.failure).toHaveBeenCalledExactlyOnceWith('transcription', 'membership_required')
  })
  it('keeps recording past two minutes while only the live endpoint cannot be reached', async () => {
    vi.useFakeTimers()
    const f = fixture({}, { live: new VoiceAccessError('gateway_unreachable', true) }); await f.client.start(); await settle()
    say(f); f.files[0].answer('第一段。'); await vi.advanceTimersByTimeAsync(180_000)
    expect(f.failure).not.toHaveBeenCalled()
    expect(states(f).some(({ offline }) => offline)).toBe(false)
    f.client.dispose()
  })
  it('is offline when the files fail as well, and asks again for the missing text once one gets through', async () => {
    vi.useFakeTimers()
    const f = fixture({}, { live: none() }); await f.client.start(); await settle()
    say(f); f.files[0].fail(); await settle()
    expect(states(f).at(-1)).toMatchObject({ recording: true, offline: true })
    say(f); f.files[1].answer('第二段。'); await settle()
    expect(states(f).at(-1)).toMatchObject({ recording: true, offline: false })
    f.files[2].answer('第一段。'); await settle()
    expect(f.partial).toHaveBeenLastCalledWith(['第一段。', '第二段。'])
    await vi.advanceTimersByTimeAsync(180_000)
    expect(f.failure).not.toHaveBeenCalled()
    f.client.dispose()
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

/**
 * Plays a recorded session's audio and words against a service that commits whenever asked, with the recorded words
 * going to the item being spoken. Files answer only once the client stopped waiting for those it can do without, so a
 * segment shows 甲 if the client trusted the live model and 乙 if it did not. Returns the segments with the second each one started at.
 */
async function replay(data: Trace, file = '乙'.repeat(1024)) {
  vi.useFakeTimers()
  const f = fixture()
  await f.client.start()
  let socket = f.sockets[0], clock = 0, connections = 0, item = 0, words = '', handled = 0
  const starts: number[] = []
  const answerCommits = () => {
    while (commits(socket).length > handled) {
      handled++
      complete(socket, `item-${item++}`, words)
      words = ''
    }
  }
  const timeline = [...data.frames.map(([at, steps, rms]) => [at, 'frame', steps, rms] as const), ...data.events].sort((a, b) => a[0] - b[0])
  let done: Promise<void> | undefined
  for (const [at, type, n, rms] of timeline) {
    if (done) break
    await vi.advanceTimersByTimeAsync(at - clock)
    clock = at
    switch (type) {
      case 'frame':
        f.client.audio(frame(n, rms!))
        answerCommits()
        while (starts.length <= f.files.length) starts.push(at / 1000)
        break
      case 'update':
        // A second outbound update is the recorded restart boundary.
        if (connections++) {
          socket.onclose?.({ code: 1006 })
          f.client.reconnectNow(); await settle()
          socket = f.sockets.at(-1)!
          handled = 0; item++; words = ''
        }
        socket.onopen?.(); break
      case 'updated': socket.event('session.updated'); break
      case 'commit': done = f.client.finish(); answerCommits(); break
      case 'delta': words += '甲'.repeat(n); delta(socket, `item-${item}`, '甲'.repeat(n)); break
    }
  }
  await vi.advanceTimersByTimeAsync(3000)
  for (const { answer } of f.files) answer(file)
  await done
  expect(f.failure).not.toHaveBeenCalled()
  const segments = (f.append.mock.calls[0]?.[0] ?? []) as string[]
  return { ...f, segments: segments.map((text, index) => ({ text, from: starts[index] })) }
}

describe('Recorded gateway events', () => {
  it.each([['stalled', 22.7], ['conversation', 10.4]] as const)('never trusts the live text after it stalled in %s', async (name, stalled) => {
    const { segments } = await replay(trace(name))
    const after = segments.filter(({ from }) => from > stalled)
    expect(after.length).toBeGreaterThan(5)
    expect(after.filter(({ text }) => text.includes('甲'))).toEqual([])
  })
  it.each(['interrupted', 'restarted'])('takes the segment a new session interrupted from its file in %s', async name => {
    const { segments, sockets } = await replay(trace(name))
    expect(sockets).toHaveLength(2)
    expect(segments.some(({ text }) => text.includes('乙'))).toBe(true)
    expect(segments.some(({ text }) => text.includes('甲'))).toBe(true)
  })
  it('takes words followed by instrumental music from the files', async () => {
    const { segments } = await replay(trace('instrumental-tail'))
    expect(segments.at(-1)!.text).toContain('乙')
  })
  it('keeps an instrumental recording empty after empty file responses', async () => {
    const { append, transcribe } = await replay(trace('instrumental'), '')
    expect(transcribe).toHaveBeenCalled()
    expect(append).not.toHaveBeenCalled()
  })
})
