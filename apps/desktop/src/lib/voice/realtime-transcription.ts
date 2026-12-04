import { VoiceAccessError } from './voice-access'
/** OpenAI transcription protocol; audio and credentials never enter application logs. */
export interface VoiceSocket {
  readyState: number
  onopen: ((event: Event) => void) | null
  onmessage: ((event: MessageEvent) => void) | null
  onclose: ((event: CloseEvent) => void) | null
  send(data: string): void
  close(): void
}
export interface VoiceConnection { socket: VoiceSocket; release(): void }
export interface VoiceJournal {
  save(id: string, audio: Uint8Array): Promise<void>
  remove(id: string): Promise<void>
  clear(): Promise<void>
}
export type VoiceFailure = 'transcription' | 'storage' | 'offline-timeout'
export interface VoiceState { recording: boolean; pending: boolean; offline: boolean }
interface Dependencies {
  connect(): Promise<VoiceConnection>
  journal: VoiceJournal
  append(text: string): void
  partial(text: string): void
  changed(state: VoiceState): void
  failure(kind: VoiceFailure, reason?: string): void
  stopCapture?(): Promise<void>
  completed?(): void
  /** Guides the transcription model's wording, such as which script it writes Chinese in. */
  prompt?: string
}
interface Turn { id: string; audio: Uint8Array; sealed: boolean }
const TURN_BYTES = 24000 * 2 * 2
const MIN_TURN_BYTES = 24000 * 2 / 10
export const OFFLINE_LIMIT_MS = 120000
const isTranscriptText = (event: Record<string, unknown>) => event.content_index === 0 && typeof event.item_id === 'string'
  && (event.type === 'conversation.item.input_audio_transcription.delta' || event.type === 'conversation.item.input_audio_transcription.completed')

export class RealtimeTranscription {
  private turns: Turn[] = []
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
    let offset = 0
    while (offset < chunk.length) {
      let turn = this.turns.at(-1)
      if (!turn || turn.sealed) {
        turn = { id: String(++this.serial), audio: new Uint8Array(), sealed: false }
        this.turns.push(turn)
      }
      const length = Math.min(TURN_BYTES - turn.audio.length, chunk.length - offset)
      const next = new Uint8Array(turn.audio.length + length)
      next.set(turn.audio); next.set(chunk.subarray(offset, offset + length), turn.audio.length)
      turn.audio = next
      turn.sealed = next.length === TURN_BYTES
      offset += length
      const saved = turn
      this.write(() => this.deps.journal.save(saved.id, next))
    }
    this.pump()
  }
  finish(): Promise<void> {
    if (!this.active) return Promise.resolve()
    if (this.finishPromise) return this.finishPromise
    this.recording = false
    const tail = this.turns.at(-1)
    if (tail && !tail.sealed) {
      // The API rejects commits shorter than 100 ms. Pad only the final short tail with silence.
      if (tail.audio.length < MIN_TURN_BYTES) {
        const padded = new Uint8Array(MIN_TURN_BYTES); padded.set(tail.audio); tail.audio = padded
      }
      tail.sealed = true
      this.write(() => this.deps.journal.save(tail.id, tail.audio))
    }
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
          format: { type: 'audio/pcm', rate: 24000 }, transcription: { model: 'gpt-4o-transcribe', ...this.deps.prompt ? { prompt: this.deps.prompt } : {} }, turn_detection: null,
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
        this.deps.failure('transcription', error.reason); this.dispose(); this.publish()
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
        this.deps.partial(''); this.partial = ''
        this.deps.append(event.transcript)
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
