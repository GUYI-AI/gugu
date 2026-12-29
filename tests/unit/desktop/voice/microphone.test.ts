// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { captureMicrophone } from '../../../../apps/desktop/src/lib/voice/microphone'
afterEach(() => vi.unstubAllGlobals())
it('closes tracks if permission resolves after cancellation, without opening an audio context', async () => {
  const stop = vi.fn(), context = vi.fn()
  let allow: ((value: unknown) => void) | undefined
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn(() => new Promise(resolve => { allow = resolve })) } })
  vi.stubGlobal('AudioContext', context)
  const abort = new AbortController()
  const pending = captureMicrophone(abort.signal, vi.fn())
  abort.abort(); allow!({ getTracks: () => [{ stop }] })
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  expect(stop).toHaveBeenCalledOnce(); expect(context).not.toHaveBeenCalled()
})
it('requests only audio and reports a real permission denial', async () => {
  const getUserMedia = vi.fn().mockRejectedValue(new DOMException('Denied', 'NotAllowedError'))
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } })
  await expect(captureMicrophone(new AbortController().signal, vi.fn())).rejects.toMatchObject({ name: 'NotAllowedError' })
  expect(getUserMedia).toHaveBeenCalledExactlyOnceWith({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true }, video: false })
})
it('stops the granted stream and surfaces an unsupported context rate', async () => {
  const stop = vi.fn()
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop }] }) } })
  vi.stubGlobal('AudioContext', class { constructor() { throw new DOMException('Unsupported rate', 'NotSupportedError') } })
  await expect(captureMicrophone(new AbortController().signal, vi.fn())).rejects.toMatchObject({ name: 'NotSupportedError' })
  expect(stop).toHaveBeenCalledOnce()
})
it('closes the track and context if the browser ignores the request and returns 16 kHz', async () => {
  const stop = vi.fn(), close = vi.fn(), addModule = vi.fn(), audio = vi.fn()
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop }] }) } })
  vi.stubGlobal('AudioContext', class {
    sampleRate = 16000
    audioWorklet = { addModule }
    close = close
  })
  await expect(captureMicrophone(new AbortController().signal, audio)).rejects.toMatchObject({ name: 'NotSupportedError' })
  expect(stop).toHaveBeenCalledOnce()
  expect(close).toHaveBeenCalledOnce()
  expect(addModule).not.toHaveBeenCalled()
  expect(audio).not.toHaveBeenCalled()
})
it('requests a 24 kHz context, flushes the last frame and closes the microphone once', async () => {
  const track = { stop: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn() }
  const source = { connect: vi.fn(), disconnect: vi.fn() }
  const port = { onmessage: null as null | ((event: MessageEvent) => void), postMessage: vi.fn() }
  const close = vi.fn(), disconnect = vi.fn(), audio = vi.fn()
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [track] }) } })
  const context = vi.fn()
  vi.stubGlobal('AudioContext', class {
    sampleRate = 24000
    constructor(options?: AudioContextOptions) { context(options) }
    audioWorklet = { addModule: async () => {} }; destination = {}; state = 'running'
    createMediaStreamSource() { return source }
    resume = async () => {}; close = close
  })
  vi.stubGlobal('AudioWorkletNode', class { port = port; connect = vi.fn(); disconnect = disconnect })
  const microphone = await captureMicrophone(new AbortController().signal, audio)
  const first = microphone.stop(), second = microphone.stop()
  expect(second).toBe(first)
  port.onmessage!(new MessageEvent('message', { data: { pcm: new ArrayBuffer(48), level: .2 } }))
  port.onmessage!(new MessageEvent('message', { data: { stopped: true } }))
  await Promise.all([first, second])
  expect(context).toHaveBeenCalledExactlyOnceWith({ sampleRate: 24000 })
  expect(audio).toHaveBeenCalledOnce(); expect(track.stop).toHaveBeenCalledOnce()
  expect(close).toHaveBeenCalledOnce(); expect(disconnect).toHaveBeenCalledOnce()
})
