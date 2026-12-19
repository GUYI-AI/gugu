export interface MicrophoneCapture { stop(): Promise<void> }

/** Permission is requested only on the person's microphone click. */
export async function captureMicrophone(signal: AbortSignal, audio: (pcm: Uint8Array, level: number) => void, failed?: () => void): Promise<MicrophoneCapture> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true }, video: false })
  if (signal.aborted) { stream.getTracks().forEach(track => track.stop()); throw new DOMException('Cancelled', 'AbortError') }
  let context: AudioContext | undefined
  let source: MediaStreamAudioSourceNode | undefined, worklet: AudioWorkletNode | undefined
  let stopPromise: Promise<void> | undefined
  let ended: (() => void) | undefined
  const cleanup = async () => {
    stream.getTracks().forEach(track => { if (ended) track.removeEventListener('ended', ended); track.stop() })
    source?.disconnect(); worklet?.disconnect()
    if (worklet) worklet.onprocessorerror = null
    if (context && context.state !== 'closed') await context.close()
  }
  try {
    context = new AudioContext({ sampleRate: 24000 })
    // Older engines may ignore the requested rate. The worklet only downsamples.
    if (context.sampleRate < 24000) throw new DOMException('Audio context rate below 24 kHz', 'NotSupportedError')
    await context.audioWorklet.addModule(new URL('./pcm-worklet.mjs', import.meta.url).href)
    if (signal.aborted) throw new DOMException('Cancelled', 'AbortError')
    worklet = new AudioWorkletNode(context, 'gugu-dictation-pcm')
    source = context.createMediaStreamSource(stream)
    const node = worklet
    let acknowledge: (() => void) | undefined
    node.port.onmessage = (event: MessageEvent<{ pcm?: ArrayBuffer; level: number; stopped?: boolean }>) => {
      if (event.data.pcm && !signal.aborted) audio(new Uint8Array(event.data.pcm), event.data.level)
      if (event.data.stopped) acknowledge?.()
    }
    // Silent output keeps the worklet processing; microphone audio is never played back.
    source.connect(node); node.connect(context.destination)
    await context.resume()
    const stop = () => {
      if (stopPromise) return stopPromise
      source?.disconnect()
      signal.removeEventListener('abort', abort)
      stopPromise = (async () => { try {
        await new Promise<void>(resolve => {
          const timer = setTimeout(resolve, 500)
          acknowledge = () => { clearTimeout(timer); resolve() }
          node.port.postMessage('stop')
        })
      } finally { await cleanup() } })()
      return stopPromise
    }
    const unexpected = () => { void stop().then(() => failed?.(), () => failed?.()) }
    const abort = () => { void stop().catch(() => failed?.()) }
    ended = unexpected
    stream.getTracks().forEach(track => track.addEventListener('ended', unexpected, { once: true }))
    node.onprocessorerror = unexpected
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) await stop()
    return { stop }
  } catch (error) { await cleanup(); throw error }
}
