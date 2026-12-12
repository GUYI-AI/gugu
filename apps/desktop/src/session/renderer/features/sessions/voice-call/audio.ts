export function wavBase64(frames: Float32Array[], sampleRate: number): string {
  const pcm = pcm16(frames, sampleRate)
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

export function pcm16(frames: Float32Array[], sampleRate: number): Uint8Array {
  const source = new Float32Array(frames.reduce((n, frame) => n + frame.length, 0))
  let offset = 0
  for (const frame of frames) {
    source.set(frame, offset)
    offset += frame.length
  }
  const ratio = sampleRate / 16_000
  const length = Math.min(240_000, Math.floor(source.length / ratio))
  const bytes = new Uint8Array(length * 2)
  const view = new DataView(bytes.buffer)
  for (let i = 0; i < length; i++) {
    const start = Math.floor(i * ratio)
    const end = Math.min(source.length, Math.max(start + 1, Math.floor((i + 1) * ratio)))
    let sum = 0
    for (let j = start; j < end; j++) sum += source[j]!
    view.setInt16(2 * i, Math.max(-32768, Math.min(32767, sum / (end - start) * 32768)), true)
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

const preRollMs = 700
const endOfSpeechPauseMs = 1_200

export class UtteranceDetector {
  private frames: Float32Array[] | null = null
  private lead: Float32Array[] = []
  private loud = 0
  private voiced = 0
  private silent = 0
  private duration = 0

  constructor(private readonly sampleRate: number, private readonly onSpeech: () => void,
    private readonly onSegment: (frames: Float32Array[], final: boolean) => void, private readonly segmentMs = 14_950) {}

  reset(): void {
    this.frames = null
    this.lead = []
    this.loud = this.voiced = this.silent = this.duration = 0
  }

  push(frame: Float32Array): void {
    const ms = frame.length / this.sampleRate * 1000
    const loud = Math.sqrt(frame.reduce((sum, value) => sum + value * value, 0) / frame.length) >= 0.016
    if (!this.frames) {
      this.lead.push(frame)
      while (this.lead.length > Math.ceil(preRollMs / ms)) this.lead.shift()
      this.loud = loud ? this.loud + ms : 0
      this.voiced = loud && hasVoicePeriod(frame, this.sampleRate)
        ? this.voiced + ms : Math.max(0, this.voiced - ms)
      if (this.loud < 100 || this.voiced < 55) return
      this.frames = this.lead
      this.lead = []
      this.duration = this.frames.length * ms
      this.onSpeech()
      return
    }
    this.frames.push(frame)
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
