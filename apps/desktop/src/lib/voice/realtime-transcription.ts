import { SPEECH_LEVEL } from '@gugu/session-shared/voice-level'
import { SegmentCutter } from './segment-cutter'
import { BYTES_PER_SECOND, type SegmentTranscriber } from './segment-transcription'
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
interface Dependencies {
  connect(): Promise<VoiceConnection>
  /** Read once per recording from Settings → General → Voice input language. */
  language: TranscriptionLanguage
  files: SegmentTranscriber
  /** The finished recording, one entry per segment; the same segments, in the same order, as `partial`. */
  append(segments: readonly string[]): void
  partial(segments: readonly string[]): void
  changed(state: VoiceState): void
  failure(kind: VoiceFailure, reason?: string): void
  autoStop?(): void
  completed?(): void
}
type ServerEvent = Record<string, unknown>
/**
 * A few seconds of speech. While it is spoken the live model previews it. Once it ends, the live item is committed and
 * the same audio goes to the file endpoint, whose text replaces the preview. Without a live model, or while it cannot
 * be reached, the recording goes on with the file endpoint alone and has no preview.
 *
 * One live item per recording is not enough: the live model sometimes stops writing in the middle of an item, and drops
 * everything said until the next commit. Five of six runs of two public recordings did.
 */
interface Segment {
  chunks: Uint8Array[]
  bytes: number
  speech: number
  sealed: boolean
  /** Frames sent to the live model. */
  sent: number
  committed: boolean
  item?: string
  live: string
  /** Speech sent since the live model last wrote a word. */
  unheard: number
  /** The live text may lack words, so only the file result can finish this segment. */
  missed: boolean
  /** No more live text will come. */
  finished: boolean
  file?: string
  uploading: boolean
  attempts: number
}
const FRAME_BYTES = BYTES_PER_SECOND / 10
const MIN_SPEECH_BYTES = BYTES_PER_SECOND / 5
const STEP_BYTES = BYTES_PER_SECOND / 100
/** Mean square of PCM16 audio at SPEECH_LEVEL. */
const SPEECH_ENERGY = (SPEECH_LEVEL / 5) ** 2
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
const STOP_WAIT_MS = 30000
// The file text is more accurate, so a complete live text waits for it this long after Stop. In 16,000 measured
// uploads, at least 99% were answered sooner at every segment length.
const FILE_WAIT_MS = 3000
// Words came at most 1.4 s of speech apart in ten healthy public recordings, and over 2.1 s apart in every stall.
const STALL_BYTES = 2 * BYTES_PER_SECOND
// A second of silence is a pause to end a segment at, if it holds this much speech.
const PAUSED_SPEECH_BYTES = 2 * BYTES_PER_SECOND
const CONTEXT_CHARS = 96
const ATTEMPTS = 2

/** The voice service itself has no upstream credit (OpenAI error `type`/`code`): no retry can help. */
const SERVICE_UNAVAILABLE = new Set(['insufficient_quota', 'credit_balance_exhausted'])
function serviceUnavailable(event: ServerEvent): string | undefined {
  const error = event.error as { code?: unknown; type?: unknown } | undefined
  return [error?.code, error?.type].find((value): value is string => typeof value === 'string' && SERVICE_UNAVAILABLE.has(value))
}

/** Words of spaced scripts and single Chinese or Japanese characters, which take about as long to say. */
function wordCount(text: string) {
  return text.match(/[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]|(?:(?![\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}])[\p{L}\p{N}])+/gu)?.length ?? 0
}

export class RealtimeTranscription {
  private segments: Segment[] = []
  private readonly cutter = new SegmentCutter()
  private leadIn: Uint8Array[] = []
  private voiced = 0
  private quiet = 0
  private capturedBytes = 0
  private connection?: VoiceConnection
  private ready = false
  private connecting = false
  private active = true
  private recording = false
  private generation = 0
  /** The live model is gone, unlike one still connecting, which gets everything said so far. */
  private interrupted = false
  private limitTimer?: ReturnType<typeof setTimeout>
  private stopping = false
  private uploads = new AbortController()
  private retryable = false
  private deadline?: ReturnType<typeof setTimeout>
  private fileTimer?: ReturnType<typeof setTimeout>
  /** A complete live text waits for its file no longer. */
  private filesLate = false
  private offline = false
  /** The service offers no live model: record with the file endpoint alone. */
  private filesOnly = false
  private filesRefusal?: VoiceAccessError
  /** Whether the file endpoint answered last time. Unknown at first. */
  private answered?: boolean
  private reconnect?: ReturnType<typeof setTimeout>
  private offlineTimer?: ReturnType<typeof setTimeout>
  private responseTimer?: ReturnType<typeof setTimeout>
  private retryDelay = 1000
  private drained?: () => void
  private finishPromise?: Promise<void>
  constructor(private readonly deps: Dependencies) {}

  async start() {
    if (!this.active || this.recording || this.finishPromise) return
    this.recording = true
    this.publish()
    void this.openFiles()
    await this.open()
  }
  private async openFiles() {
    const { signal } = this.uploads
    try {
      await this.deps.files.open(signal)
      if (!signal.aborted) this.filesAnswered()
    } catch (error) { if (!signal.aborted) this.filesFailed(error) }
  }
  private filesAnswered() {
    this.answered = true
    this.checkOffline()
    if (this.recording) this.uploadMissed()
  }
  private filesFailed(error: unknown) {
    if (error instanceof VoiceAccessError && !error.retryable) {
      this.filesRefusal = error
      if (this.filesOnly) this.refuse(error)
      return
    }
    this.answered = false
    this.checkOffline()
  }
  private refuse(error: VoiceAccessError) {
    this.fail(error instanceof DeviceFreeCreditsFullError ? 'device-free-credits-full' : 'transcription', error.reason)
  }
  private fail(kind: VoiceFailure, reason: string) {
    this.deps.failure(kind, reason)
    this.dispose(); this.publish()
  }
  /** Offline means that neither endpoint can be reached. Losing only the preview is not. */
  private checkOffline() {
    const offline = this.recording && !this.ready && this.answered === false
    if (offline === this.offline) return
    this.offline = offline
    clearTimeout(this.offlineTimer)
    if (offline) {
      this.offlineTimer = setTimeout(() => {
        this.deps.failure('offline-timeout')
        this.autoStop()
      }, OFFLINE_LIMIT_MS)
    }
    this.publish()
  }
  audio(chunk: Uint8Array) {
    if (!this.active || !this.recording || this.stopping || !chunk.length) return
    this.limitTimer ??= setTimeout(() => this.autoStop(), RECORDING_LIMIT_MS)
    const remaining = RECORDING_LIMIT_MS * BYTES_PER_SECOND / 1000 - this.capturedBytes
    const end = Math.min(chunk.length, remaining)
    this.capturedBytes += end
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
    this.quiet = speech ? 0 : this.quiet + chunk.length
    // Keep a short lead-in. A click alone does not open a stream. After a second
    // of silence stop paying for quiet, without losing the context of the phrase.
    if (this.voiced < MIN_SPEECH_BYTES || this.quiet > BYTES_PER_SECOND) {
      this.leadIn.push(chunk)
      this.voiced += speech
      if (!speech && this.quiet >= BYTES_PER_SECOND && this.voiced < MIN_SPEECH_BYTES) this.voiced = 0
      if (!this.voiced || this.quiet > BYTES_PER_SECOND) this.leadIn = this.leadIn.slice(-3)
      if (this.quiet > BYTES_PER_SECOND && (this.spoken?.speech ?? 0) >= PAUSED_SPEECH_BYTES) this.seal(this.spoken!)
      if (this.voiced < MIN_SPEECH_BYTES || this.quiet > BYTES_PER_SECOND) return
    } else this.leadIn.push(chunk)
    for (const frame of this.leadIn) this.enqueue(frame)
    this.leadIn = []
  }
  /** The segment being spoken. */
  private get spoken() {
    const last = this.segments.at(-1)
    return last?.sealed ? undefined : last
  }
  private enqueue(chunk: Uint8Array) {
    let segment = this.spoken
    if (!segment) {
      // Nobody hears the live model while it reconnects: this segment waits for its file result.
      const lost = this.interrupted && !this.ready
      segment = { chunks: [], bytes: 0, speech: 0, sealed: false, sent: 0, committed: false,
        live: '', unheard: 0, missed: lost, finished: lost, uploading: false, attempts: 0 }
      this.segments.push(segment)
      this.publish()
    }
    const speech = speechBytes(chunk)
    segment.chunks.push(chunk)
    segment.bytes += chunk.length
    segment.speech += speech
    if (this.ready) segment.unheard += speech
    if (segment.unheard >= STALL_BYTES) segment.missed = true
    this.pump()
    if (this.cutter.add(energyOf(chunk), segment.missed && !segment.finished)) this.seal(segment)
  }
  private seal(segment: Segment) {
    segment.sealed = true
    this.cutter.restart()
    this.pump()
    this.upload(segment)
  }
  private upload(segment: Segment) {
    // A click needs no file. A sound just as short that the live model did not hear may have been a word.
    if (segment.uploading || segment.file !== undefined || segment.speech < (segment.missed ? 1 : MIN_SPEECH_BYTES)) return
    segment.uploading = true
    segment.attempts++
    const { signal } = this.uploads
    const before = this.texts(this.segments.indexOf(segment)).join('').slice(-CONTEXT_CHARS)
    this.deps.files.transcribe(segment.chunks, before, signal).then(text => {
      if (signal.aborted) return
      segment.uploading = false
      segment.file = text.trim()
      this.filesAnswered()
      this.preview()
      this.settle()
    }, error => {
      if (signal.aborted) return
      segment.uploading = false
      this.filesFailed(error)
      // While recording, the preview stands. Stop tries again, as does the next answer if there is no preview.
      if (!this.active || !this.finishPromise) return
      if (!this.settled(segment) && segment.attempts < ATTEMPTS) this.upload(segment)
      else this.settle()
    })
  }
  /** Segments without a preview to stand in for a failed upload. */
  private uploadMissed() {
    for (const segment of this.segments) if (segment.sealed && segment.missed) this.upload(segment)
  }
  private text({ file, live }: Segment) {
    // Losing over a quarter of the words is a stronger signal of truncation than of normal corrections. Not letters:
    // a preview that took Chinese for English has more of them than the right text.
    return file === undefined || wordCount(file) < wordCount(live) * 0.75 ? live : file
  }
  private texts(end = this.segments.length) {
    let before = ''
    return this.segments.slice(0, end).map(segment => {
      const text = this.text(segment)
      const spaced = /[\p{Script=Latin}\d.,!?;:]$/u.test(before) && /^[\p{Script=Latin}\d]/u.test(text)
      before = text || before
      return spaced ? ' ' + text : text
    })
  }
  private settled(segment: Segment) {
    const { file, live, finished, missed, speech } = segment
    // A quiet tail after the last cut holds no words to wait for.
    if (!speech || file !== undefined && this.text(segment) === file) return true
    if (!finished) return false
    if (file !== undefined) return true
    if (segment.uploading && !this.filesLate) return false
    return !missed && (speech < MIN_SPEECH_BYTES || !unexpectedScript(live, this.deps.language))
  }
  /** After Stop, each segment takes its file. A complete live text stands in if the upload fails or takes too long. */
  private settle() {
    if (!this.active || this.recording || !this.finishPromise || this.retryable) return
    const waiting = this.segments.filter(segment => !this.settled(segment))
    if (!waiting.length) this.commitText()
    else if (waiting.some(segment => segment.finished && !segment.uploading)) this.incompleteResult()
    else this.publish()
  }
  finish(mode: 'stop' | 'send' = 'stop'): Promise<void> {
    if (!this.active) return Promise.resolve()
    if (this.finishPromise) return this.finishPromise
    this.recording = false
    clearTimeout(this.limitTimer)
    this.leadIn = []
    this.waitForFinal(mode === 'send' ? SEND_WAIT_MS : STOP_WAIT_MS)
    this.fileTimer = setTimeout(() => { this.filesLate = true; this.settle() }, FILE_WAIT_MS)
    const tail = this.spoken
    if (tail) {
      if (tail.bytes < FRAME_BYTES) {
        tail.chunks.push(new Uint8Array(FRAME_BYTES - tail.bytes))
        tail.bytes = FRAME_BYTES
      }
      this.seal(tail)
    }
    this.uploadUnsettled()
    this.publish()
    this.settle()
    return this.finishPromise!
  }
  private uploadUnsettled() {
    for (const segment of this.segments) {
      if (segment.uploading || this.settled(segment)) continue
      segment.attempts = 0
      this.upload(segment)
    }
  }
  reconnectNow() {
    if (!this.active || !this.recording) return
    this.uploadMissed()
    if (this.connection || this.connecting) return
    clearTimeout(this.reconnect)
    void this.open()
  }
  get incomplete() { return this.retryable }
  /** Stop waiting for the words still to come: what is here and the audio stay, as when the wait times out. */
  stopWaiting() { if (!this.recording && this.finishPromise) this.incompleteResult() }
  retry() {
    if (!this.active || !this.retryable) return Promise.resolve()
    this.retryable = false
    this.waitForFinal(STOP_WAIT_MS)
    this.uploadUnsettled()
    this.publish()
    this.settle()
    return this.finishPromise!
  }
  acceptPreview() {
    if (this.retryable) this.commitText()
  }
  dispose() {
    this.active = false; this.recording = false
    this.disconnect()
    clearTimeout(this.limitTimer)
    clearTimeout(this.deadline); clearTimeout(this.fileTimer)
    this.uploads.abort()
    this.segments = []; this.leadIn = []
    this.deps.partial([])
    this.drained?.(); this.drained = undefined
  }
  private disconnect() {
    this.generation++
    clearTimeout(this.reconnect); clearTimeout(this.offlineTimer); clearTimeout(this.responseTimer)
    this.closeConnection()
    this.ready = false
  }
  private publish() {
    this.deps.changed({ recording: this.recording, offline: this.offline,
      pending: !this.retryable && this.segments.some(segment => !this.settled(segment)) })
  }
  private async open() {
    if (!this.active || this.connecting || this.retryable || this.filesOnly) return
    this.connecting = true
    const generation = ++this.generation
    try {
      const connection = await this.deps.connect()
      if (!this.active || generation !== this.generation) { connection.socket.close(); connection.release(); return }
      this.connection = connection
      const { socket, model } = connection
      // The preview is provisional, so ask for it early. Only this model takes a delay.
      const transcription = { model, ...this.deps.language, ...(model === 'gpt-live-transcribe' && { delay: 'low' }) }
      socket.onopen = () => {
        if (generation !== this.generation) return
        try { socket.send(JSON.stringify({ type: 'session.update', session: { type: 'transcription', audio: { input: {
          format: { type: 'audio/pcm', rate: 24000 }, transcription, turn_detection: null,
        } } } })) } catch { this.disconnected() }
      }
      socket.onmessage = event => {
        if (!this.active || generation !== this.generation) return
        try { this.receive(JSON.parse(event.data) as ServerEvent) } catch { this.disconnected() }
      }
      socket.onclose = () => { if (this.active && generation === this.generation) this.disconnected() }
      this.responseTimer = setTimeout(() => this.disconnected(), 15000)
      // Native WebSocket may already have opened while the credential factory was resolving.
      if (socket.readyState === 1) socket.onopen(new Event('open'))
    } catch (error) {
      if (!this.active || generation !== this.generation) return
      if (!(error instanceof VoiceAccessError) || error.retryable) this.disconnected()
      else if (error.reason !== 'model_unavailable') this.refuse(error)
      else if (this.filesRefusal) this.refuse(this.filesRefusal)
      else {
        this.filesOnly = this.interrupted = true
        this.loseLive(...this.segments)
        this.settle()
      }
    } finally { this.connecting = false }
  }
  private receive(event: ServerEvent) {
    switch (event.type) {
      case 'session.updated': this.listen(); break
      case 'input_audio_buffer.committed': this.segmentOf(event); break
      case 'conversation.item.input_audio_transcription.delta': this.receiveDelta(event); break
      case 'conversation.item.input_audio_transcription.completed': this.receiveFinal(event); break
      case 'conversation.item.input_audio_transcription.failed': this.loseLive(this.segmentOf(event)); this.settle(); break
      case 'error': this.receiveError(event); break
    }
  }
  private receiveError(event: ServerEvent) {
    const reason = serviceUnavailable(event)
    if (reason) this.fail('transcription', reason)
    else this.disconnected()
  }
  private listen() {
    clearTimeout(this.responseTimer)
    this.ready = true
    this.checkOffline()
    const cut = this.spoken
    if (cut?.finished) {
      // Bursting an old recording into a fresh connection can return a successful
      // but truncated transcript. Preview from a new segment, with fresh samples only.
      if (cut.speech >= MIN_SPEECH_BYTES) this.seal(cut)
      // Hardly begun, so the new connection hears it whole. Otherwise the rest of it would have no preview.
      else Object.assign(cut, { sent: 0, item: undefined, live: '', unheard: 0, missed: false, finished: false })
    }
    this.publish(); this.pump()
  }
  /** Items start and are committed in order, so an unknown one belongs to the first segment without one. */
  private segmentOf(event: ServerEvent) {
    const { item_id: id } = event
    if (typeof id !== 'string' || (event.content_index ?? 0) !== 0) return
    const segment = this.segments.find(({ item }) => item === id)
      ?? this.segments.find(({ item, sent, finished }) => !item && sent && !finished)
    if (!segment || segment.finished) return
    segment.item = id
    return segment
  }
  private receiveDelta(event: ServerEvent) {
    const segment = this.segmentOf(event)
    if (!segment || typeof event.delta !== 'string') return
    segment.live += event.delta
    this.retryDelay = 1000
    if (/[\p{L}\p{N}]/u.test(event.delta)) segment.unheard = 0
    this.preview()
  }
  private receiveFinal(event: ServerEvent) {
    const segment = this.segmentOf(event)
    if (!segment?.committed || typeof event.transcript !== 'string') return
    const { seconds } = (event.usage ?? {}) as { seconds?: number }
    if (seconds !== undefined && (seconds + 1) * BYTES_PER_SECOND < segment.bytes) segment.missed = true
    segment.live = event.transcript
    segment.finished = true
    if (!this.segments.some(({ committed, finished }) => committed && !finished)) clearTimeout(this.responseTimer)
    this.preview(); this.publish(); this.settle()
  }
  private preview() { this.deps.partial(this.texts()) }
  private pump() {
    if (!this.active || !this.ready) return
    const { socket } = this.connection!
    try {
      for (const segment of this.segments) {
        if (segment.committed || segment.finished) continue
        while (segment.sent < segment.chunks.length) {
          const frame = segment.chunks[segment.sent++]
          socket.send(JSON.stringify({ type: 'input_audio_buffer.append', audio: btoa(String.fromCharCode(...frame)) }))
        }
        if (!segment.sealed) return
        segment.committed = true
        if (this.recording) {
          clearTimeout(this.responseTimer)
          this.responseTimer = setTimeout(() => this.disconnected(), 30000)
        }
        socket.send(JSON.stringify({ type: 'input_audio_buffer.commit' }))
      }
    } catch { this.disconnected() }
  }
  /** Segments the live model will not finish keep their preview and wait for the file result. */
  private loseLive(...segments: (Segment | undefined)[]) {
    for (const segment of segments) if (segment && !segment.finished) segment.finished = segment.missed = true
  }
  private disconnected() {
    if (!this.active) return
    // A working session that drops may mean the network is gone. One that never worked says nothing about it,
    // unless nothing else can finish the recording.
    if (this.ready || this.filesRefusal) this.answered = false
    this.interrupted = true
    this.generation++; clearTimeout(this.responseTimer)
    this.ready = false
    this.loseLive(...this.segments)
    this.closeConnection()
    if (!this.recording) { this.settle(); return }
    this.checkOffline()
    this.publish()
    clearTimeout(this.reconnect)
    this.reconnect = setTimeout(() => { void this.open() }, this.retryDelay)
    this.retryDelay = Math.min(this.retryDelay * 2, 8000)
  }
  private closeConnection() {
    const connection = this.connection; this.connection = undefined
    if (connection) { connection.socket.close(); connection.release() }
  }
  private commitText() {
    const texts = this.texts()
    if (texts.some(Boolean)) this.deps.append(texts)
    this.dispose()
    this.deps.completed?.()
  }
  private waitForFinal(limit: number) {
    this.finishPromise = new Promise<void>(resolve => { this.drained = resolve })
    this.deadline = setTimeout(() => this.incompleteResult(), limit)
  }
  /** Keep the preview and let the user ask again. */
  private incompleteResult() {
    if (!this.active || this.retryable) return
    this.disconnect()
    clearTimeout(this.deadline)
    this.loseLive(...this.segments)
    this.uploads.abort(); this.uploads = new AbortController()
    for (const segment of this.segments) segment.uploading = false
    this.offline = false
    this.retryable = true
    this.publish()
    this.deps.failure('incomplete')
    this.drained?.(); this.drained = undefined
  }
}
