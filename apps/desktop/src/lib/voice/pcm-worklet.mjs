/* global sampleRate */
/* Loaded by AudioWorklet, never on the UI thread. */
const RATE = 24000
const RADIUS = 32
const WIDTH = RADIUS * 2
const PHASES = 160

// Interpolate between input samples with a windowed sinc. Precompute the
// fractional phases only for contexts that need upsampling.
function kernel(fraction) {
  const cutoff = 0.88
  const weights = new Float64Array(WIDTH)
  let sum = 0
  for (let i = 0; i < WIDTH; i++) {
    const x = i - RADIUS + 1 - fraction
    const sinc = x === 0 ? cutoff : Math.sin(Math.PI * cutoff * x) / (Math.PI * x)
    const window = (1 + Math.cos(Math.PI * x / RADIUS)) / 2
    weights[i] = sinc * window
    sum += weights[i]
  }
  let normalized = 0
  for (let i = 0; i < WIDTH - 1; i++) {
    weights[i] /= sum
    normalized += weights[i]
  }
  weights[WIDTH - 1] = 1 - normalized
  return weights
}
const filters = sampleRate >= RATE ? [] : Array.from({ length: PHASES + 1 }, (_, i) => kernel(i / PHASES))

class DictationPcm extends AudioWorkletProcessor {
  constructor() {
    super()
    this.phase = 0
    this.samples = []
    this.sum = 0
    this.count = 0
    this.ring = sampleRate < RATE ? new Float32Array(WIDTH * 2) : null
    this.frames = 0
    this.next = 0
    this.stopped = false
    this.port.onmessage = event => {
      if (event.data !== 'stop' || this.stopped) return
      this.stopped = true
      // Pad the lookahead with the last sample, without extending the recording.
      if (this.ring && this.frames) {
        const end = this.frames * RATE
        const last = this.ring[(this.frames - 1) % WIDTH]
        while (this.next < end) this.upsample(last, end)
      }
      this.flush()
      this.port.postMessage({ stopped: true })
    }
  }
  // A mirrored ring keeps the interpolation window contiguous across render quanta.
  upsample(value, end = Infinity) {
    if (!this.frames) this.ring.fill(value)
    const index = this.frames % WIDTH
    this.ring[index] = this.ring[index + WIDTH] = value
    this.frames++
    // Integer sample clocks avoid drift. One low-rate sample can yield several outputs.
    const limit = Math.min(end, (this.frames - RADIUS) * RATE)
    while (this.next < limit) {
      const weights = filters[Math.round(this.next % RATE * PHASES / RATE)]
      let sample = 0
      for (let j = 0; j < WIDTH; j++) sample += this.ring[index + 1 + j] * weights[j]
      this.emit(sample)
      this.next += sampleRate
    }
  }
  emit(sample) {
    this.samples.push(sample)
    if (this.samples.length === 2400) this.flush()
  }
  flush() {
    if (!this.samples.length) return
    const pcm = new ArrayBuffer(this.samples.length * 2)
    const view = new DataView(pcm)
    let power = 0
    this.samples.forEach((sample, i) => {
      const value = Math.max(-1, Math.min(1, sample))
      view.setInt16(i * 2, Math.round(value * (value < 0 ? 32768 : 32767)), true)
      power += sample * sample
    })
    this.port.postMessage({ pcm, level: Math.min(1, Math.sqrt(power / this.samples.length) * 5) }, [pcm])
    this.samples = []
  }
  process(inputs) {
    if (this.stopped) return false
    const input = inputs[0]
    if (!input?.length) return true
    for (let i = 0; i < input[0].length; i++) {
      let value = 0
      for (const channel of input) value += channel[i] / input.length
      if (this.ring) {
        this.upsample(value)
        continue
      }
      this.sum += value; this.count++
      this.phase += RATE
      if (this.phase >= sampleRate) {
        this.emit(this.sum / this.count)
        this.phase -= sampleRate; this.sum = 0; this.count = 0
      }
    }
    return true
  }
}
registerProcessor('gugu-dictation-pcm', DictationPcm)
