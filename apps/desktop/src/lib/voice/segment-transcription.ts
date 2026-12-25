import { REGION_MODELS } from '@gugu/core/shared/regionModels'
import { explainNoCredits, gatewayVoiceInvoke, spendBlocked, VoiceAccessError, type VoiceAccessInvoke } from './voice-access'
import type { TranscriptionLanguage } from './voice-language'

const ROUTE = '/v1/audio/transcriptions'
const { model: MODEL, warmUp: WARM_UP } = REGION_MODELS.voiceInput
const UPLOAD_TIMEOUT_MS = 15000
export const BYTES_PER_SECOND = 24000 * 2
/**
 * The gateway closes an upstream connection after this much idle time, and the next upload waits for a new one. This
 * mirrors the gateway's own setting: change both together, or uploads get slow again without any error.
 */
const GATEWAY_IDLE_LIMIT_MS = 90_000
/**
 * The first upload can come a whole segment (20 s) after the recording starts, and the connection must still be open
 * then, with 10 s to spare.
 */
export const WARM_AFTER_IDLE_MS = GATEWAY_IDLE_LIMIT_MS - 30_000
/**
 * Not a format, so the service refuses the warm-up with a 400 and it is never billed. The audio is empty as well: a
 * service that accepted the format would still refuse a file with no audio, where 0.1 s of silence is billed as 1 s.
 * The gateway logs the refusal with this name in its error text, so error-rate statistics can leave warm-ups out.
 */
export const WARM_UP_FORMAT = 'connection_warmup'
/** When this app last used the endpoint. */
let lastUse: number | undefined

/** PCM16 mono WAV. */
function wav(frames: readonly Uint8Array[]) {
  const bytes = frames.reduce((total, frame) => total + frame.length, 0)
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

/** `signal` lasts as long as the recording. */
export interface SegmentTranscriber {
  /** Gets the ticket. Rejects with the reason if this account cannot use the endpoint. */
  open(signal: AbortSignal): Promise<unknown>
  /** `before`: the words just before this segment. */
  transcribe(audio: readonly Uint8Array[], before: string, signal: AbortSignal): Promise<string>
}

interface Ticket { url: string; token: string; renewAt: number }

/** Same account, ticket purpose and model as the desktop audio transcription tool. One recording shares a ticket. */
export function segmentTranscriber(userId: string | undefined, { languages = [] }: TranscriptionLanguage,
  invoke: VoiceAccessInvoke = body => gatewayVoiceInvoke(body, userId)): SegmentTranscriber {
  let held: { ticket: Promise<Ticket>; renewAt: number } | undefined
  const issue = async (signal: AbortSignal): Promise<Ticket> => {
    signal.throwIfAborted()
    const request = { purpose: 'account_tools', session_id: crypto.randomUUID() }
    const result = await invoke({ ...request, action: 'issue' })
    const revoke = () => { held = undefined; void invoke({ ...request, action: 'revoke' }).catch(() => {}) }
    if (signal.aborted) revoke()
    else signal.addEventListener('abort', revoke, { once: true })
    signal.throwIfAborted()
    const routes = result.callable_routes as Record<string, string[]> | undefined
    const renewAt = Date.parse(String(result.renew_at))
    if (result.spend_blocked) throw await explainNoCredits(spendBlocked(result.spend_blocked), userId)
    if (!routes?.[ROUTE]?.includes(MODEL)) throw new VoiceAccessError('model_unavailable')
    if (result.session_id !== request.session_id || typeof result.token !== 'string' || !result.token
      || typeof result.relay_url !== 'string' || !renewAt || new URL(result.relay_url).protocol !== 'https:') throw new VoiceAccessError('internal')
    return { url: result.relay_url.replace(/\/$/, '') + ROUTE, token: result.token, renewAt }
  }
  // A recording can outlast a ticket. Uploads already using the old one finish before it expires.
  const ticket = (signal: AbortSignal) => {
    if (!held || held.renewAt <= Date.now()) {
      const next = held = { ticket: issue(signal), renewAt: Infinity }
      next.ticket.then(({ renewAt }) => { next.renewAt = renewAt }, () => { if (held === next) held = undefined })
    }
    return held.ticket
  }
  /**
   * A refused request that opens the gateway's connection to the service while the user is still speaking. Sent once,
   * never retried, never awaited: whatever happens to it (refusal, offline, the recording ending) is ignored.
   */
  const warm = ({ url, token }: Ticket, signal: AbortSignal) => {
    const body = new FormData()
    body.set('file', wav([])); body.set('model', MODEL); body.set('response_format', WARM_UP_FORMAT)
    fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body, signal, redirect: 'error' })
      .then(response => response.body?.cancel()).catch(() => {})
  }
  return { async open(signal) {
    const idle = lastUse === undefined || Date.now() - lastUse >= WARM_AFTER_IDLE_MS
    lastUse = Date.now()
    const granted = await ticket(signal)
    if (idle && WARM_UP) warm(granted, signal)
    return granted
  }, async transcribe(audio, before, signal) {
    lastUse = Date.now()
    const { url, token } = await ticket(signal)
    const body = new FormData()
    body.set('file', wav(audio)); body.set('model', MODEL); body.set('response_format', 'json')
    for (const language of languages) body.append('languages[]', language)
    if (before) body.set('prompt', `Previous text: ${before}`)
    const upload = new AbortController()
    const abort = () => upload.abort()
    const timer = setTimeout(abort, UPLOAD_TIMEOUT_MS)
    if (signal.aborted) abort()
    signal.addEventListener('abort', abort, { once: true })
    try {
      const response = await fetch(url, {
        method: 'POST', headers: { Authorization: `Bearer ${token}` }, body, signal: upload.signal, redirect: 'error',
      })
      if (!response.ok) throw new VoiceAccessError('transcription', true)
      const value = await response.json() as { text?: unknown }
      if (typeof value.text !== 'string') throw new VoiceAccessError('transcription', true)
      return value.text
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
    }
  } }
}
