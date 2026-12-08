import { beforeEach, describe, expect, it, vi } from 'vitest'
import { voiceCallChunkSize, voiceCallDeviceFrame, voiceCallDeviceRpc } from '../../../../../../shared/agent-voice-call'
import { deviceVoiceCallTransport } from './voice-call-transport'

const rpc = vi.hoisted(() => ({ call: vi.fn(), subscribe: vi.fn() }))
vi.mock('@/lib/deviceRpc', () => ({ callDeviceRpc: rpc.call, subscribeDeviceRpcEvents: rpc.subscribe }))

let emit: (event: unknown) => void
beforeEach(() => {
  rpc.call.mockReset()
  rpc.subscribe.mockReset().mockImplementation((_deviceId, listener) => { emit = listener; return () => {} })
})

describe('device voice call transport', () => {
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
