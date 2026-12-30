import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { describe, expect, it } from 'vitest'

function worklet(rate: number, call = false) {
  let Processor: new (options: { processorOptions: { call: boolean } }) => { port: { onmessage(event: { data: string }): void }; process(input: Float32Array[][], output: Float32Array[][]): boolean }
  const messages: { pcm?: ArrayBuffer; level?: number; stopped?: boolean }[] = []
  vm.runInNewContext(readFileSync(new URL('../../../../apps/desktop/src/lib/voice/pcm-worklet.mjs', import.meta.url), 'utf8'), {
    sampleRate: rate,
    AudioWorkletProcessor: class { port = { onmessage: null, postMessage: (data: typeof messages[number]) => messages.push(data) } },
    registerProcessor: (_name: string, implementation: typeof Processor) => { Processor = implementation },
  })
  return { processor: new Processor!({ processorOptions: { call } }), messages }
}
describe('microphone PCM worklet', () => {
  it.each([44100, 48000])('provides fifty 20 ms call packets per second at %i Hz', rate => {
    const { processor, messages } = worklet(rate, true)
    processor.process([[new Float32Array(rate).fill(.5)]], [])
    expect(messages).toHaveLength(50)
    expect(messages.every(message => message.pcm?.byteLength === 640)).toBe(true)
  })
  it.each([44100, 48000])('resamples %i Hz stereo across render quanta to 24 kHz mono little-endian PCM', rate => {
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
    expect(pcm[0].getInt16(0, true)).toBe(16384)
    expect(messages.at(-1)).toEqual({ stopped: true })
  })
})
