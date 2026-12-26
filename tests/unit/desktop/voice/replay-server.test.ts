import { afterEach, expect, it } from 'vitest'
import { WebSocketServer } from 'ws'
import { RealtimeTranscription } from '../../../../apps/desktop/src/lib/voice/realtime-transcription'

const servers: WebSocketServer[] = []
afterEach(async () => { for (const server of servers.splice(0)) { server.clients.forEach(socket => socket.terminate()); await new Promise<void>(resolve => server.close(() => resolve())) } })
it('replays the browser handshake and OpenAI wire events over a real local WebSocket', async () => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0, handleProtocols: protocols => protocols.has('realtime') ? 'realtime' : false })
  servers.push(server)
  await new Promise<void>(resolve => server.on('listening', resolve))
  const frames: Uint8Array[] = [], requestPaths: string[] = []
  server.on('connection', (socket, request) => {
    requestPaths.push(request.url!)
    expect(request.headers['sec-websocket-protocol']).toContain('openai-insecure-api-key.fixture-only')
    socket.on('message', data => {
      const event = JSON.parse(data.toString())
      if (event.type === 'session.update') {
        expect(event.session.audio.input).toEqual({ format: { type: 'audio/pcm', rate: 24000 }, transcription: { model: 'gpt-4o-transcribe' }, turn_detection: null })
        socket.send(JSON.stringify({ type: 'session.updated' }))
      } else if (event.type === 'input_audio_buffer.append') frames.push(Buffer.from(event.audio, 'base64'))
      else if (event.type === 'input_audio_buffer.commit') {
        socket.send(JSON.stringify({ type: 'input_audio_buffer.committed', item_id: 'item-1' }))
        socket.send(JSON.stringify({ type: 'conversation.item.input_audio_transcription.delta', item_id: 'item-1', content_index: 0, delta: '语音' }))
        socket.send(JSON.stringify({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'item-1', content_index: 0, transcript: '语音输入。' }))
      }
    })
  })
  const address = server.address() as { port: number }
  const finals: string[] = [], partials: string[] = []
  const client = new RealtimeTranscription({ connect: async () => ({ socket: new WebSocket(`ws://127.0.0.1:${address.port}/v1/realtime?model=gpt-4o-transcribe`, ['realtime', 'openai-insecure-api-key.fixture-only']), model: 'gpt-4o-transcribe', release() {} }),
    language: {},
    files: { open: async () => {}, transcribe: async () => { throw new Error('offline') } },
    append: segments => finals.push(...segments), partial: segments => partials.push(...segments), changed() {}, failure: kind => { throw new Error(kind) } })
  try {
    await client.start(); client.audio(new Uint8Array(14400).fill(7)); await client.finish()
    expect(finals).toEqual(['语音输入。']); expect(partials).toContain('语音')
    expect(Buffer.concat(frames)).toEqual(Buffer.alloc(14400, 7))
    expect(requestPaths).toEqual(['/v1/realtime?model=gpt-4o-transcribe'])
  } finally { client.dispose() }
})
