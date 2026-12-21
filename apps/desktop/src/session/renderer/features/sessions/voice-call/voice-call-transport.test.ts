import { beforeEach, describe, expect, it, vi } from 'vitest'
import { realtimeVoiceEvents, voiceCallChunkSize, voiceCallDeviceFrame, voiceCallDeviceRpc } from '../../../../../../shared/agent-voice-call'
import { desktopVoiceCallTransport, deviceVoiceCallTransport } from './voice-call-transport'

const rpc = vi.hoisted(() => ({ call: vi.fn(), subscribe: vi.fn() }))
vi.mock('@/lib/deviceRpc', () => ({ callDeviceRpc: rpc.call, subscribeDeviceRpcEvents: rpc.subscribe }))

let emit: (event: unknown) => void
beforeEach(() => {
  rpc.call.mockReset()
  rpc.subscribe.mockReset().mockImplementation((_deviceId, listener) => { emit = listener; return () => {} })
})

describe('device voice call transport', () => {
  it('isolates realtime audio across reconnects and closes on a missing frame', async () => {
    rpc.call.mockResolvedValue({ result: true })
    const transport = deviceVoiceCallTransport('mac')
    const listener = vi.fn()
    transport.subscribeRealtime!(listener)
    const start = { type: 'start', id: 'call', preferences: { speaker: 'default', rate: 0 } } as const
    await transport.realtime!(start)
    const oldStream = rpc.call.mock.calls[0][2].streamId
    await transport.realtime!(start)
    const streamId = rpc.call.mock.calls[1][2].streamId
    const frame = { type: realtimeVoiceEvents, id: 'call', sequence: 0, event: { type: 'audio', pcm: 'AQI=' } }
    emit({ ...frame, streamId: oldStream })
    expect(listener).not.toHaveBeenCalled()
    emit({ ...frame, streamId })
    expect(listener).toHaveBeenCalledWith({ id: 'call', event: { type: 'audio', pcm: Uint8Array.of(1, 2) } })
    emit({ ...frame, streamId, sequence: 2 })
    expect(listener).toHaveBeenLastCalledWith({ id: 'call', event: { type: 'closed' } })
    await transport.realtime!({ type: 'audio', id: 'call', pcm: Uint8Array.of(1, 2) })
    expect(rpc.call.mock.calls[2][2]).toEqual({ type: 'realtime', streamId, command: { type: 'audio', id: 'call', pcm: 'AQI=' } })
  })

  it('uploads consecutive bounded chunks before starting recognition', async () => {
    rpc.call.mockResolvedValueOnce({}).mockResolvedValueOnce({}).mockResolvedValueOnce({ result: { text: '你好' } })
    const transport = deviceVoiceCallTransport('mac')
    const signal = new AbortController().signal
    const wavBase64 = 'A'.repeat(voiceCallChunkSize) + 'QQ=='
    await expect(transport.request({ type: 'transcribe', id: 'clip', wavBase64 }, signal)).resolves.toEqual({ text: '你好' })
    expect(rpc.call.mock.calls.map(([device, method, message]) => [device, method, message.type, message.offset ?? message.length])).toEqual([
      ['mac', voiceCallDeviceRpc, 'upload', 0],
      ['mac', voiceCallDeviceRpc, 'upload', voiceCallChunkSize],
      ['mac', voiceCallDeviceRpc, 'recognize', wavBase64.length],
    ])
    expect(rpc.call.mock.calls[0]?.[3].signal).toBe(signal)
  })

  it('cancels a partially uploaded clip if a chunk fails', async () => {
    rpc.call.mockResolvedValueOnce({ error: { message: 'offline' } }).mockResolvedValueOnce({})
    const transport = deviceVoiceCallTransport('mac')
    await expect(transport.request({ type: 'transcribe', id: 'clip', wavBase64: 'AAAA' })).rejects.toThrow('offline')
    expect(rpc.call.mock.calls.map(([, , message]) => message.type)).toEqual(['upload', 'cancel'])
  })

  it('relays PCM immediately and checks the final frame count', async () => {
    const transport = deviceVoiceCallTransport('mac')
    const listener = vi.fn()
    transport.subscribeAudio(listener)
    rpc.call.mockImplementationOnce(async () => {
      emit({ payload: { type: voiceCallDeviceFrame, id: 'tts', sequence: 0, pcm: 'AQI=', sampleRate: 24_000 } })
      expect(listener).toHaveBeenCalledWith({ id: 'tts', pcm: Uint8Array.of(1, 2), sampleRate: 24_000 })
      return { result: 1 }
    })
    await expect(transport.request({ type: 'synthesize', id: 'tts', text: '你好' })).resolves.toBeUndefined()
  })

  it('does not play later frames when the stream has a gap', async () => {
    const transport = deviceVoiceCallTransport('mac')
    const listener = vi.fn()
    transport.subscribeAudio(listener)
    rpc.call.mockImplementationOnce(async () => {
      emit({ type: voiceCallDeviceFrame, id: 'tts', sequence: 1, pcm: 'AQI=', sampleRate: 24_000 })
      return { result: 2 }
    }).mockResolvedValueOnce({})
    await expect(transport.request({ type: 'synthesize', id: 'tts', text: '你好' })).rejects.toThrow('Incomplete voice audio')
    expect(listener).not.toHaveBeenCalled()
    expect(rpc.call.mock.calls.at(-1)?.[2]).toEqual({ type: 'cancel', id: 'tts' })
  })
})


describe('desktop voice call transport', () => {
  it('cancels the backend request when its signal aborts', async () => {
    const invoke = vi.fn().mockImplementation((_channel: string, request: { type: string }) => {
      if (request.type === 'cancel') return Promise.resolve()
      return new Promise(() => {})
    })
    vi.stubGlobal('window', { electronAPI: { invoke } })
    const controller = new AbortController()
    const pending = desktopVoiceCallTransport.request({ type: 'transcribe', id: 'clip', wavBase64: 'AAAA' }, controller.signal)
    controller.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    expect(invoke.mock.calls.map(([, request]) => request)).toEqual([
      { type: 'transcribe', id: 'clip', wavBase64: 'AAAA' },
      { type: 'cancel', id: 'clip' },
    ])
    vi.unstubAllGlobals()
  })
})
