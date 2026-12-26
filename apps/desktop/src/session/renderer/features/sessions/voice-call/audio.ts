export function wavBase64(frames: Uint8Array[]): string {
  const pcm = joinPcm(frames)
  const bytes = new Uint8Array(44 + pcm.length)
  bytes.set(pcm, 44)
  const length = pcm.length / 2
  const view = new DataView(bytes.buffer)
  for (const [at, text] of [[0, 'RIFF'], [8, 'WAVE'], [12, 'fmt '], [36, 'data']] as const) {
    bytes.set(new TextEncoder().encode(text), at)
  }
  for (const [at, value] of [[4, bytes.length - 8], [16, 16], [24, 16_000], [28, 32_000], [40, length * 2]]) view.setUint32(at!, value!, true)
  for (const [at, value] of [[20, 1], [22, 1], [32, 2], [34, 16]]) view.setUint16(at!, value!, true)
  let binary = ''
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return btoa(binary)
}

export function joinPcm(frames: Uint8Array[]): Uint8Array {
  const bytes = new Uint8Array(frames.reduce((sum, frame) => sum + frame.length, 0))
  let offset = 0
  for (const frame of frames) {
    bytes.set(frame, offset)
    offset += frame.length
  }
  return bytes
}

// A lightweight voiced-speech gate: look for pitch-range periodicity in the
// waveform after removing DC. Short impulses and broadband noise rarely match.
function hasVoicePeriod(frame: Float32Array, sampleRate: number): boolean {
  const step = Math.max(1, Math.round(sampleRate / 8_000))
  const minLag = Math.ceil(sampleRate / (400 * step)) * step
  const maxLag = Math.min(frame.length / 2, sampleRate / 75)
  for (let lag = minLag; lag <= maxLag; lag += step) {
    let cross = 0
    let leftEnergy = 0
    let rightEnergy = 0
    for (let i = step; i + lag < frame.length; i += step) {
      const left = frame[i]! - frame[i - step]!
      const right = frame[i + lag]! - frame[i + lag - step]!
      cross += left * right
      leftEnergy += left * left
      rightEnergy += right * right
    }
    if (cross > 0 && cross >= 0.65 * Math.sqrt(leftEnergy * rightEnergy)) return true
  }
  return false
}

/** One 20 ms packet holds two periods only above 100 Hz, so a low voice needs the packet before it as well. */
class VoicePitch {
  private previous = new Float32Array(0)

  reset(): void { this.previous = new Float32Array(0) }

  push(frame: Float32Array, sampleRate: number, loud: boolean): boolean {
    const both = new Float32Array(this.previous.length + frame.length)
    both.set(this.previous)
    both.set(frame, this.previous.length)
    this.previous = frame.slice()
    return loud && (hasVoicePeriod(frame, sampleRate) || hasVoicePeriod(both, sampleRate))
  }
}

const interruptionThreshold = 0.016
const preRollMs = 700
const longestPreRollMs = 1_500
// The speakers may still be sounding this long after the last block is counted as played.
const replyTailMs = 300
const endOfSpeechPauseMs = 1_200

function frameRms(frame: Float32Array): number {
  return Math.sqrt(frame.reduce((sum, value) => sum + value * value, 0) / frame.length)
}

class SpeechOnset {
  private loudMs = 0
  private voicedMs = 0
  private readonly pitch = new VoicePitch()

  reset(): void {
    this.loudMs = this.voicedMs = 0
    this.pitch.reset()
  }

  push(frame: Float32Array, sampleRate: number, loud: boolean): boolean {
    const ms = frame.length / sampleRate * 1000
    this.loudMs = loud ? this.loudMs + ms : 0
    this.voicedMs = this.pitch.push(frame, sampleRate, loud)
      ? this.voicedMs + ms : Math.max(0, this.voicedMs - ms)
    return this.loudMs >= 100 && this.voicedMs >= 55
  }
}

const realtimePacketMs = 20
const realtimePreRollPackets = preRollMs / realtimePacketMs
const realtimeHangoverPackets = 500 / realtimePacketMs

/** Keep the provider's stream alive without exposing unconfirmed microphone audio. */
export class RealtimeMicrophoneGate {
  private noiseFloor = 0.0024
  private readonly interruption = new SpeechOnset()
  private readonly pitch = new VoicePitch()
  private playing = false
  private readonly recent: ('quiet' | 'loud' | 'voice')[] = []
  private readonly lead: Uint8Array[] = []
  private readonly samples = new Float32Array(320)
  private readonly silence = new Uint8Array(640)
  private remaining = 0

  reset(): void {
    this.interruption.reset()
    this.pitch.reset()
    this.noiseFloor = 0.0024
    this.recent.length = 0
    this.lead.length = 0
    this.remaining = 0
  }

  push(packet: Uint8Array, playing = false): { packets: Uint8Array[]; started: boolean; speaking: boolean } {
    // Never carry an open microphone or its hangover into a new playback.
    if (playing && !this.playing) this.reset()
    this.playing = playing
    const view = new DataView(packet.buffer, packet.byteOffset, packet.byteLength)
    for (let i = 0; i < this.samples.length; i++) this.samples[i] = view.getInt16(i * 2, true) / 32768
    const rms = frameRms(this.samples)
    if (playing) {
      this.lead.push(packet)
      if (this.lead.length > realtimePreRollPackets) this.lead.shift()
      if (!this.interruption.push(this.samples, 16_000, rms >= interruptionThreshold)) {
        return { packets: [this.silence], started: false, speaking: false }
      }
      this.interruption.reset()
      this.remaining = realtimeHangoverPackets
      return { packets: this.lead.splice(0), started: true, speaking: true }
    }
    const loud = rms >= Math.min(0.016, Math.max(0.006, this.noiseFloor * 2.5))
    const voiced = this.pitch.push(this.samples, 16_000, loud)
    // Follow background energy slowly, limiting the influence of isolated clicks.
    if (!voiced) this.noiseFloor += (Math.min(rms, this.noiseFloor + 0.004, 0.016) - this.noiseFloor) * 0.05
    if (this.remaining) {
      this.remaining = voiced ? realtimeHangoverPackets : this.remaining - 1
      return { packets: [packet], started: false, speaking: loud }
    }
    this.lead.push(packet)
    if (this.lead.length > realtimePreRollPackets) this.lead.shift()
    // Three audible 20 ms packets in the last four, including two pitched ones.
    // A single dip between syllables no longer erases the start of a short word.
    this.recent.push(voiced ? 'voice' : loud ? 'loud' : 'quiet')
    if (this.recent.length > 4) this.recent.shift()
    if (this.recent.filter(frame => frame !== 'quiet').length < 3 ||
        this.recent.filter(frame => frame === 'voice').length < 2) {
      return { packets: [this.silence], started: false, speaking: false }
    }
    this.recent.length = 0
    this.remaining = realtimeHangoverPackets
    return { packets: this.lead.splice(0), started: true, speaking: true }
  }
}

export class UtteranceDetector {
  private frames: Uint8Array[] | null = null
  private lead: Uint8Array[] = []
  private readonly onset = new SpeechOnset()
  private silent = 0
  private duration = 0
  private sinceReplyMs = Infinity

  constructor(private readonly sampleRate: number, private readonly onSpeech: () => void,
    private readonly onSegment: (frames: Uint8Array[], final: boolean) => void, private readonly segmentMs = 14_950) {}

  reset(): void {
    this.frames = null
    this.lead = []
    this.onset.reset()
    this.silent = this.duration = 0
  }

  /** `playing`: a reply is being heard, so the microphone may carry it. */
  push(packet: Uint8Array, playing = false): void {
    const view = new DataView(packet.buffer, packet.byteOffset, packet.byteLength)
    const frame = Float32Array.from({ length: packet.length / 2 }, (_, i) => view.getInt16(i * 2, true) / 32768)
    const ms = frame.length / this.sampleRate * 1000
    const loud = frameRms(frame) >= interruptionThreshold
    this.sinceReplyMs = playing ? 0 : this.sinceReplyMs + ms
    if (!this.frames) {
      this.lead.push(packet)
      // Past 700 ms the lead only reaches back to where the reply had died away.
      const leadMs = Math.min(longestPreRollMs, Math.max(preRollMs, this.sinceReplyMs - replyTailMs))
      while (this.lead.length > Math.ceil(leadMs / ms)) this.lead.shift()
      if (!this.onset.push(frame, this.sampleRate, loud)) return
      this.frames = this.lead
      this.lead = []
      this.duration = this.frames.length * ms
      this.onSpeech()
      return
    }
    this.frames.push(packet)
    this.duration += ms
    this.silent = loud ? 0 : this.silent + ms
    const final = this.silent >= endOfSpeechPauseMs
    if (!final && this.duration < this.segmentMs) return
    const frames = this.frames
    if (final) this.reset()
    else {
      // A provider-size boundary keeps the same speech active.
      this.frames = []
      this.duration = 0
    }
    this.onSegment(frames, final)
  }
}
