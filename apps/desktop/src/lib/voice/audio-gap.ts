import { BYTES_PER_SECOND } from './whole-transcription'

// Compare 80 ms of adjacent 100 ms worklet frames at 6 kHz. Allow a small
// shift in phase. Repeated notes stay correlated longer than spoken syllables.
const SAMPLES = 600
const WINDOW = 480

function similarity(previous: Float32Array, current: Float32Array) {
  let power = 0
  for (let i = 0; i < WINDOW; i++) power += current[i] ** 2
  if (!power) return 0
  let best = 0
  for (let shift = 0; shift <= 64; shift += 2) {
    let dot = 0, other = 0
    for (let i = 0; i < WINDOW; i++) {
      const sample = previous[i + shift]
      dot += current[i] * sample
      other += sample * sample
    }
    if (other) best = Math.max(best, Math.abs(dot) / Math.sqrt(power * other))
  }
  return best
}

/** Evidence since the last word. Only affects the no-text check, never a
 * disconnect, short service receipt or a language mismatch. */
export class AudioGap {
  voicedBytes = 0
  private previous?: Float32Array
  private total = 0
  private pairs = 0

  add(frame: Uint8Array, voiced: number) {
    this.voicedBytes += voiced
    if (!voiced || frame.length !== BYTES_PER_SECOND / 10) {
      this.previous = undefined
      return
    }
    const data = new DataView(frame.buffer, frame.byteOffset, frame.byteLength)
    const current = new Float32Array(SAMPLES)
    let sum = 0
    for (let i = 0; i < SAMPLES; i++) {
      current[i] = data.getInt16(i * 8, true)
      sum += current[i]
    }
    for (let i = 0; i < SAMPLES; i++) current[i] -= sum / SAMPLES
    if (this.previous) {
      this.total += similarity(this.previous, current)
      this.pairs++
    }
    this.previous = current
  }
  get stalled() {
    // Require sustained evidence of a tonal tail before discounting a gap.
    return this.voicedBytes >= 6 * BYTES_PER_SECOND && (this.pairs < 30 || this.total / this.pairs < 0.30)
  }
  reset() {
    this.previous = undefined
    this.total = this.pairs = this.voicedBytes = 0
  }
}
