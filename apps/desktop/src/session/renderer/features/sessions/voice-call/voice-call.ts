import { translateSessionMessage } from '@renderer/localization/locale-store'
import { rendererLogger } from '@/lib/log'
import { anySignal } from '@gugu/core/shared/anySignal'
import type { CallSessionFailure } from './prepare-call-session'
import type { TranscriptTurn } from '@gugu/session-core/acp/client'
import { type RealtimeVoiceCommand, type RealtimeVoiceEvent, type VoiceCallPreferences, type VoiceCallAudio } from '../../../../../../shared/agent-voice-call'
import { RealtimeMicrophoneGate, UtteranceDetector, pcm16, wavBase64 } from './audio'
import { readableSentences, type SpokenText } from './readable-sentences'
import type { VoiceCallTransport } from './voice-call-transport'
import { RealtimeTask } from './realtime-task'
import { RealtimeReports, type TaskReport } from './realtime-reports'
import workletUrl from './capture-worklet.mjs?url'

const log = rendererLogger('voice-call')
const replyBatchLimit = 200
const replyAudioAheadSeconds = 5

type PlaybackChunk = { buffer: AudioBuffer; offset: number }

interface CallOptions {
  sessionId: string
  prepare: (signal: AbortSignal) => Promise<{ kind: CallSessionFailure; detail?: string } | null>
  transport: VoiceCallTransport
  greeting: () => string
  greetOnConnect?: boolean
  realtimeInstructions?: string
  singleVoicePrompt?: string
  send: (text: string, id: string) => Promise<unknown>
  error: (message: 'mic' | 'connect' | 'realtimeFailed' | 'transcribe' | 'playback' | 'send' | CallSessionFailure, detail?: string) => void
  closed: () => void
  activity: (level: number) => void
  realtime?: { turnIds: 'timeline' | 'reference'; acknowledgement: (task: string) => string; cancel: (id: string, turnId?: string) => Promise<{ message: string; removed?: boolean }>; needsPermission: (turnId: string) => boolean }
}

export class AgentVoiceCall {
  private static activeCall: AgentVoiceCall | undefined
  private readonly id = crypto.randomUUID()
  private readonly context = new AudioContext()
  private readonly inputs = new Set<string>()
  private readonly ownedTurns = new Set<string>()
  private recognitionTail = Promise.resolve()
  private recognition?: AbortController
  private streamingInput?: { id: string; failed: boolean }
  private readonly streamingIds = new Set<string>()
  private readonly transcriptParts: string[] = []
  private generation = 0
  private queuedUtterances = 0
  private readonly heard = new Map<string, SpokenText>()
  private readonly suppressed = new Set<string>()
  private readonly playing = new Map<AudioBufferSourceNode, PlaybackChunk & { start: number }>()
  private pausedAudio: PlaybackChunk[] | undefined
  private readonly queue: string[] = []
  private readonly detector: UtteranceDetector
  private readonly lifetime = new AbortController()
  private readonly task?: RealtimeTask
  private readonly reports = new RealtimeReports()
  private userTurn = 0
  private delegatedAtTurn = 0
  private connectionGeneration = 0
  private delegatedOnConnection = 0
  private reconnectContext?: TaskReport
  private binaryAttempt?: string
  private reportSynthesis?: string
  private contextReportId?: string
  private reportTimer?: ReturnType<typeof setTimeout>
  private reportDeadline?: ReturnType<typeof setTimeout>
  private reportPlaybackTimer?: ReturnType<typeof setTimeout>
  private quietUntil = 0
  private connectingRealtime = false
  private reconnectTimer?: ReturnType<typeof setTimeout>
  private onRealtime?: () => void
  private realtimeStarted = false
  private sendingAudio = false
  private samplePhase = 0
  private sampleSum = 0
  private sampleCount = 0
  private pcmOffset = 0
  private pcmPacket = new Uint8Array(640)
  private readonly micGate = new RealtimeMicrophoneGate()
  private readonly pcmQueue: Uint8Array[] = []
  private readonly onAudio: () => void
  private synthesisLifetime?: AbortController
  private mic?: MediaStream
  private worklet?: AudioWorkletNode
  private timer?: ReturnType<typeof setTimeout>
  private greetingTimer?: ReturnType<typeof setTimeout>
  private recording = false
  private synthesis?: string
  private synthesizingPrompt = false
  private currentTurn?: string
  private nextAudio = 0
  private closed = false
  private muted = false
  private registered = false
  private preferences: VoiceCallPreferences = { speaker: 'default', rate: 0 }
  private lastMeterAt = 0
  private previewing = false

  constructor(private readonly options: CallOptions) {
    this.detector = new UtteranceDetector(this.context.sampleRate, () => this.interrupt(),
      (frames, final) => this.capture(frames, final), options.transport.startRecognition ? 180 : undefined)
    this.onAudio = options.transport.subscribeAudio(data => {
      this.play(data)
    })
    const realtime = options.realtime
    if (realtime) this.task = new RealtimeTask({
      ...realtime, translate: translateSessionMessage, submit: options.send,
      onDelegated: task => {
        this.delegatedAtTurn = this.userTurn
        this.delegatedOnConnection = this.connectionGeneration
        if (this.realtimeStarted && !this.closed && !this.synthesis && !this.playing.size) {
          this.synthesize(realtime.acknowledgement(task), this.preferences, true)
        }
      },
      result: (callId, output, completion) => {
        if (this.closed) return
        if (completion) {
          const sameConnection = this.delegatedOnConnection === this.connectionGeneration
          this.reports.enqueue({ ...completion, output, callId: sameConnection ? callId : undefined, userTurn: this.delegatedAtTurn })
          this.scheduleReport()
        } else if (this.realtimeStarted) this.sendRealtimeResult(callId, { result: output })
      },
    })
    AgentVoiceCall.activeCall?.close()
    AgentVoiceCall.activeCall = this
  }

  async start(): Promise<void> {
    try {
      const resume = this.context.resume()
      void resume.catch(() => {})
      const mic = await navigator.mediaDevices.getUserMedia({ audio: {
        channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true,
      } })
      if (this.closed) { mic.getTracks().forEach(track => track.stop()); return }
      this.mic = mic
      await resume
      if (this.closed) return
      await this.context.audioWorklet.addModule(workletUrl)
      if (this.closed) return
    } catch {
      if (!this.closed) { this.options.error('mic'); this.close() }
      return
    }
    let stage = 'session-prepare'
    try {
      const failure = await this.registerSession()
      if (this.closed) return
      if (failure) {
        this.options.error(failure.kind, failure.detail)
        this.close()
        return
      }
      stage = 'capture-start'
      this.renewLease()
      if (this.task) {
        this.onRealtime = this.options.transport.subscribeRealtime!(message => {
          if (message.id !== this.id || this.closed) return
          this.handleRealtimeEvent(message.event)
        })
        try {
          await this.connectRealtime()
        } catch {
          if (!this.closed) {
            this.options.error('realtimeFailed')
            this.close()
          }
          return
        }
        if (this.closed) return
      }
      this.worklet = new AudioWorkletNode(this.context, 'gugu-voice-call-capture')
      this.worklet.onprocessorerror = () => this.connectionLost('capture-processor')
      this.worklet.port.onmessage = ({ data }: MessageEvent<Float32Array>) => {
        if (this.closed || this.muted || this.previewing) return
        if (this.task && this.realtimeStarted) this.streamMic(data)
        else if (!this.task) this.detector.push(data)
        if (performance.now() - this.lastMeterAt >= 80 && !this.playing.size) {
          this.lastMeterAt = performance.now()
          this.options.activity(Math.min(1, Math.sqrt(data.reduce((sum, sample) => sum + sample * sample, 0) / data.length) * 10))
        }
      }
      this.context.createMediaStreamSource(this.mic).connect(this.worklet)
      // The capture processor leaves its output silent. Connecting it keeps mobile WebViews scheduling it.
      this.worklet.connect(this.context.destination)
      for (const track of this.mic.getTracks()) track.onended = () => this.connectionLost('microphone-ended')
      // Start listening first so speech at pickup can suppress the greeting.
      if (this.options.greetOnConnect !== false) {
        this.greetingTimer = setTimeout(() => {
          if (this.closed || this.pausedAudio || this.synthesis || this.playing.size) return
          this.synthesize(this.options.greeting(), this.preferences, true)
        }, 400)
      }
    } catch { this.connectionLost(stage) }
  }

  private async registerSession(): ReturnType<CallOptions['prepare']> {
    // A stopped agent may lose its channel between the ready snapshot and registration.
    // Re-read its lifecycle once, keeping the same call ID and respecting hangup.
    for (let attempt = 0; attempt < 2; attempt++) {
      const failure = await this.options.prepare(this.lifetime.signal)
      if (failure || this.closed) return failure
      this.registered = true
      if (await this.setActive(true) || this.closed) return null
      log.warn({ attempt }, 'Agent rejected voice registration')
      if (!attempt) await new Promise(resolve => setTimeout(resolve, 750))
      if (this.closed) return null
    }
    return { kind: 'session-unavailable' }
  }

  private handleRealtimeEvent(event: RealtimeVoiceEvent): void {
    switch (event.type) {
      case 'closed': this.degradeRealtime('provider-closed'); break
      case 'speech-start':
        if (this.muted) break
        this.userTurn++
        this.reports.speechStarted()
        if (this.reports.active) this.resetReportAttempt()
        this.stopAudio()
        break
      case 'report-audio':
      case 'report-end':
      case 'report-failed':
        this.handleReportEvent(event)
        break
      case 'speech-end':
        this.reports.speechEnded()
        this.deferReport(250)
        break
      case 'interrupt':
        if (this.binaryAttempt || this.reportSynthesis) break
        if (this.reports.hasReportAudio) this.resetReportAttempt()
        this.stopAudio()
        this.scheduleReport()
        break
      case 'audio': this.handleRealtimeAudio(event.pcm); break
      case 'audio-end':
        if (this.binaryAttempt || this.reportSynthesis) break
        if (this.reports.end()) clearTimeout(this.reportDeadline)
        this.reportPlaybackDrained()
        this.deferReport(250)
        break
      case 'tool': this.handleRealtimeTool(event); break
    }
  }

  private handleReportEvent(event: Extract<RealtimeVoiceEvent, { attemptId: string }>): void {
    if (event.attemptId !== this.binaryAttempt) return
    switch (event.type) {
      case 'report-audio':
        this.reports.audio()
        this.play({ id: this.id, pcm: event.pcm, sampleRate: 24_000 })
        break
      case 'report-end':
        clearTimeout(this.reportDeadline)
        if (!this.reports.end()) { this.resetReportAttempt(); this.deferReport(1_000); break }
        this.reportPlaybackDrained()
        break
      case 'report-failed':
        this.resetReportAttempt()
        this.stopAudio()
        this.deferReport(1_000)
        break
    }
  }

  private handleRealtimeAudio(pcm: Uint8Array): void {
    if (this.binaryAttempt || this.reportSynthesis) return
    clearTimeout(this.reportPlaybackTimer)
    clearTimeout(this.greetingTimer)
    if (this.synthesizingPrompt) this.stopSynthesis()
    this.reports.audio()
    if (this.reports.hasReportAudio) clearTimeout(this.reportDeadline)
    this.deferReport(250)
    this.play({ id: this.id, pcm, sampleRate: 24_000 })
  }

  private handleRealtimeTool(event: Extract<RealtimeVoiceEvent, { type: 'tool' }>): void {
    if (event.name === 'end_call') { this.close(); return }
    clearTimeout(this.greetingTimer)
    if (event.name === 'report_task') {
      this.sendRealtimeResult(event.callId, { result: this.reports.read() ?? translateSessionMessage('voice.call.task.noReport') })
      if (this.reports.active && !this.reports.hasReportAudio) this.armReportDeadline()
    } else {
      void this.task?.call(event.callId, event.name, event.args)
      this.deferReport(250)
    }
  }

  private command(command: RealtimeVoiceCommand): void {
    void this.options.transport.realtime!(command).catch(() => this.connectionLost('mic-uplink'))
  }

  private streamMic(data: Float32Array): void {
    for (const sample of data) {
      this.sampleSum += sample
      this.sampleCount++
      this.samplePhase += 16_000
      if (this.samplePhase < this.context.sampleRate) continue
      this.samplePhase -= this.context.sampleRate
      const pcm = Math.max(-32768, Math.min(32767, this.sampleSum / this.sampleCount * 32768))
      this.pcmPacket[this.pcmOffset++] = pcm & 255
      this.pcmPacket[this.pcmOffset++] = (pcm >> 8) & 255
      this.sampleSum = this.sampleCount = 0
      if (this.pcmOffset !== this.pcmPacket.length) continue
      this.queueRealtimeMicrophone(this.pcmPacket)
      this.pcmPacket = new Uint8Array(640)
      this.pcmOffset = 0
    }
    this.flushMic()
  }

  private flushMic(): void {
    if (this.closed || this.muted || this.sendingAudio || !this.pcmQueue.length) return
    const packets = this.pcmQueue.splice(0, 6)
    const pcm = new Uint8Array(packets.length * 640)
    packets.forEach((packet, index) => pcm.set(packet, index * 640))
    this.sendingAudio = true
    void this.options.transport.realtime!({ type: 'audio', id: this.id, pcm })
      .catch(() => this.connectionLost('mic-uplink')).finally(() => { this.sendingAudio = false; this.flushMic() })
  }

  private renewLease(retrying = false): void {
    // The host lease lasts 15 seconds. A transient rejection during a channel
    // change should not end a live call, but permanent loss must stop capture.
    this.timer = setTimeout(async () => {
      if (this.closed) return
      const ok = await this.setActive(true).catch(() => false)
      if (this.closed) return
      if (ok) this.renewLease()
      else if (!retrying) this.renewLease(true)
      else this.connectionLost('agent-lease-rejected')
    }, retrying ? 750 : 4_000)
  }

  private setActive(active: boolean): Promise<boolean> {
    return this.options.transport.request({
      type: 'state', id: this.id, sessionId: this.options.sessionId, active,
      ...(active && this.options.singleVoicePrompt ? { prompt: this.options.singleVoicePrompt } : {}),
    })
  }

  private connectionLost(stage: string): void {
    if (this.closed) return
    if (stage === 'mic-uplink') {
      this.degradeRealtime(stage)
      return
    }
    log.warn({ stage }, 'Voice call disconnected')
    this.options.error('connect')
    this.close()
  }

  private degradeRealtime(stage: string): void {
    if (this.closed || !this.realtimeStarted) return
    log.warn({ stage }, 'Realtime voice fallback')
    this.realtimeStarted = false
    this.connectionGeneration++
    this.contextReportId = undefined
    this.micGate.reset()
    this.pcmQueue.length = 0
    this.sampleSum = this.sampleCount = this.samplePhase = this.pcmOffset = 0
    this.stopAudio()
    this.resetReportAttempt()
    this.reconnectContext = this.reports.disconnected()
    this.reports.speechEnded()
    this.retryRealtime()
  }

  private async connectRealtime(): Promise<void> {
    this.connectingRealtime = true
    try {
      await this.options.transport.realtime!({
        type: 'start', id: this.id, preferences: this.preferences,
        ...(this.options.realtimeInstructions !== undefined && { instructions: this.options.realtimeInstructions }),
        ...(this.options.greetOnConnect !== undefined && { greetOnConnect: this.options.greetOnConnect }),
      } satisfies RealtimeVoiceCommand)
      if (this.closed) return
      this.realtimeStarted = true
      if (this.reconnectContext) this.sendReportContext(this.reconnectContext)
      if (this.muted) this.command({ type: 'mute', id: this.id, muted: true })
      this.deferReport(250)
    } finally { this.connectingRealtime = false }
  }

  private retryRealtime(): void {
    clearTimeout(this.reconnectTimer)
    this.reconnectTimer = setTimeout(() => {
      if (this.closed || this.realtimeStarted || this.connectingRealtime) return
      void this.connectRealtime().catch(() => this.retryRealtime())
    }, 1_500)
  }

  private sendRealtimeResult(callId: string, value: object): void {
    this.command({ type: 'result', id: this.id, callId, output: JSON.stringify(value) })
  }

  private sendReportContext({ id, task, output }: TaskReport): void {
    if (this.contextReportId === id) return
    this.contextReportId = id
    this.command({ type: 'context', id: this.id, task, output })
  }

  private deferReport(delay: number): void {
    this.quietUntil = Math.max(this.quietUntil, performance.now() + delay)
    this.scheduleReport()
  }

  private scheduleReport(): void {
    clearTimeout(this.reportTimer)
    if (!this.reports.needsReport || !this.realtimeStarted || this.closed || this.reports.waitingForSpeechEnd) return
    this.reportTimer = setTimeout(() => {
      if (this.playing.size || this.synthesis) return
      if (performance.now() < this.quietUntil) { this.scheduleReport(); return }
      const delivery = this.reports.nextDelivery(this.userTurn)
      if (!delivery) return
      if (delivery.type === 'tool') {
        const { task, output } = delivery.report
        this.sendRealtimeResult(delivery.callId, { event: 'background_task_completed', task, result: output })
      } else {
        const { task, output } = delivery.report
        this.sendReportContext(delivery.report)
        if (delivery.type === 'synthesize') {
          const sentences = readableSentences(output, { offset: 0, inCode: false }, true)
          const text = sentences.join(' ').slice(0, replyBatchLimit) || translateSessionMessage('voice.call.task.empty')
          this.synthesize(text, this.preferences, false, true)
          this.armReportDeadline()
          return
        }
        const attemptId = crypto.randomUUID()
        this.binaryAttempt = attemptId
        this.command({ type: 'speak-report', id: this.id, attemptId, task, output })
      }
      this.armReportDeadline()
    }, Math.max(0, this.quietUntil - performance.now()))
  }

  private armReportDeadline(): void {
    clearTimeout(this.reportDeadline)
    this.reportDeadline = setTimeout(() => {
      const stopReportPlayback = Boolean(this.binaryAttempt || this.reportSynthesis)
      this.resetReportAttempt()
      if (stopReportPlayback) this.stopAudio()
      this.deferReport(1_000)
    }, this.binaryAttempt || this.reportSynthesis ? 27_000 : 3_000)
  }

  private resetReportAttempt(): void {
    clearTimeout(this.reportDeadline)
    clearTimeout(this.reportPlaybackTimer)
    this.reportSynthesis = undefined
    this.reports.interrupt()
    const attemptId = this.binaryAttempt
    this.binaryAttempt = undefined
    if (attemptId && this.realtimeStarted) this.command({ type: 'cancel-report', id: this.id, attemptId })
  }

  private reportPlaybackDrained(): void {
    if (!this.playing.size) {
      clearTimeout(this.reportPlaybackTimer)
      if (this.reports.drained()) {
        this.binaryAttempt = undefined
        clearTimeout(this.reportDeadline)
      } else if (!this.binaryAttempt && !this.reportSynthesis && this.reports.hasReportAudio) {
        // Some responses stop streaming without an audio-end event. Wait for any late chunks.
        this.reportPlaybackTimer = setTimeout(() => {
          if (this.reports.end()) this.reportPlaybackDrained()
        }, 1_000)
      }
    }
    this.scheduleReport()
  }

  private queueRealtimeMicrophone(packet: Uint8Array): void {
    const { packets, started, speaking } = this.micGate.push(packet, this.playing.size > 0 || this.reports.hasReportAudio)
    if (started) this.interruptRealtimePlayback()
    if (this.reports.observeMicSpeech(speaking)) this.scheduleReport()
    if (speaking) this.quietUntil = Math.max(this.quietUntil, performance.now() + 250)
    // Allow the 35-packet pre-roll burst plus the existing 30 live packets.
    this.pcmQueue.push(...packets)
    if (this.pcmQueue.length > 65) this.pcmQueue.splice(0, this.pcmQueue.length - 65)
  }

  private interruptRealtimePlayback(): void {
    const wasBinary = Boolean(this.binaryAttempt)
    const wasPlaying = this.playing.size > 0 || this.reports.active
    this.reports.speechStarted()
    if (this.reports.active) this.resetReportAttempt()
    this.stopAudio()
    if (!wasBinary && wasPlaying) this.command({ type: 'cancel-response', id: this.id })
    this.deferReport(250)
  }

  setPreferences(preferences: VoiceCallPreferences): void { this.preferences = preferences }

  mute(muted: boolean): void {
    this.muted = muted
    if (muted) this.reports.speechEnded()
    this.scheduleReport()
    if (this.realtimeStarted) {
      this.micGate.reset()
      this.pcmQueue.length = 0
      this.sampleSum = this.sampleCount = this.samplePhase = this.pcmOffset = 0
      this.command({ type: 'mute', id: this.id, muted })
    }
    for (const track of this.mic?.getTracks() ?? []) track.enabled = !muted
    this.detector.reset()
    this.recording = false
    if (muted && this.pausedAudio) {
      this.generation++
      this.recognition?.abort()
      this.cancelStreamingInputs()
      this.transcriptParts.length = 0
      this.resumeAudio()
    }
  }

  private interrupt(): void {
    this.recording = true
    clearTimeout(this.greetingTimer)
    this.pauseAudio()
  }

  private pauseAudio(): void {
    if (this.pausedAudio) return
    const now = this.context.currentTime
    this.pausedAudio = []
    for (const { buffer, offset, start } of this.playing.values()) {
      const nextOffset = offset + Math.max(0, now - start)
      if (nextOffset < buffer.duration) this.pausedAudio.push({ buffer, offset: nextOffset })
    }
    this.stopPlayback()
    this.options.activity(0)
  }

  private resumeAudio(): void {
    const chunks = this.pausedAudio
    this.pausedAudio = undefined
    for (const chunk of chunks ?? []) this.scheduleAudio(chunk)
    this.pump()
  }

  private stopPlayback(): void {
    for (const source of this.playing.keys()) {
      source.onended = null
      source.stop()
      source.disconnect()
    }
    this.playing.clear()
    this.nextAudio = 0
  }

  private stopAudio(): void {
    clearTimeout(this.greetingTimer)
    this.queue.length = 0
    this.pausedAudio = undefined
    this.stopSynthesis()
    this.previewing = false
    this.stopPlayback()
  }

  private stopSynthesis(): void {
    if (this.synthesis) this.cancel(this.synthesis)
    this.synthesisLifetime?.abort()
    this.synthesisLifetime = undefined
    this.synthesis = undefined
    this.synthesizingPrompt = false
  }

  private cancel(id: string): void {
    void this.options.transport.request({ type: 'cancel', id }).catch(() => {})
  }

  private cancelStreamingInputs(): void {
    this.streamingInput = undefined
    for (const id of this.streamingIds) this.options.transport.cancelRecognition?.(id)
    this.streamingIds.clear()
  }

  private streamInput(frames: Float32Array[], final: boolean): void {
    const input = this.streamingInput ??= { id: crypto.randomUUID(), failed: false }
    if (final) this.streamingInput = undefined
    if (this.queuedUtterances >= 30) this.failStreamingInput(input)
    if (input.failed) {
      if (final) void this.submitTranscript(this.generation)
      return
    }
    const generation = this.generation
    this.queuedUtterances++
    this.recognitionTail = this.recognitionTail.then(async () => {
      try {
        if (this.closed || generation !== this.generation || input.failed) return
        if (!this.streamingIds.has(input.id)) {
          this.streamingIds.add(input.id)
          await this.options.transport.startRecognition!(input.id)
        }
        if (this.closed || generation !== this.generation || input.failed) return
        const reply = await this.sendRecognitionPackets(input, generation, pcm16(frames, this.context.sampleRate), final)
        if (final && generation === this.generation && !input.failed && reply?.text.trim()) this.transcriptParts.push(reply.text.trim())
      } catch {
        if (!this.closed && generation === this.generation) this.failStreamingInput(input)
      } finally {
        if (final) this.streamingIds.delete(input.id)
        this.queuedUtterances--
        if (!this.queuedUtterances) void this.submitTranscript(this.generation)
      }
    })
  }

  private async sendRecognitionPackets(input: { id: string; failed: boolean }, generation: number, pcm: Uint8Array, final: boolean) {
    const packetBytes = 6_400 // 200 ms of mono PCM16 at 16 kHz.
    let offset = 0
    for (; offset + packetBytes < pcm.length; offset += packetBytes) {
      await this.options.transport.sendRecognition!(input.id, pcm.subarray(offset, offset + packetBytes), false)
      if (this.closed || generation !== this.generation || input.failed) return
    }
    return await this.options.transport.sendRecognition!(input.id, pcm.subarray(offset), final)
  }

  private failStreamingInput(input: { id: string; failed: boolean }): void {
    if (input.failed) return
    input.failed = true
    this.options.transport.cancelRecognition?.(input.id)
    this.streamingIds.delete(input.id)
    this.options.error('transcribe')
  }

  private capture(frames: Float32Array[], final: boolean): void {
    this.recording = !final
    if (this.options.transport.startRecognition) {
      this.streamInput(frames, final)
      return
    }
    const generation = this.generation
    this.queuedUtterances++
    this.recognitionTail = this.recognitionTail.then(async () => {
      let recognition: AbortController | undefined
      try {
        if (this.closed || generation !== this.generation) return
        const id = crypto.randomUUID()
        recognition = new AbortController()
        this.recognition = recognition
        const signal = anySignal([this.lifetime.signal, recognition.signal])
        const reply = await this.options.transport.request<{ text: string }>(
          { type: 'transcribe', id, wavBase64: wavBase64(frames, this.context.sampleRate) }, signal,
        )
        if (!signal.aborted && generation === this.generation && reply.text.trim()) this.transcriptParts.push(reply.text.trim())
      } catch {
        if (!this.closed && !recognition?.signal.aborted && generation === this.generation) this.options.error('transcribe')
      } finally {
        if (this.recognition === recognition) this.recognition = undefined
        this.queuedUtterances--
        if (this.queuedUtterances === 0) void this.submitTranscript(this.generation)
      }
    })
  }

  private async submitTranscript(generation: number): Promise<void> {
    if (this.closed || generation !== this.generation || this.recording || this.queuedUtterances > 0) return
    const text = this.transcriptParts.join(' ').trim()
    this.transcriptParts.length = 0
    if (!/[\p{L}\p{N}]/u.test(text)) {
      this.resumeAudio()
      return
    }
    if (this.currentTurn) this.suppressed.add(this.currentTurn)
    this.stopAudio()
    const id = crypto.randomUUID()
    this.inputs.add(id)
    try { await this.options.send(text, id) }
    catch {
      this.inputs.delete(id)
      if (!this.closed) this.options.error('send')
    }
  }

  observeMobileTimeline(turns: readonly TranscriptTurn[], idle = false): void {
    const active = turns.findLast(turn => !turn.outcome && !turn.endedAt && !turn.id.startsWith('pending:'))
    this.observeTranscript(turns.filter(turn => turn !== active), active, idle)
  }

  observeTranscript(committed: readonly TranscriptTurn[], active: TranscriptTurn | undefined, idle = false): void {
    if (this.closed) return
    if (this.task) {
      this.task.observeTranscript(committed, active, idle)
      return
    }
    for (const turn of committed) this.observe(turn, Boolean(turn.outcome || turn.endedAt))
    this.observe(active, false)
  }

  observe(turn: TranscriptTurn | undefined, ended: boolean): void {
    if (!turn || this.closed || turn.id.startsWith('pending:')) return
    // Do not consume the client ID while only the user bubble is visible. Its
    // final native turn can have a different identity on the next refresh.
    if (!ended && !turn.items.some(item => item.kind === 'message' && item.role === 'assistant' && !item.ownerNotification && item.text.trim())) return
    const turnId = turn.referenceId ?? turn.id
    this.claimVoiceTurn(turn, turnId)
    if (!this.ownedTurns.has(turnId)) return
    this.currentTurn = turnId
    if (this.suppressed.has(turnId)) {
      if (ended) {
        this.ownedTurns.delete(turnId)
        this.suppressed.delete(turnId)
        if (this.currentTurn === turnId) this.currentTurn = undefined
      }
      return
    }
    this.enqueueReply(turn, turnId, ended)
    this.pump()
    if (ended) {
      this.ownedTurns.delete(turnId)
      this.suppressed.delete(turnId)
      if (this.currentTurn === turnId) this.currentTurn = undefined
    }
  }

  private enqueueReply(turn: TranscriptTurn, turnId: string, ended: boolean): void {
    for (const item of turn.items) {
      if (item.kind !== 'message' || item.role !== 'assistant' || item.ownerNotification) continue
      const key = `${turnId}:${item.id}`
      let cursor = this.heard.get(key)
      if (!cursor) {
        cursor = { offset: 0, inCode: false }
        this.heard.set(key, cursor)
      }
      for (const sentence of readableSentences(item.text, cursor, ended)) {
        if (this.queue.length < 24) this.queue.push(sentence)
      }
    }
  }

  private claimVoiceTurn(turn: TranscriptTurn, turnId: string): void {
    for (const item of turn.items) {
      if (item.kind !== 'message' || item.role !== 'user') continue
      const clientId = item._meta?.guguClientMessageId
      const matchesClientId = typeof clientId === 'string' && this.inputs.delete(clientId)
      const matchesItemId = this.inputs.delete(item.id)
      if (matchesClientId || matchesItemId) this.ownedTurns.add(turnId)
    }
  }

  preview(text: string, preferences: VoiceCallPreferences): boolean {
    if (this.closed || this.pausedAudio || this.synthesis || this.playing.size || this.recording || this.queuedUtterances > 0) return false
    this.detector.reset()
    this.previewing = true
    this.synthesize(text, preferences)
    return true
  }

  private pump(): void {
    if (this.closed || this.pausedAudio || this.previewing || this.synthesis || !this.queue.length) return
    // Fetch the next batch while audio plays, with only one synthesis request in flight.
    if (this.nextAudio - this.context.currentTime > replyAudioAheadSeconds) return
    let text = this.queue.shift()!
    while (this.queue.length && text.length + 1 + this.queue[0]!.length <= replyBatchLimit) {
      text += ` ${this.queue.shift()!}`
    }
    this.synthesize(text, this.preferences)
  }

  private synthesize(text: string, preferences: VoiceCallPreferences, prompt = false, report = false): void {
    const id = crypto.randomUUID()
    if (report) this.reportSynthesis = id
    this.synthesis = id
    this.synthesizingPrompt = prompt
    const lifetime = new AbortController()
    this.synthesisLifetime = lifetime
    void this.options.transport.request({ type: 'synthesize', id, text, preferences }, lifetime.signal).catch(() => {
      if (this.synthesis === id && !prompt) {
        if (this.reportSynthesis === id) this.resetReportAttempt()
        if (!this.pausedAudio) this.stopAudio()
        this.options.error('playback')
      }
    }).finally(() => {
      if (this.synthesis !== id) return
      if (this.reportSynthesis === id) {
        clearTimeout(this.reportDeadline)
        this.reportSynthesis = undefined
        if (!this.reports.end()) {
          this.resetReportAttempt()
          this.options.error('playback')
        }
      }
      this.synthesis = undefined
      this.synthesisLifetime = undefined
      this.synthesizingPrompt = false
      if (!this.playing.size) this.previewing = false
      this.pump()
      this.reportPlaybackDrained()
    })
  }

  private play({ id, pcm, sampleRate }: VoiceCallAudio): void {
    if (this.closed || !pcm.byteLength || (id !== this.synthesis && !(this.realtimeStarted && id === this.id))) return
    // The provider can deliver a complete spoken answer much faster than playback.
    // Bound queued audio without closing the call or discarding the part already scheduled.
    if (this.realtimeStarted && id === this.id && this.nextAudio - this.context.currentTime > 45) return
    if (id === this.reportSynthesis) this.reports.audio()
    const data = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength)
    const buffer = this.context.createBuffer(1, pcm.byteLength / 2, sampleRate)
    const samples = buffer.getChannelData(0)
    for (let i = 0; i < samples.length; i++) samples[i] = data.getInt16(i * 2, true) / 32768
    const chunk = { buffer, offset: 0 }
    if (this.pausedAudio) this.pausedAudio.push(chunk)
    else this.scheduleAudio(chunk)
  }

  private scheduleAudio({ buffer, offset }: PlaybackChunk): void {
    const source = this.context.createBufferSource()
    const now = this.context.currentTime
    const start = this.nextAudio > now ? this.nextAudio : now + 0.015
    source.buffer = buffer
    source.connect(this.context.destination)
    this.playing.set(source, { buffer, offset, start })
    this.options.activity(0.7)
    source.onended = () => {
      this.playing.delete(source)
      source.disconnect()
      if (!this.playing.size) {
        if (!this.synthesis) this.previewing = false
        this.options.activity(0)
      }
      this.pump()
      this.reportPlaybackDrained()
    }
    source.start(start, offset)
    this.nextAudio = start + buffer.duration - offset
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.task?.close()
    this.lifetime.abort()
    this.recognition?.abort()
    this.cancelStreamingInputs()
    this.ownedTurns.clear()
    this.inputs.clear()
    if (AgentVoiceCall.activeCall === this) AgentVoiceCall.activeCall = undefined
    clearTimeout(this.timer)
    clearTimeout(this.reportTimer)
    clearTimeout(this.reconnectTimer)
    this.resetReportAttempt()
    this.onAudio()
    this.onRealtime?.()
    if (this.onRealtime) this.command({ type: 'close', id: this.id })
    this.stopAudio()
    if (this.registered) void this.setActive(false).catch(() => {})
    this.worklet?.disconnect()
    this.worklet?.port.close()
    this.mic?.getTracks().forEach(track => track.stop())
    void this.context.close().catch(() => {})
    this.options.closed()
  }
}
