/* global AudioWorkletProcessor, registerProcessor */
class VoiceCallCapture extends AudioWorkletProcessor {
  frame = new Float32Array(1024)
  offset = 0

  process(inputs) {
    const samples = inputs[0]?.[0]
    if (!samples) return true
    for (const sample of samples) {
      this.frame[this.offset++] = sample
      if (this.offset === this.frame.length) {
        this.port.postMessage(this.frame, [this.frame.buffer])
        this.frame = new Float32Array(1024)
        this.offset = 0
      }
    }
    return true
  }
}

registerProcessor('gugu-voice-call-capture', VoiceCallCapture)
