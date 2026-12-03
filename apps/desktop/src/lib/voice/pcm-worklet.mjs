/* global AudioWorkletProcessor, sampleRate, registerProcessor */
/* Loaded by AudioWorklet, never on the UI thread. Fractional sample phase survives render quanta. */
class DictationPcm extends AudioWorkletProcessor {
  constructor() {
    super()
    this.phase = 0
    this.samples = []
    this.sum = 0
    this.count = 0
    this.port.onmessage = event => {
      if (event.data === 'stop') { this.flush(); this.port.postMessage({ stopped: true }) }
    }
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
    const input = inputs[0]
    if (!input?.length) return true
    for (let i = 0; i < input[0].length; i++) {
      let value = 0
      for (const channel of input) value += channel[i] / input.length
      this.sum += value; this.count++
      this.phase += 24000
      if (this.phase >= sampleRate) {
        this.samples.push(this.sum / this.count)
        this.phase -= sampleRate; this.sum = 0; this.count = 0
      }
      if (this.samples.length === 2400) this.flush()
    }
    return true
  }
}
registerProcessor('gugu-dictation-pcm', DictationPcm)
