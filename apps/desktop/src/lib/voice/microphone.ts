export interface MicrophoneCapture { stop(): Promise<void>; mute?(muted: boolean): void }

/** Permission is requested only on the person's microphone click. */
export async function captureMicrophone(signal: AbortSignal, audio: (pcm: Uint8Array, level: number) => void, failed?: () => void, callContext?: AudioContext): Promise<MicrophoneCapture> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, ...(callContext && { autoGainControl: true }) }, video: false })
  if (signal.aborted) { stream.getTracks().forEach(track => track.stop()); throw new DOMException('Cancelled', 'AbortError') }
  let context: AudioContext | undefined
  let source: MediaStreamAudioSourceNode | undefined, worklet: AudioWorkletNode | undefined
  let stopPromise: Promise<void> | undefined
  let ended: (() => void) | undefined
  const cleanup = async () => {
    stream.getTracks().forEach(track => { if (ended) track.removeEventListener('ended', ended); track.stop() })
    source?.disconnect(); worklet?.disconnect()
    if (worklet) worklet.onprocessorerror = null
    if (!callContext && context && context.state !== 'closed') await context.close()
  }
  try {
    const requiredRate = callContext ? 16000 : 24000
    context = callContext ?? new AudioContext({ sampleRate: requiredRate })
    // Older engines may ignore the requested rate. The worklet only downsamples.
    if (context.sampleRate < requiredRate) throw new DOMException('Audio context rate below ' + requiredRate / 1000 + ' kHz', 'NotSupportedError')
    await context.audioWorklet.addModule(new URL('./pcm-worklet.mjs', import.meta.url).href)
    if (signal.aborted) throw new DOMException('Cancelled', 'AbortError')
    worklet = new AudioWorkletNode(context, 'gugu-dictation-pcm', { processorOptions: { call: !!callContext } })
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
    return { stop, mute(muted) { for (const track of stream.getTracks()) track.enabled = !muted } }
  } catch (error) { await cleanup(); throw error }
}
