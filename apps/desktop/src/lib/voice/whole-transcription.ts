import { gatewayVoiceInvoke, VoiceAccessError, type VoiceAccessInvoke } from './voice-access'

const ROUTE = '/v1/audio/transcriptions'
const MODEL = 'gpt-transcribe'
export const BYTES_PER_SECOND = 24000 * 2
const TARGET_BYTES = 8 * 60 * BYTES_PER_SECOND
const MAX_BYTES = 25_000_000 - 44

/** PCM16 mono WAV. Avoid copying all previous samples on every microphone callback. */
function wav(frames: Uint8Array[], bytes: number) {
  const data = new Uint8Array(44 + bytes)
  const view = new DataView(data.buffer)
  const tag = (at: number, text: string) => data.set(new TextEncoder().encode(text), at)
  tag(0, 'RIFF'); view.setUint32(4, bytes + 36, true); tag(8, 'WAVEfmt ')
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true)
  view.setUint32(24, 24000, true); view.setUint32(28, BYTES_PER_SECOND, true)
  view.setUint16(32, 2, true); view.setUint16(34, 16, true)
  tag(36, 'data'); view.setUint32(40, bytes, true)
  let offset = 44
  for (const frame of frames) { data.set(frame, offset); offset += frame.length }
  return new File([data], 'dictation.wav', { type: 'audio/wav' })
}

/** Only the active draft owns these samples. Split long uploads near eight minutes, at a pause. */
export class Recording {
  private frames: Uint8Array[] = []
  private breaks: number[] = []
  private bytes = 0
  private quiet = 0
  private lastPause = 0
  private totalBytes = 0
  private readonly transcripts: string[] = []

  get durationMs() { return this.totalBytes * 1000 / BYTES_PER_SECOND }

  add(frame: Uint8Array, voiced: number) {
    this.totalBytes += frame.length
    this.quiet = voiced ? 0 : this.quiet + frame.length
    if (this.quiet >= BYTES_PER_SECOND * 0.3) this.lastPause = this.frames.length - 1
    if (this.bytes + frame.length > MAX_BYTES || (this.bytes >= TARGET_BYTES && this.lastPause === this.frames.length - 1)) {
      const previous = this.breaks.at(-1) ?? 0
      const end = this.lastPause > previous ? this.lastPause : this.frames.length
      this.breaks.push(end)
      this.bytes = this.frames.slice(end).reduce((n, chunk) => n + chunk.length, 0)
      this.lastPause = 0
    }
    this.frames.push(frame)
    this.bytes += frame.length
  }
  *files(skip = 0) {
    let start = skip ? this.breaks[skip - 1] : 0
    for (const end of [...this.breaks, this.frames.length].slice(skip)) {
      const frames = this.frames.slice(start, end)
      if (frames.length) yield wav(frames, frames.reduce((n, frame) => n + frame.length, 0))
      start = end
    }
  }
  /** Upload in order. Only a successful response advances the retry position. */
  async transcribe(upload: (file: File) => Promise<string>, signal: AbortSignal) {
    for (const file of this.files(this.transcripts.length)) {
      const text = await upload(file)
      signal.throwIfAborted()
      this.transcripts.push(text)
    }
    const result = this.transcripts.join('')
    // An empty result with a live preview is retryable. Don't reuse an empty response forever.
    if (!result.trim()) this.transcripts.length = 0
    return result
  }
  clear() {
    this.frames = []; this.breaks = []; this.transcripts.length = 0
    this.totalBytes = this.bytes = this.quiet = this.lastPause = 0
  }
}

export type RecoverRecording = (recording: Recording, signal: AbortSignal) => Promise<string>

/** Same account, ticket purpose and model as the desktop audio transcription tool. */
export function wholeTranscriber(userId: string | undefined, language?: string, invoke: VoiceAccessInvoke = body => gatewayVoiceInvoke(body, userId)): RecoverRecording {
  return async (recording, signal) => {
    const ticket = { purpose: 'account_tools', session_id: crypto.randomUUID() }
    signal.throwIfAborted()
    const result = await invoke({ ...ticket, action: 'issue' })
    try {
      signal.throwIfAborted()
      const routes = result.callable_routes as Record<string, string[]> | undefined
      if (result.spend_blocked || !routes?.[ROUTE]?.includes(MODEL) || result.session_id !== ticket.session_id ||
        typeof result.token !== 'string' || !result.token || typeof result.relay_url !== 'string' ||
        new URL(result.relay_url).protocol !== 'https:') throw new VoiceAccessError('unavailable')
      const url = result.relay_url.replace(/\/$/, '') + ROUTE
      return await recording.transcribe(async file => {
        const body = new FormData()
        body.set('file', file); body.set('model', MODEL); body.set('response_format', 'json')
        if (language) body.set('language', language)
        const response = await fetch(url, {
          method: 'POST', headers: { Authorization: `Bearer ${result.token}` }, body, signal, redirect: 'error',
        })
        if (!response.ok) throw new VoiceAccessError('transcription')
        const value = await response.json() as { text?: unknown }
        if (typeof value.text !== 'string') throw new VoiceAccessError('transcription')
        return value.text
      }, signal)
    } finally {
      void invoke({ ...ticket, action: 'revoke' }).catch(() => {})
    }
  }
}
