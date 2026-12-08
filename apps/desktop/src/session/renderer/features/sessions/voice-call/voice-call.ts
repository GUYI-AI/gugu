import type { CallSessionFailure } from './prepare-call-session'
import type { TranscriptTurn } from '@gugu/session-core/acp/client'
import { type VoiceCallPreferences, type VoiceCallAudio } from '../../../../../../shared/agent-voice-call'
import { UtteranceDetector, wavBase64 } from './audio'
import { readableSentences, type SpokenText } from './readable-sentences'
import type { VoiceCallTransport } from './voice-call-transport'
import workletUrl from './capture-worklet.mjs?url'

interface CallOptions {
  sessionId: string
  prepare: (signal: AbortSignal) => Promise<{ kind: CallSessionFailure; detail?: string } | null>
  transport: VoiceCallTransport
  send: (text: string, id: string) => Promise<unknown>
  error: (message: 'mic' | 'connect' | 'transcribe' | 'playback' | 'send' | CallSessionFailure, detail?: string) => void
  closed: () => void
  activity: (level: number) => void
}

export class AgentVoiceCall {
  private static activeCall: AgentVoiceCall | undefined
  private readonly id = crypto.randomUUID()
  private readonly context = new AudioContext()
  private readonly inputs = new Set<string>()
  private readonly heard = new Map<string, SpokenText>()
  private readonly suppressed = new Set<string>()
  private readonly playing = new Set<AudioBufferSourceNode>()
  private readonly queue: string[] = []
  private readonly detector = new UtteranceDetector(this.context.sampleRate, () => this.interrupt(), frames => this.capture(frames))
  private readonly lifetime = new AbortController()
  private readonly onAudio: () => void
  private synthesisLifetime?: AbortController
  private mic?: MediaStream
  private worklet?: AudioWorkletNode
  private timer?: ReturnType<typeof setTimeout>
  private recording?: string
  private synthesis?: string
  private currentTurn?: string
  private nextAudio = 0
  private closed = false
  private muted = false
  private speaking = false
  private registered = false
  private preferences: VoiceCallPreferences = { speaker: 'default', rate: 0 }
  private lastMeterAt = 0
  private previewing = false

  constructor(private readonly options: CallOptions) {
    this.onAudio = options.transport.subscribeAudio(data => this.play(data))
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
    try {
      const failure = await this.options.prepare(this.lifetime.signal)
      if (this.closed) return
      if (failure) {
        this.options.error(failure.kind, failure.detail)
        this.close()
        return
      }
      this.registered = true
      if (!await this.setActive(true)) throw new Error('Session unavailable')
      if (this.closed) return
      this.renewLease()
      this.worklet = new AudioWorkletNode(this.context, 'gugu-voice-call-capture')
      this.worklet.onprocessorerror = () => this.connectionLost()
      this.worklet.port.onmessage = ({ data }: MessageEvent<Float32Array>) => {
        if (this.closed || this.muted || this.previewing) return
        this.detector.push(data)
        if (performance.now() - this.lastMeterAt >= 80 && !this.playing.size) {
          this.lastMeterAt = performance.now()
          this.options.activity(Math.min(1, Math.sqrt(data.reduce((sum, sample) => sum + sample * sample, 0) / data.length) * 10))
        }
      }
      this.context.createMediaStreamSource(this.mic).connect(this.worklet)
      // The capture processor leaves its output silent. Connecting it keeps mobile WebViews scheduling it.
      this.worklet.connect(this.context.destination)
      for (const track of this.mic.getTracks()) track.onended = () => this.connectionLost()
    } catch { this.connectionLost() }
  }

  private renewLease(): void {
    this.timer = setTimeout(() => {
      if (this.closed) return
      void this.setActive(true).then(ok => {
        if (this.closed) return
        if (ok) this.renewLease()
        else this.connectionLost()
      }, () => this.connectionLost())
    }, 4_000)
  }

  private setActive(active: boolean): Promise<boolean> {
    return this.options.transport.request({ type: 'state', id: this.id, sessionId: this.options.sessionId, active })
  }

  private connectionLost(): void {
    if (this.closed) return
    this.options.error('connect')
    this.close()
  }

  setPreferences(preferences: VoiceCallPreferences): void { this.preferences = preferences }

  mute(muted: boolean): void {
    this.muted = muted
    for (const track of this.mic?.getTracks() ?? []) track.enabled = !muted
    this.detector.reset()
    this.speaking = false
  }

  private interrupt(): void {
    this.speaking = true
    if (this.currentTurn) this.suppressed.add(this.currentTurn)
    this.stopAudio()
  }

  private stopAudio(): void {
    this.queue.length = 0
    if (this.synthesis) this.cancel(this.synthesis)
    this.synthesisLifetime?.abort()
    this.synthesisLifetime = undefined
    this.synthesis = undefined
    this.previewing = false
    for (const entry of this.playing) entry.stop()
    this.playing.clear()
    this.nextAudio = 0
  }

  private cancel(id: string): void {
    void this.options.transport.request({ type: 'cancel', id }).catch(() => {})
  }

  private capture(frames: Float32Array[]): void {
    this.speaking = false
    if (this.recording) {
      this.options.error('transcribe')
      return
    }
    const id = crypto.randomUUID()
    this.recording = id
    void this.submit(frames, id).finally(() => { if (this.recording === id) this.recording = undefined })
  }

  private async submit(frames: Float32Array[], id: string): Promise<void> {
    let text: string
    try {
      const reply = await this.options.transport.request<{ text: string }>({ type: 'transcribe', id, wavBase64: wavBase64(frames, this.context.sampleRate) }, this.lifetime.signal)
      text = reply.text.trim()
    } catch {
      if (!this.closed) this.options.error('transcribe')
      return
    }
    if (this.closed || !text) return
    this.inputs.add(id)
    try { await this.options.send(text, id) }
    catch { if (!this.closed) this.options.error('send') }
  }

  observe(turn: TranscriptTurn | undefined, ended: boolean): void {
    if (!turn || !turn.startedAt || !this.inputs.size || this.closed) return
    const firstUser = turn.items.find(item => item.kind === 'message' && item.role === 'user')
    if (firstUser?.kind !== 'message' || !this.inputs.has(String(firstUser._meta?.guguClientMessageId ?? firstUser.id))) return
    const turnId = turn.referenceId ?? turn.id
    this.currentTurn = turnId
    if (this.speaking) this.suppressed.add(turnId)
    if (this.suppressed.has(turnId)) return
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
    this.pump()
  }

  preview(text: string, preferences: VoiceCallPreferences): boolean {
    if (this.closed || this.synthesis || this.playing.size || this.speaking || this.recording) return false
    this.detector.reset()
    this.previewing = true
    this.synthesize(text, preferences)
    return true
  }

  private pump(): void {
    if (this.closed || this.synthesis || this.playing.size || !this.queue.length) return
    this.synthesize(this.queue.shift()!, this.preferences)
  }

  private synthesize(text: string, preferences: VoiceCallPreferences): void {
    const id = crypto.randomUUID()
    this.synthesis = id
    const lifetime = new AbortController()
    this.synthesisLifetime = lifetime
    void this.options.transport.request({ type: 'synthesize', id, text, preferences }, lifetime.signal).catch(() => {
      if (this.synthesis === id) {
        this.stopAudio()
        this.options.error('playback')
      }
    }).finally(() => {
      if (this.synthesis !== id) return
      this.synthesis = undefined
      this.synthesisLifetime = undefined
      if (!this.playing.size) this.previewing = false
      this.pump()
    })
  }

  private play({ id, pcm, sampleRate }: VoiceCallAudio): void {
    if (id !== this.synthesis || this.closed || !pcm.byteLength) return
    const data = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength)
    const buffer = this.context.createBuffer(1, pcm.byteLength / 2, sampleRate)
    const samples = buffer.getChannelData(0)
    for (let i = 0; i < samples.length; i++) samples[i] = data.getInt16(i * 2, true) / 32768
    const source = this.context.createBufferSource()
    source.buffer = buffer
    source.connect(this.context.destination)
    this.playing.add(source)
    this.options.activity(0.7)
    source.onended = () => {
      this.playing.delete(source)
      source.disconnect()
      if (!this.playing.size) {
        if (!this.synthesis) this.previewing = false
        this.options.activity(0)
      }
      this.pump()
    }
    const start = Math.max(this.nextAudio, this.context.currentTime + 0.015)
    source.start(start)
    this.nextAudio = start + buffer.duration
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.lifetime.abort()
    if (AgentVoiceCall.activeCall === this) AgentVoiceCall.activeCall = undefined
    clearTimeout(this.timer)
    this.onAudio()
    this.stopAudio()
    if (this.recording) this.cancel(this.recording)
    if (this.registered) void this.setActive(false).catch(() => {})
    this.worklet?.disconnect()
    this.worklet?.port.close()
    this.mic?.getTracks().forEach(track => track.stop())
    void this.context.close().catch(() => {})
    this.options.closed()
  }
}
