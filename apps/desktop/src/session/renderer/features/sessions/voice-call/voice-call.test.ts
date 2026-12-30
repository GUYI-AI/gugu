import type { LifeView } from '@/session/shared/core/sessions/session-life'
import { prepareCallSession } from './prepare-call-session'
import { describe, expect, it, vi } from 'vitest'
import { RealtimeMicrophoneGate, UtteranceDetector, wavBase64 } from './audio'
import { readableSentences } from './readable-sentences'
import { AgentVoiceCall } from './voice-call'
import { desktopVoiceCallTransport } from './voice-call-transport'
import type { VoiceCallRequest } from '../../../../../../shared/agent-voice-call'
import type { TranscriptTurn } from '@gugu/session-core/acp/client'

const captureMicrophone = vi.hoisted(() => vi.fn())
vi.mock('@/lib/voice/microphone', () => ({ captureMicrophone }))
vi.mock('@/lib/deviceRpc', () => ({ callDeviceRpc: vi.fn(), subscribeDeviceRpcEvents: vi.fn() }))

function pcm16([frame]: [Float32Array], _rate: 16000) {
  return new Uint8Array(Int16Array.from(frame, value => value * 32768).buffer)
}

function feed(detector: UtteranceDetector, frame: Float32Array) {
  detector.push(pcm16([frame], 16_000))
}

it.each(['', '第一段和最后一段。'])('streams after the speech gate and only submits a nonempty final transcript %j', async text => {
  vi.stubGlobal('AudioContext', class {
    sampleRate = 16_000
    currentTime = 0
    close = async () => {}
  })
  const startRecognition = vi.fn(async (_id: string) => {})
  const sendRecognition = vi.fn(async (_id: string, _pcm: Uint8Array, final: boolean) => ({ text: final ? text : '临时结果' }))
  const send = vi.fn(async () => {})
  const call = new AgentVoiceCall({
    sessionId: 'session', transport: { startRecognition, sendRecognition,
      async request<T>() { return undefined as T }, subscribeAudio: () => () => {},
    },
    prepare: async () => null, greeting: () => '', send,
    error: vi.fn(), closed: vi.fn(), activity: vi.fn(),
  })
  try {
    const detector = call['detector']
    const quiet = new Float32Array(320)
    const voiced = Float32Array.from({ length: 320 }, (_, i) => 0.05 * Math.sin(i * Math.PI / 40))
    const softStart = new Float32Array(320).fill(0.008)
    for (let i = 0; i < 10; i++) feed(detector, quiet)
    feed(detector, softStart)
    for (let i = 0; i < 25; i++) feed(detector, quiet)
    for (let i = 0; i < 4; i++) feed(detector, voiced)
    expect(startRecognition).not.toHaveBeenCalled()
    for (let i = 0; i < 1_550; i++) {
      feed(detector, voiced)
      if (i % 100 === 0) await call['recognitionTail']
    }
    await call['recognitionTail']
    expect(startRecognition).toHaveBeenCalledOnce()
    expect(sendRecognition.mock.calls.length).toBeGreaterThan(100)
    expect(sendRecognition.mock.calls.every(([, pcm]) => pcm.length <= 6_400)).toBe(true)
    const initialPcm = Buffer.concat(sendRecognition.mock.calls.slice(0, 4).map(([, pcm]) => pcm))
    expect(initialPcm.readInt16LE(10 * 640)).toBe(262)
    expect(send).not.toHaveBeenCalled()
    for (let i = 0; i < 55; i++) feed(detector, quiet)
    await call['recognitionTail']
    expect(sendRecognition.mock.calls.some(([, , final]) => final)).toBe(false)
    expect(send).not.toHaveBeenCalled()
    // Resuming speech restarts the end-of-turn timer.
    feed(detector, voiced)
    for (let i = 0; i < 59; i++) feed(detector, quiet)
    expect(call['recording']).toBe(true)
    feed(detector, quiet)
    await call['recognitionTail']
    expect(new Set(sendRecognition.mock.calls.map(([id]) => id)).size).toBe(1)
    expect(sendRecognition.mock.calls.filter(([, , final]) => final)).toHaveLength(1)
    if (text) expect(send).toHaveBeenCalledExactlyOnceWith(text, expect.any(String))
    else {
      expect(send).not.toHaveBeenCalled()
      expect(call['pausedAudio']).toBeUndefined()
    }
  } finally {
    call.close()
    vi.unstubAllGlobals()
  }
})

it('keeps all ASR segments from a long turn and submits once after the final pause', async () => {
  vi.stubGlobal('AudioContext', class {
    sampleRate = 16_000
    currentTime = 0
    close = async () => {}
  })
  const first = Promise.withResolvers<{ text: string }>()
  const transcribe = vi.fn()
    .mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce({ text: '第二段。' })
    .mockResolvedValueOnce({ text: '最后一句。' })
  const send = vi.fn(async () => {})
  const call = new AgentVoiceCall({
    sessionId: 'session', transport: {
      async request<T>(input: VoiceCallRequest) {
        if (input.type !== 'transcribe') return undefined as T
        const wav = Buffer.from(input.wavBase64, 'base64')
        return await transcribe(wav.readUInt32LE(40) / 2) as T
      },
      subscribeAudio: () => () => {},
    },
    prepare: async () => null, greeting: () => '', send,
    error: vi.fn(), closed: vi.fn(), activity: vi.fn(),
  })
  try {
    const detector = call['detector']
    const voiced = Float32Array.from({ length: 320 }, (_, i) => 0.05 * Math.sin(i * Math.PI / 40))
    for (let i = 0; i < 1_550; i++) feed(detector, voiced)
    await Promise.resolve()
    expect(transcribe).toHaveBeenCalledOnce()
    expect(send).not.toHaveBeenCalled()
    const silence = new Float32Array(320)
    for (let i = 0; i < 60; i++) feed(detector, silence)
    first.resolve({ text: '第一段。' })
    await call['recognitionTail']
    expect(transcribe.mock.calls.map(([length]) => length)).toEqual([239_360, 239_360, 36_480])
    expect(send).toHaveBeenCalledExactlyOnceWith('第一段。 第二段。 最后一句。', expect.any(String))
  } finally {
    call.close()
    vi.unstubAllGlobals()
  }
})

it.each(['  … ', '等一下'])('resolves a tentative interruption after transcribing %j', async text => {
  const start = vi.fn()
  const stop = vi.fn()
  const disconnect = vi.fn()
  const send = vi.fn(async () => {})
  const transcript = Promise.withResolvers<{ text: string }>()
  const source = { start, stop, disconnect, connect() {}, onended: null } as unknown as AudioBufferSourceNode
  vi.stubGlobal('AudioContext', class {
    sampleRate = 16_000
    currentTime = 2
    createBufferSource = () => source
    close = async () => {}
  })
  const call = new AgentVoiceCall({
    sessionId: 'session', transport: {
      async request<T>(input: VoiceCallRequest) {
        if (input.type === 'transcribe') return await transcript.promise as T
        return undefined as T
      },
      subscribeAudio: () => () => {},
    },
    prepare: async () => null, greeting: () => '', send,
    error: vi.fn(), closed: vi.fn(), activity: vi.fn(),
  })
  try {
    call['playing'].set(source, { buffer: { duration: 4 } as AudioBuffer, start: 1, offset: 0 })
    call['currentTurn'] = 'reply-turn'
    call['interrupt']()
    call['capture']([new Uint8Array(640)], true)
    expect(stop).toHaveBeenCalledOnce()
    expect(start).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
    transcript.resolve({ text })
    await call['recognitionTail']
    if (text === '等一下') {
      expect(send).toHaveBeenCalledWith(text, expect.any(String))
      expect(start).not.toHaveBeenCalled()
      expect(call['suppressed'].has('reply-turn')).toBe(true)
    } else {
      expect(start).toHaveBeenCalledWith(2.015, 1)
      expect(send).not.toHaveBeenCalled()
      expect(call['suppressed'].size).toBe(0)
    }
  } finally {
    call.close()
    vi.unstubAllGlobals()
  }
})

it.each(['mobile', 'desktop'])('speaks the settled %s reply once after temporary and live rows', platform => {
  vi.stubGlobal('AudioContext', class {
    sampleRate = 48_000
    close = async () => {}
  })
  const request = vi.fn(async (_request: VoiceCallRequest, _signal?: AbortSignal) => {})
  const call = new AgentVoiceCall({
    sessionId: 'session', transport: {
      async request<T>(input: VoiceCallRequest, signal?: AbortSignal) { return await request(input, signal) as T },
      subscribeAudio: () => () => {},
    },
    prepare: async () => null, greeting: () => '', send: async () => {},
    error: vi.fn(), closed: vi.fn(), activity: vi.fn(),
  })
  const user = { kind: 'message', id: 'input', seq: 0, role: 'user', text: '准备好了吗？' } as const
  const pending: TranscriptTurn = { id: 'pending:input:turn', seq: 1, startedAt: 1, initiator: 'user', items: [user] }
  const reply: TranscriptTurn = { ...pending, id: 'native-turn', endedAt: 2, outcome: { kind: 'done' }, items: [
    { ...user, id: 'preceding-input' }, user,
    { kind: 'message', id: 'reply', seq: 1, role: 'assistant', text: '已经准备好了' },
  ] }
  try {
    call['inputs'].add(user.id)
    const observe = (turn: TranscriptTurn) => platform === 'mobile' ? call.observeMobileTimeline([turn]) : call.observeTranscript([turn], undefined)
    observe(pending)
    observe({ ...pending, id: 'live' })
    expect(request).not.toHaveBeenCalled()
    observe(reply)
    observe(reply)
    expect(request).toHaveBeenCalledTimes(1)
    expect(request).toHaveBeenCalledWith(expect.objectContaining({ type: 'synthesize', text: '已经准备好了' }), expect.any(AbortSignal))
  } finally {
    call.close()
    vi.unstubAllGlobals()
  }
})

it('combines ready sentences and requests the next batch before buffered audio ends', async () => {
  vi.stubGlobal('AudioContext', class {
    sampleRate = 48_000
    currentTime = 1
    close = async () => {}
  })
  const first = Promise.withResolvers<void>()
  const request = vi.fn<(input: VoiceCallRequest) => Promise<void>>()
    .mockReturnValueOnce(first.promise).mockResolvedValue(undefined)
  const call = new AgentVoiceCall({
    sessionId: 'session', transport: {
      async request<T>(input: VoiceCallRequest) { return await request(input) as T },
      subscribeAudio: () => () => {},
    },
    prepare: async () => null, greeting: () => '', send: async () => {},
    error: vi.fn(), closed: vi.fn(), activity: vi.fn(),
  })
  try {
    call['queue'].push('资料已经找到了。', '有两条重点。')
    call['pump']()
    expect(request).toHaveBeenCalledWith(expect.objectContaining({ type: 'synthesize', text: '资料已经找到了。 有两条重点。' }))

    call['playing'].set({ stop() {}, disconnect() {} } as AudioBufferSourceNode, { buffer: { duration: 2 } as AudioBuffer, offset: 0, start: 1 })
    call['nextAudio'] = 3
    call['queue'].push('第一条是更新时间。', '第二条是适用范围。')
    call['pump']()
    expect(request).toHaveBeenCalledTimes(1)
    first.resolve()
    await vi.waitFor(() => expect(request).toHaveBeenNthCalledWith(2,
      expect.objectContaining({ type: 'synthesize', text: '第一条是更新时间。 第二条是适用范围。' })))
    expect(call['playing'].size).toBe(1)
  } finally {
    call.close()
    vi.unstubAllGlobals()
  }
})

it.each(['dialogue', 'report'] as const)('keeps dual-mode %s playing through noise and interrupts on confirmed speech', kind => {
  vi.stubGlobal('AudioContext', class {
    sampleRate = 16_000
    currentTime = 0
    close = async () => {}
  })
  const call = new AgentVoiceCall({
    sessionId: 'session', transport: { async request<T>() { return undefined as T }, subscribeAudio: () => () => {} },
    prepare: async () => null, greeting: () => '', send: vi.fn(), error: vi.fn(), closed: vi.fn(), activity: vi.fn(),
  })
  const stop = vi.fn()
  const source = { stop, disconnect() {}, onended: null } as unknown as AudioBufferSourceNode
  const command = vi.spyOn(call as unknown as { command: (cmd: unknown) => void }, 'command').mockImplementation(() => {})
  try {
    call['realtimeStarted'] = true
    call['playing'].set(source, { buffer: {} as AudioBuffer, offset: 0, start: 0 })
    const reports = call['reports']
    if (kind === 'report') {
      reports.enqueue({ id: 'task', task: '检查文件', output: '完成' })
      reports.begin()
      reports.audio()
      call['binaryAttempt'] = 'attempt'
    }
    const quiet = new Uint8Array(640)
    let seed = 42
    const noise = pcm16([Float32Array.from({ length: 320 }, () => {
      seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0
      return (seed / 2 ** 32 - 0.5) * 0.6
    })], 16_000)
    for (let i = 0; i < 20; i++) call['queueRealtimeMicrophone'](i < 15 ? noise : quiet)
    expect(call['pcmQueue']).toEqual(Array(20).fill(quiet))
    expect(stop).not.toHaveBeenCalled()
    expect(command).not.toHaveBeenCalled()
    const voice = pcm16([Float32Array.from({ length: 320 }, (_, i) => 0.045 * Math.sin(i * Math.PI / 40))], 16_000)
    for (let i = 0; i < 4; i++) call['queueRealtimeMicrophone'](voice)
    expect(stop).not.toHaveBeenCalled()
    call['queueRealtimeMicrophone'](voice)
    expect(stop).toHaveBeenCalledOnce()
    expect(command).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: kind === 'report' ? 'cancel-report' : 'cancel-response' }))
    if (kind === 'report') {
      expect(reports.needsReport).toBe(false)
      expect(reports.waitingForSpeechEnd).toBe(true)
      call['handleRealtimeEvent']({ type: 'speech-end' })
      expect(reports.waitingForSpeechEnd).toBe(false)
      expect(reports.nextDelivery(call['userTurn'])).toBeUndefined()
      call['handleRealtimeEvent']({ type: 'tool', name: 'report_task', callId: 'lookup', args: {} })
      expect(command).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'result', output: expect.stringContaining('完成') }))
      expect(reports.active).toBe(false)
    }
  } finally {
    call.close()
    vi.unstubAllGlobals()
  }
})

it('requires sustained speech over playback even if the microphone gate was already open', () => {
  const gate = new RealtimeMicrophoneGate()
  const tone = (level: number) => pcm16([Float32Array.from({ length: 320 }, (_, i) => level * Math.sin(i * Math.PI / 40))], 16_000)
  const loud = tone(0.06)
  const soft = tone(0.012)
  for (let i = 0; i < 3; i++) gate.push(loud)
  for (const packet of [loud, loud, loud, soft, soft, soft, loud, loud, loud, loud]) {
    expect(gate.push(packet, true)).toEqual({ packets: [new Uint8Array(640)], started: false, speaking: false })
  }
  expect(gate.push(loud, true).started).toBe(true)
})

it('recovers registration when a ready session loses its channel, and tolerates a missed renewal', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('AudioContext', class { sampleRate = 16_000; close = async () => {} })
  const prepare = vi.fn(async () => null)
  const request = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true).mockResolvedValueOnce(false).mockResolvedValue(true)
  const closed = vi.fn()
  const call = new AgentVoiceCall({
    sessionId: 'session', transport: { request, subscribeAudio: () => () => {} },
    prepare, greeting: () => '', send: vi.fn(), error: vi.fn(), closed, activity: vi.fn(),
  })
  try {
    const registered = call['registerSession']()
    await vi.advanceTimersByTimeAsync(750)
    expect(await registered).toBeNull()
    expect(prepare).toHaveBeenCalledTimes(2)
    call['renewLease']()
    await vi.advanceTimersByTimeAsync(4750)
    expect(request).toHaveBeenCalledTimes(4)
    expect(closed).not.toHaveBeenCalled()
  } finally {
    call.close()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})

it('ends a replaced call at its next report, saying why instead of retrying', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('AudioContext', class { sampleRate = 16_000; close = async () => {} })
  const request = vi.fn().mockResolvedValueOnce(true).mockResolvedValue('replaced')
  const error = vi.fn(), closed = vi.fn()
  const call = new AgentVoiceCall({
    sessionId: 'session', transport: { request, subscribeAudio: () => () => {} },
    prepare: async () => null, greeting: () => '', send: vi.fn(), error, closed, activity: vi.fn(),
  })
  try {
    expect(await call['registerSession']()).toBeNull()
    call['renewLease']()
    await vi.advanceTimersByTimeAsync(4_000)
    expect(error).toHaveBeenCalledExactlyOnceWith('replaced')
    expect(closed).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(60_000)
    // The first report, the refused one and the hang-up.
    expect(request.mock.calls.map(([call]) => call.active)).toEqual([true, true, false])
  } finally {
    call.close()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})

it('detects a soft short greeting across a 20 ms dip without joining separate clicks', () => {
  const gate = new RealtimeMicrophoneGate()
  const quiet = new Uint8Array(640)
  const soft = pcm16([Float32Array.from({ length: 320 }, (_, i) => 0.012 * Math.sin(i * Math.PI / 40))], 16_000)
  const click = pcm16([Float32Array.from({ length: 320 }, (_, i) => i === 30 ? 0.9 : 0)], 16_000)
  for (const frame of [click, quiet, click, click, quiet, quiet, soft, soft, quiet, quiet]) {
    expect(gate.push(frame).started).toBe(false)
  }
  for (const frame of [soft, quiet, soft]) expect(gate.push(frame).started).toBe(false)
  expect(gate.push(soft).started).toBe(true)
  gate.reset()
  for (let i = 0; i < 60; i++) gate.push(new Uint8Array(640).fill(2))
  for (let i = 0; i < 4; i++) expect(gate.push(soft).started).toBe(false)
  for (let i = 0; i < 60; i++) gate.push(quiet)
  expect([soft, soft, soft].map(frame => gate.push(frame).started)).toEqual([false, false, true])
})

it('releases 700 ms of pre-roll only after speech and closes the gate after a short silence', () => {
  const gate = new RealtimeMicrophoneGate()
  const quiet = new Uint8Array(640)
  const softStart = pcm16([new Float32Array(320).fill(0.008)], 16_000)
  const voice = pcm16([Float32Array.from({ length: 320 }, (_, i) => 0.045 * Math.sin(i * Math.PI / 40))], 16_000)
  for (let i = 0; i < 45; i++) gate.push(quiet)
  expect(gate.push(softStart).packets).toEqual([quiet])
  for (let i = 0; i < 31; i++) gate.push(quiet)
  for (let i = 0; i < 2; i++) expect(gate.push(voice).started).toBe(false)
  const detected = gate.push(voice)
  expect(detected.started).toBe(true)
  expect(detected.packets).toHaveLength(35)
  expect(detected.packets[0]).toBe(softStart)
  expect(detected.packets.at(-1)).toBe(voice)
  expect(gate.push(voice).packets[0]).toBe(voice)
  for (let i = 0; i < 25; i++) gate.push(quiet)
  expect(gate.push(softStart).packets).toEqual([quiet])
  gate.reset()
  expect(gate.push(voice).started).toBe(false)
})

describe('voice call audio', () => {
  it('hears a voice below 100 Hz as soon as a higher one', () => {
    // A buzz with a voice's many harmonics: a pure tone would pass at any pitch.
    const packets = (hz: number) => Array.from({ length: 15 }, (_, packet) => Float32Array.from({ length: 320 }, (_, i) => {
      let value = 0
      for (let n = 1; n * hz < 3_000; n++) value += Math.cos(2 * Math.PI * n * hz * (packet * 320 + i) / 16_000)
      return value * 0.01
    }))
    for (const hz of [85, 90, 97, 125, 200]) {
      const start = vi.fn()
      const detector = new UtteranceDetector(16_000, start, vi.fn())
      packets(hz).slice(0, 6).forEach(packet => feed(detector, packet))
      expect(start, `${hz} Hz`).toHaveBeenCalledOnce()
      const gate = new RealtimeMicrophoneGate()
      expect(packets(hz).slice(0, 4).some(packet => gate.push(pcm16([packet], 16_000)).started), `${hz} Hz`).toBe(true)
    }
  })

  it('keeps 1.5 s before speech, without audio already sent or the reply that was playing', () => {
    const sent: number[][] = []
    const detector = new UtteranceDetector(16_000, vi.fn(), frames => sent.push(frames.map(frame => frame[0]!)))
    // Quiet packets carry a mark in their first byte; speech carries 0.
    const quiet = (mark: number, count: number, playing = false) => {
      for (let i = 0; i < count; i++) detector.push(new Uint8Array(640).fill(mark, 0, 1), playing)
    }
    const speak = () => { for (let i = 0; i < 6; i++) feed(detector, Float32Array.from({ length: 320 }, (_, j) => 0.1 * Math.sin(j * Math.PI / 40))) }
    const before = (mark: number) => sent.at(-1)!.filter(value => value === mark).length

    quiet(1, 100); speak(); quiet(2, 60)
    expect(before(1)).toBe(70) // and the five packets that confirmed the speech
    quiet(3, 10); speak(); quiet(4, 60)
    expect([before(1), before(2), before(3)]).toEqual([0, 0, 10])

    quiet(5, 100, true); quiet(6, 40); speak(); quiet(7, 60)
    expect([before(5), before(6)]).toEqual([0, 30]) // the first 300 ms after a reply stay out
    quiet(5, 100, true); quiet(6, 10); speak(); quiet(7, 60)
    expect([before(5), before(6)]).toEqual([20, 10]) // right after a reply the lead is 700 ms, as before
  })

  it('ignores loud non-speech noise and short voiced bursts', () => {
    const start = vi.fn()
    const detector = new UtteranceDetector(16_000, start, vi.fn())
    let seed = 1
    for (let i = 0; i < 20; i++) {
      feed(detector, Float32Array.from({ length: 320 }, () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
        return (seed / 2 ** 32 - 0.5) * 0.4
      }))
    }
    expect(start).not.toHaveBeenCalled()
    detector.reset()
    for (let i = 0; i < 3; i++) feed(detector, Float32Array.from({ length: 320 }, (_, j) => 0.05 * Math.sin(j * Math.PI / 40)))
    feed(detector, new Float32Array(320))
    expect(start).not.toHaveBeenCalled()
  })

  it('confirms speech before stopping playback and retains the beginning of the utterance', () => {
    const events: string[] = []
    const detector = new UtteranceDetector(16_000, () => events.push('barge-in'), frames => {
      events.push('utterance')
      expect(frames[0]?.[0]).toBe(0)
      const wav = Buffer.from(wavBase64(frames), 'base64')
      expect(wav.toString('ascii', 0, 4)).toBe('RIFF')
      expect(wav.readUInt32LE(24)).toBe(16_000)
      expect(wav.readUInt32LE(40)).toBe(wav.length - 44)
    })
    const quiet = new Float32Array(320)
    const loud = Float32Array.from({ length: 320 }, (_, i) => 0.1 * Math.sin(i * Math.PI / 40))
    feed(detector, quiet)
    for (let i = 0; i < 4; i++) feed(detector, loud)
    expect(events).toEqual([])
    feed(detector, loud)
    expect(events).toEqual(['barge-in'])
    for (let i = 0; i < 60; i++) feed(detector, quiet)
    expect(events).toEqual(['barge-in', 'utterance'])
  })

  it('reads new prose once and skips fenced code split across updates', () => {
    const cursor = { offset: 0, inCode: false }
    expect(readableSentences('准备好了。\n``', cursor, false)).toEqual(['准备好了。'])
    const text = '准备好了。\n```ts\nconsole.log("不读。");\n```\n测试通过'
    expect(readableSentences(text, cursor, false)).toEqual([])
    expect(readableSentences(text, cursor, true)).toEqual(['测试通过'])
    expect(readableSentences(text, cursor, true)).toEqual([])
  })

  it.each([
    ['先装依赖；再跑测试。', ['先装依赖；', '再跑测试。']],
    ['Install it first; then run the tests.', ['Install it first;', 'then run the tests.']],
    ['跑 `a; b? c；d` 就行；然后看结果。', ['跑  就行；', '然后看结果。']],
    ['打开 https://example.com/a;v=1;w=2 看看。', ['打开 https://example.com/a;v=1;w=2 看看。']],
    ['好的 ;) 没问题 (；´д｀) 马上来。', ['好的 ;) 没问题 (；´д｀) 马上来。']],
    ['Q&amp; A 在这里。', ['Q&amp; A 在这里。']],
    ['Choose [the first; the second](https://example.com). Then go.', ['Choose the first; the second.', 'Then go.']],
    ['先看 [怎么装？装完。再跑](https://example.com/?a=1)；然后继续。', ['先看 怎么装？装完。再跑；', '然后继续。']],
    ['数组 a[0]；括号 [先装。再跑] 也一样。', ['数组 a[0]；', '括号 [先装。', '再跑] 也一样。']],
    ['先写 [ 再写别的；\n下一行。', ['先写 [ 再写别的；', '下一行。']],
  ])('ends a sentence in prose, not inside code or a link: %s', (text, sentences) => {
    expect(readableSentences(text, { offset: 0, inCode: false }, true)).toEqual(sentences)
    // The same when the reply arrives a character at a time.
    const cursor = { offset: 0, inCode: false }
    const streamed: string[] = []
    for (let end = 1; end <= text.length; end++) streamed.push(...readableSentences(text.slice(0, end), cursor, end === text.length))
    expect(streamed).toEqual(sentences)
  })
})

function view(kind: LifeView['kind'], version: number): LifeView {
  return { sessionId: 'session', kind, version, stage: null, pending: { count: 0, items: [] },
    hold: null, failure: null, lastExit: null, nativeSession: null }
}

it('starts a dormant session before the call can register', async () => {
  const read = vi.fn().mockResolvedValueOnce(view('dormant', 1)).mockResolvedValueOnce(view('starting', 2)).mockResolvedValueOnce(view('ready', 3))
  const start = vi.fn(async () => {})
  await expect(prepareCallSession(read, start, new AbortController().signal, async () => {})).resolves.toBeNull()
  expect(start).toHaveBeenCalledTimes(1)
  expect(read).toHaveBeenCalledTimes(3)
})

it('does not restart a starting session and reports its startup failure', async () => {
  const read = vi.fn().mockResolvedValueOnce(view('starting', 1)).mockResolvedValueOnce({
    ...view('failed', 2), failure: { message: 'Engine unavailable' },
  })
  const start = vi.fn(async () => {})
  await expect(prepareCallSession(read, start, new AbortController().signal)).resolves.toEqual({ kind: 'session-failed', detail: 'Engine unavailable' })
  expect(start).not.toHaveBeenCalled()
})

it('does not start a dormant session if the caller already hung up', async () => {
  const controller = new AbortController()
  const start = vi.fn(async () => {})
  const read = async () => { controller.abort(); return view('dormant', 1) }
  await expect(prepareCallSession(read, start, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
  expect(start).not.toHaveBeenCalled()
})

it('reports while muted and synthesizes the answer after silent and failed deliveries', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('AudioContext', class {
    sampleRate = 16_000
    currentTime = 0
    close = async () => {}
    createBuffer() { return { duration: 1, getChannelData: () => new Float32Array(1) } }
    createBufferSource() { return { start() {}, stop() {}, connect() {}, disconnect() {} } }
  })
  const realtime = vi.fn(async () => true)
  const request = vi.fn(async () => undefined)
  const call = new AgentVoiceCall({
    sessionId: 'session', transport: { realtime, request: request as never, subscribeAudio: () => () => {} },
    prepare: async () => null, greeting: () => '', send: vi.fn(), error: vi.fn(), closed: vi.fn(), activity: vi.fn(),
  })
  try {
    call['realtimeStarted'] = true
    const reports = call['reports']
    reports.speechStarted()
    reports.enqueue({ id: 'task', task: '查天气', output: '北京明天晴。', callId: 'request', userTurn: 0 })
    call.mute(true)
    await vi.advanceTimersByTimeAsync(1)
    expect(realtime).toHaveBeenCalledWith(expect.objectContaining({ type: 'result' }))
    await vi.advanceTimersByTimeAsync(4_000)
    const attemptId = call['binaryAttempt']!
    expect(attemptId).toBeTruthy()
    call['handleRealtimeEvent']({ type: 'report-failed', attemptId })
    request.mockImplementationOnce(async () => {
      call['play']({ id: call['synthesis']!, pcm: new Uint8Array(2), sampleRate: 24_000 })
    })
    await vi.advanceTimersByTimeAsync(1_001)
    expect(request).toHaveBeenCalledWith(expect.objectContaining({ type: 'synthesize', text: '北京明天晴。' }), expect.anything())
    expect(reports.active).toBe(true)
    const source = [...call['playing'].keys()][0]!
    source.onended?.(new Event('ended'))
    expect(reports.active).toBe(false)
    expect(reports.needsReport).toBe(false)
  } finally {
    call.close()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})

it('ends a disconnected realtime call visibly without retrying', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('AudioContext', class { close = async () => {} })
  const realtime = vi.fn(async () => true)
  const error = vi.fn()
  const closed = vi.fn()
  const call = new AgentVoiceCall({
    sessionId: 'session', transport: { realtime, request: vi.fn(), subscribeAudio: () => () => {} },
    prepare: async () => null, greeting: () => '', send: vi.fn(), error, closed, activity: vi.fn(),
  })
  try {
    call['realtimeStarted'] = true
    call['handleRealtimeEvent']({ type: 'closed' })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(error).toHaveBeenCalledWith('realtimeFailed')
    expect(closed).toHaveBeenCalledOnce()
    expect(realtime).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'start' }))
  } finally {
    call.close()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})

it.each([['NotAllowedError', 'micDenied'], ['NotFoundError', 'mic']])('ends a call whose microphone failed with %s as %s', async (name, kind) => {
  vi.stubGlobal('AudioContext', class { resume = async () => {}; close = async () => {} })
  captureMicrophone.mockRejectedValueOnce(new DOMException('', name))
  const error = vi.fn()
  const closed = vi.fn()
  const request = vi.fn(async () => undefined as never)
  try {
    await new AgentVoiceCall({ sessionId: 'session', transport: { request, subscribeAudio: () => () => {} },
      prepare: async () => null, greeting: () => '', send: vi.fn(), error, closed, activity: vi.fn() }).start()
    expect(error).toHaveBeenCalledExactlyOnceWith(kind)
    expect(closed).toHaveBeenCalledOnce()
    expect(request).not.toHaveBeenCalled()
  } finally { vi.unstubAllGlobals() }
})

it.each(['the person speaks over it', 'the call is hung up', 'the speech fails'] as const)(
  'does not keep speaking or thinking when the end of the audio never comes because %s', async how => {
    const listeners = new Set<(data: unknown) => void>()
    const reply = Promise.withResolvers<void>()
    vi.stubGlobal('window', { electronAPI: {
      invoke: (_channel: string, request: VoiceCallRequest) => request.type === 'synthesize' ? reply.promise : Promise.resolve(true),
      eventOn: (_channel: string, listener: (data: unknown) => void) => {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
    } })
    vi.stubGlobal('AudioContext', class {
      currentTime = 0
      close = async () => {}
      createBuffer = (_channels: number, length: number) => ({ duration: length / 24_000, getChannelData: () => new Float32Array(length) })
      createBufferSource = () => ({ connect() {}, disconnect() {}, start() {}, stop() {} })
    })
    const activity = vi.fn(), error = vi.fn()
    const call = new AgentVoiceCall({ sessionId: 'session', transport: desktopVoiceCallTransport,
      prepare: async () => null, greeting: () => '', send: vi.fn(async () => {}), error, closed: vi.fn(), activity })
    const doing = () => { call['showActivity'](0); return activity.mock.lastCall![1] }
    try {
      call['synthesize']('你好', call['preferences']())
      const id = call['synthesis']!
      for (const listener of [...listeners]) listener({ id, pcm: new Uint8Array(9600), sampleRate: 24_000 })
      expect(doing()).toBe('speaking')
      if (how === 'the speech fails') reply.reject(new Error('stream_interrupted'))
      else {
        // The reply came, the empty block has not.
        reply.resolve()
        await new Promise(resolve => setTimeout(resolve))
        expect(call['synthesis']).toBe(id)
        if (how === 'the call is hung up') call.close()
        else {
          call['interrupt']()
          call['recording'] = false
          call['transcriptParts'].push('等一下')
          await call['submitTranscript'](call['generation'])
          call['inputs'].clear()
        }
      }
      await vi.waitFor(() => expect(call['synthesis']).toBeUndefined())
      expect(call['playing'].size).toBe(0)
      expect(doing()).toBe('listening')
      // Only the call's own listener is left, and none once it is over.
      await vi.waitFor(() => expect(listeners.size).toBe(how === 'the call is hung up' ? 0 : 1))
      expect(error.mock.calls).toEqual(how === 'the speech fails' ? [['playback']] : [])
    } finally {
      call.close()
      vi.unstubAllGlobals()
    }
  })

it('tells what the other side is doing: listening, thinking until the answer sounds, speaking', () => {
  vi.stubGlobal('AudioContext', class { currentTime = 0; close = async () => {} })
  const activity = vi.fn()
  const call = new AgentVoiceCall({
    sessionId: 'session', transport: { async request<T>() { return undefined as T }, subscribeAudio: () => () => {} },
    prepare: async () => null, greeting: () => '', send: vi.fn(), error: vi.fn(), closed: vi.fn(), activity,
  })
  const doing = () => { call['showActivity'](0); return activity.mock.lastCall![1] }
  try {
    expect(doing()).toBe('listening')
    call['inputs'].add('asked')
    expect(doing()).toBe('thinking')
    call['playing'].set({ stop() {}, disconnect() {} } as unknown as AudioBufferSourceNode, {} as never)
    expect(doing()).toBe('speaking')
    call['playing'].clear()
    call['recording'] = true
    expect(doing()).toBe('listening')
  } finally {
    call.close()
    vi.unstubAllGlobals()
  }
})
