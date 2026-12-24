import { randomUUID } from 'node:crypto'
import { requireRuntimeAuth, type RuntimeAuthProvider } from '@gugu/core'
import { egress } from '@gugu/core/shared/egress'
import { serverNow } from '@gugu/core/shared/serverClock'
import { EventSourceParserStream } from 'eventsource-parser/stream'
import { z } from 'zod'
import { invokeVoiceCallTicket, ModelAccessHttpError } from '../model-access'
import { VoiceCallIngressError, voiceFailure } from './diagnostics'

/**
 * The ordinary voice call through the account gateway (gugu-dev#2826): one call ticket per call and device from
 * model-access (`purpose: "voice_call"`), kept alive by the call's heartbeat, and the call ingress it names for
 * recognition and speech. The provider's credentials stay on the server; a refused, ended or lost ticket ends the call,
 * never another speech path.
 */
export type CallTicket = {
  sessionId: string
  callId: string
  deviceId: string
  token: string
  relayUrl: string
  wsUrl: string
  renewAt: number
  expiresAt: number
}

export type VoiceCallGateway = {
  /** Whether this person can start an ordinary call now; realtime calls are not offered through the gateway yet. */
  ordinaryAvailable(): Promise<boolean>
  issue(callId: string, initiatorDeviceId: string | undefined, signal: AbortSignal): Promise<CallTicket>
  /** The heartbeat (every state report), renewing first once past `renew_at`. False: the ticket or its lease ended. */
  keep(ticket: CallTicket, signal: AbortSignal): Promise<boolean>
  revoke(ticket: CallTicket): Promise<void>
}

/** Refusals that end the ticket: the call ends or a new ticket is issued, the same ticket is never retried. */
const ENDED = new Set(['session_ended', 'session_not_found', 'call_in_use', 'signed_out', 'forbidden'])
const DEVICE_ID = /^[A-Za-z0-9._:-]{1,200}$/
const ticketSchema = z.object({
  session_id: z.uuid(), call_id: z.uuid(), token: z.string().min(1).optional(), relay_url: z.url(), ws_url: z.url(),
  renew_at: z.iso.datetime(), expires_at: z.iso.datetime(),
})

function refusal(error: unknown): string | undefined {
  return error instanceof ModelAccessHttpError ? error.reason ?? undefined : undefined
}

export function createVoiceCallGateway(authProvider: () => RuntimeAuthProvider | null,
  deviceId: () => Promise<string | null | undefined>): VoiceCallGateway {
  async function auth() {
    const provider = authProvider()
    if (!provider) throw new Error('Voice call needs a signed-in account')
    return requireRuntimeAuth(provider, 'voice call')
  }
  let capability: { at: number; available: Promise<boolean> } | undefined
  function read(result: Record<string, unknown>, base: Pick<CallTicket, 'sessionId' | 'callId' | 'deviceId'> & Partial<CallTicket>): CallTicket {
    const answer = ticketSchema.parse(result)
    const token = answer.token ?? base.token
    if (answer.session_id !== base.sessionId || answer.call_id !== base.callId || !token) throw new Error('The voice call ticket answer is malformed')
    return { ...base, token, relayUrl: answer.relay_url.replace(/\/$/, ''), wsUrl: answer.ws_url,
      renewAt: Date.parse(answer.renew_at), expiresAt: Date.parse(answer.expires_at) }
  }
  const target = (ticket: CallTicket) => ({ session_id: ticket.sessionId, call_id: ticket.callId, device_id: ticket.deviceId })
  return {
    ordinaryAvailable() {
      // The call entry asks on every render of the toolbar: one answer serves a minute.
      if (!capability || Date.now() - capability.at > 60_000) {
        const available = auth().then(account => invokeVoiceCallTicket(account, { action: 'capabilities' }, AbortSignal.timeout(15_000)))
          .then(result => (result.ordinary as { available?: unknown } | undefined)?.available === true)
          .catch(error => { voiceFailure('capabilities')('rejected', error); capability = undefined; return false })
        capability = { at: Date.now(), available }
      }
      return capability.available
    },
    async issue(callId, initiatorDeviceId, signal) {
      const device = await deviceId()
      if (!device || !DEVICE_ID.test(device)) throw new Error('This computer has no device id for a voice call')
      const sessionId = randomUUID()
      const account = await auth()
      const body = { action: 'issue', mode: 'ordinary', session_id: sessionId, call_id: callId, device_id: device,
        ...(initiatorDeviceId && DEVICE_ID.test(initiatorDeviceId) ? { initiator_device_id: initiatorDeviceId } : {}) } as const
      // A busy gateway asks for the same request again; it reuses the ticket id.
      for (let attempt = 0; ; attempt++) {
        try {
          return read(await invokeVoiceCallTicket(account, body, signal), { sessionId, callId, deviceId: device })
        } catch (error) {
          if (refusal(error) !== 'gateway_busy' || attempt >= 2) throw error
          await new Promise(resolve => setTimeout(resolve, 500))
          signal.throwIfAborted()
        }
      }
    },
    async keep(ticket, signal) {
      try {
        const account = await auth()
        // renew_at and expires_at are on the backend's clock (model-access answers tune serverNow).
        if (serverNow() >= ticket.renewAt) {
          Object.assign(ticket, read(await invokeVoiceCallTicket(account, { action: 'renew', ...target(ticket) }, signal), ticket))
        } else {
          await invokeVoiceCallTicket(account, { action: 'heartbeat', ...target(ticket) }, signal)
        }
        return true
      } catch (error) {
        voiceFailure('ticket', ticket.callId)('rejected', error)
        // A transient failure keeps the call until the ticket's own lease runs out; the renderer retries the next report.
        if (ENDED.has(refusal(error) ?? '') || serverNow() >= ticket.expiresAt) return false
        throw error
      }
    },
    async revoke(ticket) {
      await invokeVoiceCallTicket(await auth(), { action: 'revoke', ...target(ticket) }, AbortSignal.timeout(15_000))
    },
  }
}

async function ingressFailure(response: Response): Promise<VoiceCallIngressError> {
  const body = await response.json().catch(() => ({})) as { code?: unknown }
  return new VoiceCallIngressError(typeof body.code === 'string' ? body.code : `http_${response.status}`)
}

/**
 * Validate a canonical browser recording before allocating provider resources.
 * @param encoded - complete WAV encoded as canonical base64.
 * @param maxBytes - maximum admitted decoded recording bytes.
 * @param maxDurationMs - maximum recording duration in milliseconds.
 * @returns PCM16 little-endian mono samples at 16 kHz, sharing the decoded buffer.
 */
export function recordingPcm(encoded: string, maxBytes: number, maxDurationMs: number): Buffer {
  if (!encoded || encoded.length > Math.ceil(maxBytes / 3) * 4) throw new Error('Invalid WAV size')
  const bytes = Buffer.from(encoded, 'base64')
  if (bytes.length > maxBytes || bytes.toString('base64') !== encoded || bytes.length < 46) throw new Error('Invalid WAV encoding')
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const fixed: ReadonlyArray<readonly [number, string]> = [[0, 'RIFF'], [8, 'WAVE'], [12, 'fmt '], [36, 'data']]
  if (fixed.some(([offset, text]) => bytes.toString('ascii', offset, offset + text.length) !== text)
    || header.getUint32(4, true) !== bytes.length - 8 || header.getUint32(16, true) !== 16
    || header.getUint16(20, true) !== 1 || header.getUint16(22, true) !== 1
    || header.getUint32(24, true) !== 16000 || header.getUint32(28, true) !== 32000
    || header.getUint16(32, true) !== 2 || header.getUint16(34, true) !== 16
    || header.getUint32(40, true) !== bytes.length - 44 || (bytes.length - 44) % 2 !== 0
    || (bytes.length - 44) / 32 > maxDurationMs) throw new Error('Invalid PCM WAV recording')
  return bytes.subarray(44)
}

/** One sentence from a 16 kHz mono PCM16 WAV (at most 15 s); the empty string when nothing was said. */
export async function transcribe(ticket: CallTicket, wav: Buffer, signal: AbortSignal): Promise<string> {
  const requestId = randomUUID()
  const response = await egress.fetch(`${ticket.relayUrl}/v1/voice-call/transcriptions`, {
    method: 'POST', body: Uint8Array.from(wav), signal,
    headers: { Authorization: `Bearer ${ticket.token}`, 'Content-Type': 'audio/wav', 'X-Request-Id': requestId },
  })
  if (!response.ok) throw await ingressFailure(response)
  const answer = z.object({ request_id: z.literal(requestId), text: z.string().max(8_192) }).parse(await response.json())
  return answer.text
}

const audioEvent = z.object({ request_id: z.string(), seq: z.number().int(), sampleRate: z.literal(24_000), pcmBase64: z.string() })

/** Speak `text`, handing each 24 kHz PCM16 block to `onAudio` in order; resolves only on the ingress's explicit `done`. */
export async function synthesize(ticket: CallTicket, text: string, voice: string, speed: number, maxPcmBytes: number,
  signal: AbortSignal, onAudio: (pcm: Buffer, sampleRate: number) => void | Promise<void>): Promise<void> {
  const requestId = randomUUID()
  const response = await egress.fetch(`${ticket.relayUrl}/v1/voice-call/speech`, {
    method: 'POST', signal, body: JSON.stringify({ request_id: requestId, text, voice, speed }),
    headers: { Authorization: `Bearer ${ticket.token}`, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
  })
  if (!response.ok) throw await ingressFailure(response)
  if (!response.body) throw new VoiceCallIngressError('stream_interrupted')
  let seq = 0
  let bytes = 0
  const events = response.body.pipeThrough(new TextDecoderStream()).pipeThrough(new EventSourceParserStream())
  for await (const message of events) {
    const data = JSON.parse(message.data) as Record<string, unknown>
    if (data.request_id !== requestId || data.seq !== seq++) throw new VoiceCallIngressError('stream_interrupted')
    if (message.event === 'done') return
    if (message.event === 'error') throw new VoiceCallIngressError(typeof data.code === 'string' ? data.code : 'stream_interrupted')
    if (message.event !== 'audio') continue
    const pcm = Buffer.from(audioEvent.parse(data).pcmBase64, 'base64')
    bytes += pcm.length
    if (pcm.length % 2 || bytes > maxPcmBytes) throw new VoiceCallIngressError('stream_interrupted')
    await onAudio(pcm, 24_000)
  }
  // The stream ended before `done`: never a success.
  throw new VoiceCallIngressError('stream_interrupted')
}

const recognitionEvent = z.discriminatedUnion('type', [
  z.object({ type: z.literal('partial'), request_id: z.string(), seq: z.number(), text: z.string() }),
  z.object({ type: z.literal('final'), request_id: z.string(), seq: z.number(), text: z.string() }),
  z.object({ type: z.literal('done'), request_id: z.string(), seq: z.number() }),
  z.object({ type: z.literal('cancelled'), request_id: z.string(), seq: z.number() }),
  z.object({ type: z.literal('error'), request_id: z.string(), seq: z.number(), code: z.string() }),
])

/**
 * One streamed sentence on the ingress socket: `start`, PCM frames, then `finish` with the last frame. The final text
 * is only committed once its matching `done` arrives; a gap, an error or a dropped socket fails the sentence.
 */
export function openRecognition(ticket: CallTicket, onDispose: () => void) {
  const requestId = randomUUID()
  const socket = egress.webSocket(ticket.wsUrl, { protocols: ['realtime', `openai-insecure-api-key.${ticket.token}`] })
  const ready = Promise.withResolvers<void>()
  const result = Promise.withResolvers<string>()
  void ready.promise.catch(() => {})
  void result.promise.catch(() => {})
  let finished = false
  let disposed = false
  let seq = 0
  let finalText: string | undefined
  const warn = voiceFailure('streaming-asr', requestId)
  function timedOut() { warn('timeout'); close() }
  function disconnected() { if (!disposed) warn('network'); close() }
  let timeout = setTimeout(timedOut, 180_000)
  function close() {
    if (disposed) return
    disposed = true
    clearTimeout(timeout)
    ready.reject(new Error('Streaming recognition unavailable'))
    result.reject(new Error('Streaming recognition interrupted'))
    if (!finished && socket.readyState === socket.OPEN) {
      try { socket.send(JSON.stringify({ type: 'cancel', request_id: requestId })) } catch { /* closing anyway */ }
    }
    socket.close()
    onDispose()
  }
  socket.addEventListener('open', () => {
    try {
      socket.send(JSON.stringify({ type: 'start', request_id: requestId, sampleRate: 16_000 }))
      ready.resolve()
    } catch (error) { warn('network', error); close() }
  })
  socket.addEventListener('error', disconnected)
  socket.addEventListener('close', disconnected)
  socket.addEventListener('message', ({ data }) => {
    try {
      if (typeof data !== 'string') throw new Error('Invalid streaming recognition event')
      const event = recognitionEvent.parse(JSON.parse(data))
      if (event.request_id !== requestId || event.seq !== seq++) throw new Error('Streaming recognition events out of order')
      if (event.type === 'final') finalText = event.text.trim()
      else if (event.type === 'done' && finished && finalText !== undefined) {
        result.resolve(finalText)
        finished = true
        close()
      } else if (event.type !== 'partial') throw new Error(`Streaming recognition ended: ${event.type}`)
    } catch (error) { warn('protocol', error); close() }
  })
  return { close, async send(pcm: Uint8Array, final: boolean) {
    await ready.promise
    if (disposed || finished || socket.bufferedAmount > 64_000) { close(); throw new Error('Streaming recognition unavailable') }
    try {
      if (pcm.length) socket.send(Uint8Array.from(pcm))
      if (final) {
        finished = true
        socket.send(JSON.stringify({ type: 'finish', request_id: requestId }))
      }
    } catch (error) { warn('network', error); close(); throw new Error('Streaming recognition unavailable') }
    if (!final) return undefined
    clearTimeout(timeout)
    timeout = setTimeout(timedOut, 20_000)
    return { text: await result.promise }
  } }
}
