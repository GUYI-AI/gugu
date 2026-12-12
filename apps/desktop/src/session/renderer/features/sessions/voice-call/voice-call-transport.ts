import { unwrapPayload } from '@gugu/core/cloud/payload'
import { callDeviceRpc, subscribeDeviceRpcEvents } from '@/lib/deviceRpc'
import {
  streamingAsrChannel, voiceCallAudioChannel, voiceCallChannel, voiceCallChunkSize, voiceCallDeviceFrame, voiceCallDeviceRpc,
  voiceCallMaxPcmBytes, voiceCallPcmFrameBytes,
  type VoiceCallAudio, type VoiceCallDeviceRequest, type VoiceCallRequest,
} from '../../../../../../shared/agent-voice-call'

export interface VoiceCallTransport {
  request<T = void>(request: VoiceCallRequest, signal?: AbortSignal): Promise<T>
  startRecognition?(id: string): Promise<void>
  sendRecognition?(id: string, pcm: Uint8Array, final: boolean): Promise<{ text: string } | undefined>
  cancelRecognition?(id: string): void
  subscribeAudio(listener: (audio: VoiceCallAudio) => void): () => void
}

export const desktopVoiceCallTransport: VoiceCallTransport = {
  async request<T>(request: VoiceCallRequest, signal?: AbortSignal) {
    const api = window.electronAPI
    if (!api) throw new Error('Voice call unavailable')
    const pending = api.invoke(voiceCallChannel, request) as Promise<T>
    if (!signal) return await pending
    if (signal.aborted) {
      if (request.type === 'transcribe' || request.type === 'synthesize') {
        void api.invoke(voiceCallChannel, { type: 'cancel', id: request.id }).catch(() => {})
      }
      throw signal.reason ?? new DOMException('Voice request canceled', 'AbortError')
    }
    return await new Promise<T>((resolve, reject) => {
      const abort = () => {
        if (request.type === 'transcribe' || request.type === 'synthesize') {
          void api.invoke(voiceCallChannel, { type: 'cancel', id: request.id }).catch(() => {})
        }
        reject(signal.reason ?? new DOMException('Voice request canceled', 'AbortError'))
      }
      signal.addEventListener('abort', abort, { once: true })
      void pending.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
    })
  },
  startRecognition: async id => { await window.electronAPI!.invoke(streamingAsrChannel, { type: 'start', id }) },
  sendRecognition: async (id, pcm, final) => await window.electronAPI!.invoke(streamingAsrChannel,
    { type: 'audio', id, pcm, final }) as { text: string } | undefined,
  cancelRecognition: id => { void window.electronAPI!.invoke(streamingAsrChannel, { type: 'cancel', id }).catch(() => {}) },
  subscribeAudio: listener => window.electronAPI!.eventOn(voiceCallAudioChannel, data => listener(data as VoiceCallAudio)),
}

export function deviceVoiceCallTransport(deviceId: string): VoiceCallTransport {
  const streams = new Map<string, { received: number; bytes: number; failed: boolean }>()
  async function ask<T>(message: VoiceCallDeviceRequest, signal?: AbortSignal, timeoutMs = 5_000): Promise<T> {
    const response = await callDeviceRpc<T>(deviceId, voiceCallDeviceRpc, message, { timeoutMs, signal })
    if (response.error) throw new Error(response.error.message)
    return response.result as T
  }

  return {
    async request<T>(request: VoiceCallRequest, signal?: AbortSignal): Promise<T> {
      if (request.type === 'transcribe') {
        try {
          for (let offset = 0; offset < request.wavBase64.length; offset += voiceCallChunkSize) {
            const chunk = request.wavBase64.slice(offset, offset + voiceCallChunkSize)
            await ask({ type: 'upload', id: request.id, offset, chunk }, signal)
          }
          return await ask<T>({ type: 'recognize', id: request.id, length: request.wavBase64.length }, signal, 18_000)
        } catch (error) {
          void ask({ type: 'cancel', id: request.id }).catch(() => {})
          throw error
        }
      }
      if (request.type !== 'synthesize') return ask<T>(request, signal)
      const stream = { received: 0, bytes: 0, failed: false }
      streams.set(request.id, stream)
      try {
        const expected = await ask<number>(request, signal, 18_000)
        if (stream.failed || !expected || stream.received !== expected) throw new Error('Incomplete voice audio')
        return undefined as T
      } catch (error) {
        void ask({ type: 'cancel', id: request.id }).catch(() => {})
        throw error
      } finally {
        streams.delete(request.id)
      }
    },
    subscribeAudio: listener => subscribeDeviceRpcEvents(deviceId, payload => {
      const frame = unwrapPayload(payload)
      if (frame.type !== voiceCallDeviceFrame || typeof frame.id !== 'string') return
      const stream = streams.get(frame.id)
      if (!stream || stream.failed) return
      if (frame.sequence !== stream.received || frame.sampleRate !== 24_000 || typeof frame.pcm !== 'string' ||
        frame.pcm.length > voiceCallPcmFrameBytes / 3 * 4) {
        stream.failed = true
        return
      }
      try {
        const pcm = Uint8Array.from(atob(frame.pcm), byte => byte.charCodeAt(0))
        if (!pcm.length || pcm.length % 2 || stream.bytes + pcm.length > voiceCallMaxPcmBytes) throw new Error('Invalid PCM')
        stream.received++
        stream.bytes += pcm.length
        listener({ id: frame.id, pcm, sampleRate: frame.sampleRate })
      } catch {
        stream.failed = true
      }
    }),
  }
}
