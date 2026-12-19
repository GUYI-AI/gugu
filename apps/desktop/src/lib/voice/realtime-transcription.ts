import { BYTES_PER_SECOND, Recording, type RecoverRecording } from './whole-transcription'
import { DeviceFreeCreditsFullError, VoiceAccessError } from './voice-access'
import { unexpectedScript, type TranscriptionLanguage } from './voice-language'

/** OpenAI transcription protocol; audio and credentials never enter application logs. */
export interface VoiceSocket {
  readyState: number
  onopen: ((event: Event) => void) | null
  onmessage: ((event: MessageEvent) => void) | null
  onclose: ((event: CloseEvent) => void) | null
  send(data: string): void
  close(): void
}
export interface VoiceConnection { socket: VoiceSocket; /** The model the ticket was issued for; the session must name the same. */ model: string; release(): void }
export type VoiceFailure = 'transcription' | 'incomplete' | 'offline-timeout' | 'device-free-credits-full'
export interface VoiceState { recording: boolean; pending: boolean; offline: boolean }
export interface TranscriptionOptions {
  connect(): Promise<VoiceConnection>
  /** Read once per recording from Settings → General → Voice input language. */
  language: TranscriptionLanguage
  recover: RecoverRecording
  append(text: string): void
  partial(text: string): void
  changed(state: VoiceState): void
  failure(kind: VoiceFailure, reason?: string): void
  autoStop?(): void
  completed?(): void
}
interface Turn {
  chunks: Uint8Array[]
  bytes: number
  sealed: boolean
}
type ServerEvent = Record<string, unknown>
interface Flight {
  sent: number
  committed: boolean
  item?: string
  preview?: string
  earlyFinal?: ServerEvent
}
const FRAME_BYTES = BYTES_PER_SECOND / 10
// Ordinary pauses never commit a turn. Bound the length of each live item.
const MAX_TURN_BYTES = 120 * BYTES_PER_SECOND
const MIN_SPEECH_BYTES = BYTES_PER_SECOND / 5
const STEP_BYTES = BYTES_PER_SECOND / 100
/** Mean square of PCM16 audio; it is speech above RMS 0.01 (the worklet's level 0.05). */
const SPEECH_ENERGY = 0.01 ** 2
function energyOf(chunk: Uint8Array) {
  const view = new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength)
  let sum = 0
  for (let i = 0; i + 1 < chunk.length; i += 2) { const value = view.getInt16(i, true) / 32768; sum += value * value }
  return sum / Math.max(1, chunk.length >> 1)
}
function speechBytes(chunk: Uint8Array) {
  let total = 0
  for (let at = 0; at < chunk.length; at += STEP_BYTES) {
    const step = chunk.subarray(at, at + STEP_BYTES)
    if (energyOf(step) > SPEECH_ENERGY) total += step.length
  }
  return total
}
const OFFLINE_LIMIT_MS = 120000
const RECORDING_LIMIT_MS = 30 * 60 * 1000
const SEND_WAIT_MS = 15000
const STALL_BYTES = 6 * BYTES_PER_SECOND

/** The voice service itself has no upstream credit (OpenAI error `type`/`code`): no retry can help. */
const SERVICE_UNAVAILABLE = new Set(['insufficient_quota', 'credit_balance_exhausted'])
function serviceUnavailable(event: ServerEvent): string | undefined {
  const error = event.error as { code?: unknown; type?: unknown } | undefined
  return [error?.code, error?.type].find((value): value is string => typeof value === 'string' && SERVICE_UNAVAILABLE.has(value))
}

function letterOrDigitCount(text: string) {
  return text.match(/[\p{L}\p{N}]/gu)?.length ?? 0
}

export class RealtimeTranscription {
  private turns: Turn[] = []
  private leadIn: Uint8Array[] = []
  private voiced = 0
  private quiet = 0
  private connection?: VoiceConnection
  private ready = false
  private connecting = false
  private active = true
  private recording = false
  private generation = 0
  private readonly audioBuffer = new Recording()
  private confirmed = ''
  private interrupted = false
  private missingBytes = 0
  private limitTimer?: ReturnType<typeof setTimeout>
  private stopping = false
  private previewAtStop = ''
  private short = false
  private recovery?: AbortController
  private retryable = false
  private deadline?: ReturnType<typeof setTimeout>
  private inFlight?: Flight
  private offline = false
  private reconnect?: ReturnType<typeof setTimeout>
  private offlineTimer?: ReturnType<typeof setTimeout>
  private responseTimer?: ReturnType<typeof setTimeout>
  private retryDelay = 1000
  private drained?: () => void
  private finishPromise?: Promise<void>
  constructor(private readonly deps: TranscriptionOptions) {}

  private idle = false
  /** Configure the same session as start(), without entering recording mode. */
  preconnect() {
    if (!this.active || this.recording || this.idle || this.finishPromise) return
    this.idle = true
    void this.open()
  }

  get available() { return this.active && (!this.connection || this.connection.socket.readyState <= 1) }

  async start() {
    if (!this.active || this.recording || this.finishPromise) return
    this.idle = false
    this.recording = true
    this.publish()
    if (!this.connection) await this.open()
  }
  audio(chunk: Uint8Array) {
    if (!this.active || !this.recording || this.stopping || !chunk.length) return
    this.limitTimer ??= setTimeout(() => this.autoStop(), RECORDING_LIMIT_MS)
    const remaining = Math.round((RECORDING_LIMIT_MS - this.audioBuffer.durationMs) * BYTES_PER_SECOND / 1000)
    const end = Math.min(chunk.length, remaining)
    for (let at = 0; at < end; at += FRAME_BYTES) {
      this.capture(chunk.subarray(at, Math.min(end, at + FRAME_BYTES)))
    }
    if (end === remaining) this.autoStop()
  }
  private autoStop() {
    if (!this.active || !this.recording || this.stopping) return
    this.stopping = true
    if (this.deps.autoStop) this.deps.autoStop()
    else void this.finish()
  }
  private capture(chunk: Uint8Array) {
    const speech = speechBytes(chunk)
    this.audioBuffer.add(chunk, speech)
    this.missingBytes += speech
    if (this.interrupted && !this.ready) return
    this.quiet = speech ? 0 : this.quiet + chunk.length
    // Keep a short lead-in. A click alone does not open a stream. After a second
    // of silence stop paying for quiet, without losing the context of the phrase.
    if (this.voiced < MIN_SPEECH_BYTES || this.quiet > BYTES_PER_SECOND) {
      this.leadIn.push(chunk)
      this.voiced += speech
      if (!speech && this.quiet >= BYTES_PER_SECOND && this.voiced < MIN_SPEECH_BYTES) this.voiced = 0
      if (!this.voiced || this.quiet > BYTES_PER_SECOND) this.leadIn = this.leadIn.slice(-3)
      if (this.voiced < MIN_SPEECH_BYTES || this.quiet > BYTES_PER_SECOND) return
    } else this.leadIn.push(chunk)
    for (const frame of this.leadIn) this.enqueue(frame)
    this.leadIn = []
  }
  private enqueue(chunk: Uint8Array) {
    let turn = this.turns.at(-1)
    if (!turn || turn.sealed) {
      turn = { chunks: [], bytes: 0, sealed: false }
      this.turns.push(turn)
      this.publish()
    }
    const frame = chunk.subarray(0, MAX_TURN_BYTES - turn.bytes)
    turn.chunks.push(frame)
    turn.bytes += frame.length
    turn.sealed = turn.bytes === MAX_TURN_BYTES
    this.pump()
    if (frame.length < chunk.length) this.enqueue(chunk.subarray(frame.length))
  }
  finish(mode: 'stop' | 'send' = 'stop'): Promise<void> {
    if (!this.active) return Promise.resolve()
    if (this.finishPromise) return this.finishPromise
    this.recording = false
    clearTimeout(this.limitTimer)
    this.previewAtStop = this.confirmed + this.partial
    const tail = this.turns.at(-1)
    if (tail && !tail.sealed) {
      if (tail.bytes < FRAME_BYTES) this.enqueue(new Uint8Array(FRAME_BYTES - tail.bytes))
      tail.sealed = true
    }
    this.leadIn = []
    this.waitForFinal()
    // A direct Send may time out waiting for the live acknowledgement.
    // Stop already exposes the draft and can recover a missing final in the background.
    this.deadline = mode === 'send'
      ? setTimeout(() => this.incompleteResult(), SEND_WAIT_MS)
      : setTimeout(() => this.recover(), 30000)
    this.publish()
    if (this.interrupted) {
      if (this.voiced >= MIN_SPEECH_BYTES || this.missingBytes >= MIN_SPEECH_BYTES || this.confirmed) this.recover()
      else this.commitText('')
    } else { this.pump(); this.completeIfDrained() }
    return this.finishPromise!
  }
  reconnectNow() {
    if (!this.active || !this.recording || this.connection || this.connecting) return
    clearTimeout(this.reconnect)
    void this.open()
  }
  get incomplete() { return this.retryable }
  retry() {
    if (!this.active || !this.retryable) return Promise.resolve()
    this.retryable = false
    this.waitForFinal()
    this.recover()
    return this.finishPromise!
  }
  acceptPreview() {
    if (!this.retryable) return
    this.commitText(this.confirmed + this.partial)
  }
  dispose() {
    this.active = false; this.recording = false
    this.disconnect()
    clearTimeout(this.limitTimer)
    clearTimeout(this.deadline)
    this.recovery?.abort(); this.recovery = undefined
    this.audioBuffer.clear()
    this.previewAtStop = ''
    this.turns = []; this.leadIn = []
    this.deps.partial('')
    this.drained?.(); this.drained = undefined
  }
  private disconnect() {
    this.generation++
    clearTimeout(this.reconnect); clearTimeout(this.offlineTimer); clearTimeout(this.responseTimer)
    this.closeConnection()
    this.ready = false
  }
  private publish() {
    this.deps.changed({ recording: this.recording, pending: !!this.recovery || this.turns.length > 0, offline: this.offline })
  }
  private async open() {
    if (!this.active || this.connecting || this.recovery || this.retryable) return
    this.connecting = true
    const generation = ++this.generation
    try {
      const connection = await this.deps.connect()
      if (!this.active || generation !== this.generation) { connection.socket.close(); connection.release(); return }
      this.connection = connection
      const socket = connection.socket
      socket.onopen = () => {
        if (generation !== this.generation) return
        try { socket.send(JSON.stringify({ type: 'session.update', session: { type: 'transcription', audio: { input: {
          format: { type: 'audio/pcm', rate: 24000 }, transcription: { model: connection.model, ...this.deps.language }, turn_detection: null,
        } } } })) } catch { this.disconnected() }
      }
      socket.onmessage = event => {
        if (!this.active || generation !== this.generation) return
        try { this.receive(JSON.parse(event.data) as ServerEvent) } catch { this.fail('transcription') }
      }
      socket.onclose = event => {
        if (!this.active || generation !== this.generation) return
        if (event.code === 1008) this.fail('transcription')
        else this.disconnected()
      }
      this.responseTimer = setTimeout(() => this.disconnected(), 15000)
      // Native WebSocket may already have opened while the credential factory was resolving.
      if (socket.readyState === 1) socket.onopen(new Event('open'))
    } catch (error) {
      if (!this.active || generation !== this.generation) return
      if (error instanceof VoiceAccessError && !error.retryable) {
        const kind = error instanceof DeviceFreeCreditsFullError ? 'device-free-credits-full' : 'transcription'
        this.deps.failure(kind, error.reason); this.dispose(); this.publish()
      } else this.disconnected()
    } finally { this.connecting = false }
  }
  private receive(event: ServerEvent) {
    switch (event.type) {
      case 'session.updated':
        clearTimeout(this.responseTimer); clearTimeout(this.offlineTimer)
        this.ready = true; this.offline = false; this.retryDelay = 1000; this.publish(); this.pump(); break
      case 'input_audio_buffer.committed': this.acknowledgeCommit(event.item_id); break
      case 'response.done': this.checkDuration(event); break
      case 'conversation.item.input_audio_transcription.delta': this.receiveDelta(event); break
      case 'conversation.item.input_audio_transcription.completed': this.receiveFinal(event); break
      case 'conversation.item.input_audio_transcription.failed': this.fail('transcription'); break
      case 'error': this.fail('transcription', serviceUnavailable(event)); break
    }
  }
  private acknowledgeCommit(itemId: unknown) {
    const flight = this.inFlight
    if (!flight?.committed || flight.item || typeof itemId !== 'string') return
    flight.item = itemId
    if (flight.preview && flight.preview !== itemId) this.resetPartial()
    if (flight.earlyFinal?.item_id === itemId) this.receiveFinal(flight.earlyFinal)
  }
  private checkDuration(event: ServerEvent) {
    const response = event.response as { usage?: { seconds?: number; input_token_details?: { audio_tokens?: number } } } | undefined
    const usage = response?.usage
    const seconds = usage?.seconds ?? (usage?.input_token_details?.audio_tokens ?? NaN) / 1000
    if (this.inFlight?.committed && (seconds + 1) * BYTES_PER_SECOND < this.turns[0].bytes) this.short = true
  }
  private receiveDelta(event: ServerEvent) {
    const flight = this.inFlight
    if (!flight || event.content_index !== 0 || typeof event.item_id !== 'string' || typeof event.delta !== 'string') return
    // Deltas can arrive before the commit acknowledgement. Only a matching
    // item may extend the preview or supply the final transcript.
    const expected = flight.item ?? flight.preview
    if (expected && expected !== event.item_id) return
    flight.preview = event.item_id
    this.partial += event.delta
    if (/[\p{L}\p{N}]/u.test(event.delta)) this.missingBytes = 0
    this.deps.partial(this.confirmed + this.partial)
  }
  private receiveFinal(event: ServerEvent) {
    const flight = this.inFlight
    if (!flight?.committed || event.content_index !== 0 || typeof event.transcript !== 'string' || typeof event.item_id !== 'string') return
    if (!flight.item) { flight.earlyFinal = event; return }
    if (flight.item !== event.item_id) return
    clearTimeout(this.responseTimer)
    if (event.transcript.slice(this.partial.length).match(/[\p{L}\p{N}]/u)) this.missingBytes = 0
    this.confirmed += event.transcript
    this.partial = ''
    this.deps.partial(this.confirmed)
    this.turns.shift()
    this.inFlight = undefined
    this.publish(); this.pump(); this.completeIfDrained()
  }
  private partial = ''
  private resetPartial() {
    this.partial = ''
    this.deps.partial(this.confirmed)
  }
  private pump() {
    const turn = this.turns[0]
    if (!this.active || !this.ready || !turn || this.inFlight?.committed) return
    const flight = this.inFlight ??= { sent: 0, committed: false }
    const socket = this.connection!.socket
    try {
      while (flight.sent < turn.chunks.length) {
        const frame = turn.chunks[flight.sent++]
        socket.send(JSON.stringify({ type: 'input_audio_buffer.append', audio: btoa(String.fromCharCode(...frame)) }))
      }
      if (!turn.sealed || flight.sent !== turn.chunks.length) return
      flight.committed = true
      if (this.recording) this.responseTimer = setTimeout(() => this.disconnected(), 30000)
      socket.send(JSON.stringify({ type: 'input_audio_buffer.commit' }))
    } catch { this.disconnected() }
  }
  private disconnected() {
    if (!this.active) return
    // No recording owns an idle connection. Never reconnect or recover in the background.
    if (this.idle) { this.fail('transcription'); return }
    this.interrupted = true
    this.generation++; clearTimeout(this.responseTimer)
    this.ready = false; this.inFlight = undefined
    // Bursting an old recording into a fresh connection can return a successful
    // but truncated transcript. Keep its preview, resume only with fresh samples.
    this.confirmed += this.partial; this.partial = ''
    this.turns = []; this.leadIn = []
    this.closeConnection()
    if (!this.recording) { this.recover(); return }
    if (!this.offline) {
      this.offline = true
      this.offlineTimer = setTimeout(() => {
        this.deps.failure('offline-timeout')
        this.autoStop()
      }, OFFLINE_LIMIT_MS)
    }
    this.publish()
    clearTimeout(this.reconnect)
    this.reconnect = setTimeout(() => { void this.open() }, this.retryDelay)
    this.retryDelay = Math.min(this.retryDelay * 2, 8000)
  }
  private fail(kind: VoiceFailure, reason?: string) {
    if (!this.active) return
    if (reason) this.deps.failure(kind, reason)
    else this.deps.failure(kind)
    this.dispose(); this.publish()
  }
  private closeConnection() {
    const connection = this.connection; this.connection = undefined
    if (connection) { connection.socket.close(); connection.release() }
  }
  private completeIfDrained() {
    if (this.recording || this.turns.length || !this.active) return
    if (this.interrupted || this.short || this.missingBytes >= STALL_BYTES || unexpectedScript(this.confirmed, this.deps.language)) this.recover()
    else this.commitText(this.confirmed)
  }
  private commitText(text: string) {
    if (text) this.deps.append(text)
    this.dispose()
    this.deps.completed?.()
  }
  private recover() {
    if (!this.active || this.recovery) return
    this.disconnect()
    this.turns = []; this.inFlight = undefined
    this.offline = false
    // A file request gets a separate allowance for setup and processing the
    // recording, including all sequential uploads. Retries resume at the first unfinished file.
    clearTimeout(this.deadline)
    this.deadline = setTimeout(() => this.incompleteResult(), 30000 + this.audioBuffer.durationMs / 3)
    const attempt = this.recovery = new AbortController()
    this.publish()
    void this.deps.recover(this.audioBuffer, attempt.signal).then(text => {
      if (!this.active || this.recovery !== attempt) return
      const live = this.confirmed + this.partial
      const preview = letterOrDigitCount(this.previewAtStop) > letterOrDigitCount(live) ? this.previewAtStop : live
      if (!text.trim() && preview) { this.incompleteResult(); return }
      // Ignore punctuation and spacing. Losing over a quarter of the letters or digits
      // is a stronger signal of truncation than of normal corrections.
      this.commitText(letterOrDigitCount(text) < letterOrDigitCount(preview) * 0.75 ? preview : text)
    }, () => { if (this.recovery === attempt) this.incompleteResult() })
  }
  private waitForFinal() {
    this.finishPromise = new Promise<void>(resolve => { this.drained = resolve })
  }
  private incompleteResult() {
    if (!this.active || this.retryable) return
    this.disconnect()
    clearTimeout(this.deadline)
    this.recovery?.abort()
    this.recovery = undefined
    this.turns = []; this.inFlight = undefined
    this.retryable = true
    this.publish()
    this.deps.failure('incomplete')
    this.drained?.(); this.drained = undefined
  }
}
