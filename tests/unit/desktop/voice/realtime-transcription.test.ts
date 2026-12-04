import { afterEach, describe, expect, it, vi } from 'vitest'
import { RealtimeTranscription, type VoiceSocket } from '../../../../apps/desktop/src/lib/voice/realtime-transcription'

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
function fixture() {
  const sockets: Socket[] = []
  const saved = new Map<string, Uint8Array>()
  const append = vi.fn(), partial = vi.fn(), failure = vi.fn(), changed = vi.fn()
  const client = new RealtimeTranscription({
    connect: async () => { const socket = new Socket(); sockets.push(socket); return { socket, release: vi.fn() } },
    journal: { save: async (id, audio) => { saved.set(id, audio) }, remove: async id => { saved.delete(id) }, clear: async () => { saved.clear() } },
    append, partial, failure, changed,
  })
  return { client, sockets, saved, append, partial, failure, changed }
}
async function settle() { for (let i = 0; i < 12; i++) await Promise.resolve() }
async function ready(f: ReturnType<typeof fixture>) {
  await f.client.start(); const socket = f.sockets.at(-1)!
  socket.onopen?.(); socket.event('session.updated'); return socket
}
const audio = new Uint8Array(96000)
afterEach(() => vi.useRealTimers())
describe('Realtime dictation', () => {
  it('waits for session.updated, commits PCM turns and keeps partials out of the editable draft', async () => {
    const f = fixture(); await f.client.start(); const s = f.sockets[0]; s.onopen?.()
    f.client.audio(audio); await settle()
    expect(s.sent.map(e => e.type)).toEqual(['session.update'])
    s.event('session.updated'); await settle()
    expect(s.sent.filter(e => e.type === 'input_audio_buffer.append')).toHaveLength(20)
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
    f.client.audio(audio.slice().fill(1)); await settle(); s.event('input_audio_buffer.committed', { item_id: 'one' })
    s.event('conversation.item.input_audio_transcription.completed', { item_id: 'one', content_index: 0, transcript: '已完成。' }); await settle()
    f.client.audio(audio.slice().fill(2)); await settle(); s.event('input_audio_buffer.committed', { item_id: 'two' })
    s.event('conversation.item.input_audio_transcription.delta', { item_id: 'two', content_index: 0, delta: '未完' })
    s.onclose?.({ code: closeCode }); f.client.audio(audio.slice().fill(3)); await settle()
    expect(f.saved.size).toBe(2)
    await vi.advanceTimersByTimeAsync(1000); const again = f.sockets[1]; again.onopen?.(); again.event('session.updated'); await settle()
    const replayedAudio = () => Buffer.concat(again.sent.filter(e => e.type === 'input_audio_buffer.append').map(e => Buffer.from(e.audio as string, 'base64')))
    expect(replayedAudio()).toEqual(Buffer.alloc(audio.length, 2))
    // A delayed event from the old socket must not finalize the replayed turn.
    s.event('conversation.item.input_audio_transcription.completed', { item_id: 'two', content_index: 0, transcript: '旧事件' })
    again.event('input_audio_buffer.committed', { item_id: 'new' })
    again.event('conversation.item.input_audio_transcription.completed', { item_id: 'new', content_index: 0, transcript: '补回。' }); await settle()
    expect(replayedAudio()).toEqual(Buffer.concat([Buffer.alloc(audio.length, 2), Buffer.alloc(audio.length, 3)]))
    expect(f.append.mock.calls).toEqual([['已完成。'], ['补回。']])
    expect(f.failure).not.toHaveBeenCalled(); f.client.dispose()
  })
  it('stop commits the tail, waits for completion; cancel removes local audio and invalidates late events', async () => {
    const f = fixture(); const s = await ready(f); f.client.audio(new Uint8Array(12000)); await settle()
    let done = false; void f.client.finish().then(() => { done = true }); await settle(); expect(done).toBe(false)
    s.event('input_audio_buffer.committed', { item_id: 'tail' })
    s.event('conversation.item.input_audio_transcription.completed', { item_id: 'tail', content_index: 0, transcript: '尾句' }); await settle()
    expect(done).toBe(true); expect(s.readyState).toBe(3)
    const g = fixture(); const t = await ready(g); g.client.audio(audio); await settle(); g.client.dispose(); await settle()
    t.event('conversation.item.input_audio_transcription.completed', { item_id: 'late', transcript: '迟到' })
    expect(g.append).not.toHaveBeenCalled(); expect(g.saved.size).toBe(0)
  })
  it('does not accept a different item or content index and terminates on a server error', async () => {
    const f = fixture(); const s = await ready(f); f.client.audio(audio); await settle()
    s.event('input_audio_buffer.committed', { item_id: 'one' })
    s.event('conversation.item.input_audio_transcription.completed', { item_id: 'other', content_index: 0, transcript: 'wrong' })
    s.event('conversation.item.input_audio_transcription.completed', { item_id: 'one', content_index: 1, transcript: 'wrong' })
    expect(f.append).not.toHaveBeenCalled()
    s.event('error', { error: { code: 'invalid_api_key', message: 'do not expose this' } }); await settle()
    expect(f.failure).toHaveBeenCalledExactlyOnceWith('transcription'); expect(s.readyState).toBe(3)
    f.client.dispose()
  })
  it('retains transcription events that arrive before their committed item identifier', async () => {
    const f = fixture(); const s = await ready(f); f.client.audio(audio); await settle()
    s.event('conversation.item.input_audio_transcription.delta', { item_id: 'early', content_index: 0, delta: '提前' })
    s.event('conversation.item.input_audio_transcription.completed', { item_id: 'early', content_index: 0, transcript: '提前完成。' })
    expect(f.append).not.toHaveBeenCalled()
    s.event('input_audio_buffer.committed', { item_id: 'early' }); await settle()
    expect(f.append).toHaveBeenCalledExactlyOnceWith('提前完成。')
    f.client.dispose()
  })
  it('does not issue concurrent tickets when online notifications arrive during connection', async () => {
    let resolve: ((connection: { socket: Socket; release(): void }) => void) | undefined
    const connect = vi.fn(() => new Promise<{ socket: Socket; release(): void }>(done => { resolve = done }))
    const client = new RealtimeTranscription({ connect, journal: { save: async () => {}, remove: async () => {}, clear: async () => {} }, append: vi.fn(), partial: vi.fn(), changed: vi.fn(), failure: vi.fn() })
    const pending = client.start(); client.reconnectNow(); client.reconnectNow()
    expect(connect).toHaveBeenCalledOnce()
    resolve!({ socket: new Socket(), release: vi.fn() }); await pending
    client.dispose()
  })
  it('stops capture after two offline minutes, keeps the draft and local pending turn', async () => {
    vi.useFakeTimers(); const f = fixture(); const s = await ready(f)
    s.onclose?.({ code: 1006 }); f.client.audio(audio); await settle()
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
  it('sends the prompt it is given with the transcription model, and no prompt otherwise', async () => {
    const opened = async (prompt?: string) => {
      const socket = new Socket()
      const client = new RealtimeTranscription({ connect: async () => ({ socket, release: vi.fn() }), journal: { save: async () => {}, remove: async () => {}, clear: async () => {} },
        append: vi.fn(), partial: vi.fn(), changed: vi.fn(), failure: vi.fn(), prompt })
      await client.start(); socket.onopen?.(); client.dispose()
      return (socket.sent[0] as { session: { audio: { input: { transcription: unknown } } } }).session.audio.input.transcription
    }
    expect(await opened('用简体中文转写')).toEqual({ model: 'gpt-4o-transcribe', prompt: '用简体中文转写' })
    expect(await opened()).toEqual({ model: 'gpt-4o-transcribe' })
  })
})
