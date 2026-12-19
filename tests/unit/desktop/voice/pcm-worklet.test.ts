import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { describe, expect, it } from 'vitest'

function worklet(rate: number) {
  let Processor: new () => { port: { onmessage(event: { data: string }): void }; process(input: Float32Array[][], output: Float32Array[][]): boolean }
  const messages: { pcm?: ArrayBuffer; level?: number; stopped?: boolean }[] = []
  vm.runInNewContext(readFileSync(new URL('../../../../apps/desktop/src/lib/voice/pcm-worklet.mjs', import.meta.url), 'utf8'), {
    sampleRate: rate,
    AudioWorkletProcessor: class { port = { onmessage: null, postMessage: (data: typeof messages[number]) => messages.push(data) } },
    registerProcessor: (_name: string, implementation: typeof Processor) => { Processor = implementation },
  })
  return { processor: new Processor!(), messages }
}
describe('microphone PCM worklet', () => {
  it.each([8000, 16000, 24000, 44100, 48000])('resamples %i Hz stereo across render quanta to 24 kHz mono little-endian PCM', rate => {
    const { processor, messages } = worklet(rate)
    for (let frame = 0; frame < rate; frame += 128) {
      const count = Math.min(128, rate - frame)
      const output = new Float32Array(count)
      processor.process([[new Float32Array(count).fill(.75), new Float32Array(count).fill(.25)]], [[output]])
      expect(output.every(sample => sample === 0)).toBe(true)
    }
    processor.port.onmessage({ data: 'stop' })
    const pcm = messages.flatMap(message => message.pcm ? [new DataView(message.pcm)] : [])
    expect(pcm.reduce((count, view) => count + view.byteLength, 0)).toBe(48000)
    expect(pcm.map(view => view.byteLength / 2)).toEqual(Array(10).fill(2400))
    expect(pcm[0].getInt16(0, true)).toBe(16384)
    expect(messages.at(-1)).toEqual({ stopped: true })
  })
  it.each([8000, 16000])('preserves pitch and the partial last block at %i Hz', rate => {
    const signal = tone(rate, 1000)
    const expected = (rate + 71) * 24000 / rate
    expect(Math.abs(signal.length - expected)).toBeLessThan(1)
    let error = 0
    for (let i = 128; i < signal.length - 128; i++) {
      error = Math.max(error, Math.abs(signal[i] - Math.sin(2 * Math.PI * i / 24)))
    }
    expect(error).toBeLessThan(.005)
  })
})

function tone(rate: number, frequency: number) {
  const { processor, messages } = worklet(rate)
  const data = Float32Array.from({ length: rate + 71 }, (_, i) => Math.sin(2 * Math.PI * frequency * i / rate))
  for (let i = 0; i < data.length; i += 128) processor.process([[data.subarray(i, i + 128)]], [])
  processor.port.onmessage({ data: 'stop' })
  return messages.flatMap(({ pcm }) => pcm ? Array.from(new Int16Array(pcm), sample => sample / 32768) : [])
}
