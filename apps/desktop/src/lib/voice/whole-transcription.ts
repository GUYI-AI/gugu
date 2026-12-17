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

  add(frame: Uint8Array, voiced: number) {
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
  *files() {
    let start = 0
    for (const end of [...this.breaks, this.frames.length]) {
      const frames = this.frames.slice(start, end)
      if (frames.length) yield wav(frames, frames.reduce((n, frame) => n + frame.length, 0))
      start = end
    }
  }
  clear() { this.frames = []; this.breaks = []; this.bytes = 0; this.quiet = 0; this.lastPause = 0 }
}

export type RecoverRecording = (recording: Recording, signal: AbortSignal) => Promise<string>

/** Same account, ticket purpose and model as the desktop audio transcription tool. */
export function wholeTranscriber(userId: string | undefined, invoke: VoiceAccessInvoke = body => gatewayVoiceInvoke(body, userId)): RecoverRecording {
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
      const texts: string[] = []
      for (const file of recording.files()) {
        const body = new FormData()
        body.set('file', file); body.set('model', MODEL); body.set('response_format', 'json')
        const response = await fetch(result.relay_url.replace(/\/$/, '') + ROUTE, {
          method: 'POST', headers: { Authorization: `Bearer ${result.token}` }, body, signal, redirect: 'error',
        })
        if (!response.ok) throw new VoiceAccessError('transcription')
        const value = await response.json() as { text?: unknown }
        if (typeof value.text !== 'string') throw new VoiceAccessError('transcription')
        texts.push(value.text)
      }
      return texts.join('')
    } finally {
      void invoke({ ...ticket, action: 'revoke' }).catch(() => {})
    }
  }
}
