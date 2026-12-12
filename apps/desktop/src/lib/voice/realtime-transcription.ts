import { DeviceFreeCreditsFullError, VoiceAccessError } from './voice-access'
import type { TranscriptionLanguage } from './voice-language'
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
export interface VoiceJournal {
  save(id: string, audio: Uint8Array): Promise<void>
  remove(id: string): Promise<void>
  clear(): Promise<void>
}
export type VoiceFailure = 'transcription' | 'storage' | 'offline-timeout' | 'device-free-credits-full'
export interface VoiceState { recording: boolean; pending: boolean; offline: boolean }
interface Dependencies {
  connect(): Promise<VoiceConnection>
  /** Read once per recording from Settings → General → Voice input language. */
  language: TranscriptionLanguage
  journal: VoiceJournal
  append(text: string): void
  partial(text: string): void
  changed(state: VoiceState): void
  failure(kind: VoiceFailure, reason?: string): void
  stopCapture?(): Promise<void>
  completed?(): void
}
interface Turn { id: string; audio: Uint8Array; sealed: boolean; quiet: number; voiced: number }
// Each turn is transcribed on its own, so it must end where the speaker paused: a fixed-length cut splits words, and a
// scrap of a second or so comes back in another language. 300 ms of quiet ends a turn of 3 s or more; a shorter one
// waits for the next phrase unless the speaker stops for a second. Quiet alone is never sent.
const BYTES_PER_SECOND = 24000 * 2
const PAUSE_BYTES = BYTES_PER_SECOND * 3 / 10
const PHRASE_BYTES = BYTES_PER_SECOND * 3
const LONG_PAUSE_BYTES = BYTES_PER_SECOND
/** A turn with less speech than this between its pauses is a click or a breath, not a word; the model invents one for it. */
const MIN_SPEECH_BYTES = BYTES_PER_SECOND / 5
const TURN_BYTES = BYTES_PER_SECOND * 15
const MIN_TURN_BYTES = BYTES_PER_SECOND / 10
/** Pauses are measured in 10 ms steps, not in the worklet's 100 ms chunks. */
const STEP_BYTES = BYTES_PER_SECOND / 100
const CUT_WINDOW_BYTES = STEP_BYTES * 5
/** Mean square of PCM16 audio; it is speech above RMS 0.01 (the worklet's level 0.05). */
const SPEECH_ENERGY = 0.01 ** 2
function energyOf(chunk: Uint8Array) {
  const view = new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength)
  let sum = 0
  for (let i = 0; i + 1 < chunk.length; i += 2) { const value = view.getInt16(i, true) / 32768; sum += value * value }
  return sum / Math.max(1, chunk.length >> 1)
}
/** Quiet bytes at each end of a chunk; a chunk without a speech step is all quiet. */
function quietEdges(chunk: Uint8Array) {
  const quiet: boolean[] = []
  for (let at = 0; at < chunk.length; at += STEP_BYTES) quiet.push(energyOf(chunk.subarray(at, at + STEP_BYTES)) <= SPEECH_ENERGY)
  const first = quiet.indexOf(false)
  if (first < 0) return { speech: false, lead: chunk.length, trail: chunk.length, voiced: 0 }
  return { speech: true, lead: first * STEP_BYTES, trail: Math.max(0, chunk.length - (quiet.lastIndexOf(false) + 1) * STEP_BYTES),
    voiced: quiet.filter(step => !step).length * STEP_BYTES }
}
function ends(turn: Turn, quiet: number) {
  return quiet >= LONG_PAUSE_BYTES || (quiet >= PAUSE_BYTES && turn.audio.length - turn.quiet >= PHRASE_BYTES)
}
function joined(head: Uint8Array, tail: Uint8Array) {
  const next = new Uint8Array(head.length + tail.length); next.set(head); next.set(tail, head.length); return next
}
const OFFLINE_LIMIT_MS = 120000
const isTranscriptText = (event: Record<string, unknown>) => event.content_index === 0 && typeof event.item_id === 'string'
  && (event.type === 'conversation.item.input_audio_transcription.delta' || event.type === 'conversation.item.input_audio_transcription.completed')

export class RealtimeTranscription {
  private turns: Turn[] = []
  private leadIn = new Uint8Array()
  private connection?: VoiceConnection
  private ready = false
  private connecting = false
  private active = true
  private recording = false
  private generation = 0
  private serial = 0
  private inFlight?: { turn: Turn; item?: string }
  private earlyTranscription: Record<string, unknown>[] = []
  private offline = false
  private reconnect?: ReturnType<typeof setTimeout>
  private offlineTimer?: ReturnType<typeof setTimeout>
  private responseTimer?: ReturnType<typeof setTimeout>
  private retryDelay = 1000
  private writes = Promise.resolve()
  private drained?: () => void
  private finishPromise?: Promise<void>
  constructor(private readonly deps: Dependencies) {}

  async start() {
    this.recording = true
    this.publish()
    await this.open()
  }
  audio(chunk: Uint8Array) {
    if (!this.active || !this.recording || !chunk.length) return
    const { speech, lead, trail, voiced } = quietEdges(chunk)
    let turn = this.turns.at(-1)
    // A pause that ends inside this chunk closes the phrase before it.
    if (turn && !turn.sealed && speech && ends(turn, turn.quiet + lead)) this.close(turn)
    if (!turn || turn.sealed) {
      // Up to one pause of quiet before speech is kept as its lead-in.
      if (!speech) { const quiet = joined(this.leadIn, chunk); this.leadIn = quiet.slice(Math.max(0, quiet.length - PAUSE_BYTES)); return }
      turn = { id: String(++this.serial), audio: this.leadIn, sealed: false, quiet: 0, voiced: 0 }
      this.leadIn = new Uint8Array(); this.turns.push(turn)
    }
    turn.audio = joined(turn.audio, chunk)
    turn.voiced += voiced
    turn.quiet = speech ? trail : turn.quiet + chunk.length
    if (ends(turn, turn.quiet)) this.close(turn)
    else if (turn.audio.length >= TURN_BYTES) this.cut(turn)
    else this.save(turn)
    this.pump()
  }
  /** Ends a phrase in the middle of its pause: the soft onset of the next word below the speech level stays with that word. */
  private close(turn: Turn) {
    const at = turn.audio.length - (turn.quiet >> 2 << 1)
    this.leadIn = turn.audio.slice(at)
    turn.audio = turn.audio.slice(0, at); turn.sealed = true
    if (turn.voiced < MIN_SPEECH_BYTES) this.drop(turn)
    else this.save(turn)
  }
  private drop(turn: Turn) {
    this.turns.splice(this.turns.indexOf(turn), 1)
    this.write(() => this.deps.journal.remove(turn.id))
  }
  /** A phrase without a pause is cut in the quietest 50 ms of its last second, between syllables rather than through one. */
  private cut(turn: Turn) {
    let at = 0; let least = Infinity
    for (let start = turn.audio.length - BYTES_PER_SECOND; start + CUT_WINDOW_BYTES <= turn.audio.length; start += STEP_BYTES) {
      const energy = energyOf(turn.audio.subarray(start, start + CUT_WINDOW_BYTES))
      if (energy < least) { least = energy; at = start + CUT_WINDOW_BYTES / 2 }
    }
    const rest: Turn = { id: String(++this.serial), audio: turn.audio.slice(at), sealed: false, quiet: 0, voiced: 0 }
    rest.voiced = quietEdges(rest.audio).voiced
    turn.audio = turn.audio.slice(0, at); turn.sealed = true
    this.save(turn); this.turns.push(rest); this.save(rest)
  }
  private save(turn: Turn) {
    const audio = turn.audio
    this.write(() => this.deps.journal.save(turn.id, audio))
  }
  finish(): Promise<void> {
    if (!this.active) return Promise.resolve()
    if (this.finishPromise) return this.finishPromise
    this.recording = false
    const tail = this.turns.at(-1)
    if (tail && !tail.sealed && tail.voiced < MIN_SPEECH_BYTES) this.drop(tail)
    else if (tail && !tail.sealed) {
      // The API rejects commits shorter than 100 ms. Pad only the final short tail with silence.
      if (tail.audio.length < MIN_TURN_BYTES) {
        const padded = new Uint8Array(MIN_TURN_BYTES); padded.set(tail.audio); tail.audio = padded
      }
      tail.sealed = true
      this.save(tail)
    }
    this.leadIn = new Uint8Array()
    this.finishPromise = new Promise<void>(resolve => { this.drained = resolve })
    this.publish(); this.pump(); this.completeIfDrained()
    return this.finishPromise
  }
  reconnectNow() {
    if (!this.active || this.connection || this.connecting) return
    clearTimeout(this.reconnect)
    void this.open()
  }
  dispose() {
    this.active = false; this.recording = false; this.generation++
    clearTimeout(this.reconnect); clearTimeout(this.offlineTimer); clearTimeout(this.responseTimer)
    this.closeConnection(); this.deps.partial('')
    this.write(() => this.deps.journal.clear())
    this.drained?.(); this.drained = undefined
  }
  private publish() {
    this.deps.changed({ recording: this.recording, pending: this.turns.length > 0, offline: this.offline })
  }
  private write(operation: () => Promise<void>) {
    this.writes = this.writes.then(operation).catch(() => this.fail('storage'))
  }
  private async open() {
    if (!this.active || this.connecting) return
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
        try { this.receive(JSON.parse(event.data) as Record<string, unknown>) } catch { this.fail('transcription') }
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
  private receive(event: Record<string, unknown>) {
    const flight = this.inFlight
    if (flight && !flight.item && isTranscriptText(event)) {
      this.earlyTranscription.push(event)
      return
    }
    switch (event.type) {
      case 'session.updated':
        clearTimeout(this.responseTimer); clearTimeout(this.offlineTimer)
        this.ready = true; this.offline = false; this.retryDelay = 1000; this.publish(); this.pump(); break
      case 'input_audio_buffer.committed':
        if (flight && typeof event.item_id === 'string') {
          flight.item = event.item_id
          const early = this.earlyTranscription; this.earlyTranscription = []
          early.forEach(item => { if (this.inFlight === flight && item.item_id === flight.item) this.receive(item) })
        }
        break
      case 'conversation.item.input_audio_transcription.delta':
        if (flight?.item === event.item_id && event.content_index === 0 && typeof event.delta === 'string') {
          this.partial += event.delta; this.deps.partial(this.partial)
        }
        break
      case 'conversation.item.input_audio_transcription.completed':
        if (!flight || flight.item !== event.item_id || event.content_index !== 0 || typeof event.transcript !== 'string') break
        clearTimeout(this.responseTimer)
        // Final text replaces the editor's provisional marker; clear it only after insertion.
        this.deps.append(event.transcript)
        this.deps.partial(''); this.partial = ''
        this.turns.shift(); this.inFlight = undefined; this.earlyTranscription = []
        this.write(() => this.deps.journal.remove(flight.turn.id))
        this.publish(); this.pump(); this.completeIfDrained(); break
      case 'conversation.item.input_audio_transcription.failed':
      case 'error': this.fail('transcription'); break
    }
  }
  private partial = ''
  private pump() {
    if (!this.active || !this.ready || this.inFlight) return
    const turn = this.turns[0]
    if (!turn?.sealed) return
    const flight = { turn }
    const generation = this.generation
    this.inFlight = flight
    // Persist before transmission: a lost socket replays the whole unfinished turn.
    void this.writes.then(() => {
      if (!this.active || this.inFlight !== flight || generation !== this.generation || !this.ready) return
      const socket = this.connection!.socket
      try {
        // Keep each base64 frame small, including when replaying an offline turn.
        for (let offset = 0; offset < turn.audio.length; offset += 4800) {
          const bytes = turn.audio.subarray(offset, offset + 4800)
          let raw = ''; for (const byte of bytes) raw += String.fromCharCode(byte)
          socket.send(JSON.stringify({ type: 'input_audio_buffer.append', audio: btoa(raw) }))
        }
        socket.send(JSON.stringify({ type: 'input_audio_buffer.commit' }))
        this.responseTimer = setTimeout(() => this.disconnected(), 30000)
      } catch { this.disconnected() }
    })
  }
  private disconnected() {
    if (!this.active) return
    this.generation++; clearTimeout(this.responseTimer)
    this.ready = false; this.inFlight = undefined; this.earlyTranscription = []; this.partial = ''; this.deps.partial('')
    this.closeConnection()
    if (!this.offline) {
      this.offline = true
      this.offlineTimer = setTimeout(() => {
        this.deps.failure('offline-timeout')
        void (this.deps.stopCapture?.() ?? Promise.resolve()).then(() => this.finish())
      }, OFFLINE_LIMIT_MS)
    }
    this.publish()
    clearTimeout(this.reconnect)
    this.reconnect = setTimeout(() => { void this.open() }, this.retryDelay)
    this.retryDelay = Math.min(this.retryDelay * 2, 8000)
  }
  private fail(kind: VoiceFailure) {
    if (!this.active) return
    this.deps.failure(kind)
    this.dispose(); this.publish()
  }
  private closeConnection() {
    const connection = this.connection; this.connection = undefined
    if (connection) { connection.socket.close(); connection.release() }
  }
  private completeIfDrained() {
    if (this.recording || this.turns.length || !this.active) return
    this.active = false; this.generation++
    clearTimeout(this.reconnect); clearTimeout(this.offlineTimer); clearTimeout(this.responseTimer)
    this.closeConnection()
    this.write(() => this.deps.journal.clear())
    void this.writes.then(() => {
      this.drained?.(); this.drained = undefined
      this.deps.completed?.()
    })
  }
}
