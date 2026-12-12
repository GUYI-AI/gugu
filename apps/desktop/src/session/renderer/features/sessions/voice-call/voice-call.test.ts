import type { LifeView } from '@/session/shared/core/sessions/session-life'
import { prepareCallSession } from './prepare-call-session'
import { describe, expect, it, vi } from 'vitest'
import { UtteranceDetector, wavBase64 } from './audio'
import { readableSentences } from './readable-sentences'
import { AgentVoiceCall } from './voice-call'
import type { VoiceCallRequest } from '../../../../../../shared/agent-voice-call'
import type { TranscriptTurn } from '@gugu/session-core/acp/client'

it('speaks the settled voice reply even if a temporary transcript row was published first', () => {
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
    prepare: async () => null, greeting: () => '', send: async () => {}, interruptAgent: async () => {},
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
    call.observeTranscript([pending], undefined)
    expect(request).not.toHaveBeenCalled()
    call.observeTranscript([reply], undefined)
    call.observeTranscript([reply], undefined)
    expect(request).toHaveBeenCalledTimes(1)
    expect(request).toHaveBeenCalledWith(expect.objectContaining({ type: 'synthesize', text: '已经准备好了' }), expect.any(AbortSignal))
  } finally {
    call.close()
    vi.unstubAllGlobals()
  }
})

describe('voice call audio', () => {
  it('confirms speech before stopping playback and retains the beginning of the utterance', () => {
    const events: string[] = []
    const detector = new UtteranceDetector(16_000, () => events.push('barge-in'), frames => {
      events.push('utterance')
      expect(frames[0]?.[0]).toBe(0)
      const wav = Buffer.from(wavBase64(frames, 16_000), 'base64')
      expect(wav.toString('ascii', 0, 4)).toBe('RIFF')
      expect(wav.readUInt32LE(24)).toBe(16_000)
      expect(wav.readUInt32LE(40)).toBe(wav.length - 44)
    })
    const quiet = new Float32Array(320)
    const loud = new Float32Array(320).fill(0.1)
    detector.push(quiet)
    for (let i = 0; i < 4; i++) detector.push(loud)
    expect(events).toEqual([])
    detector.push(loud)
    expect(events).toEqual(['barge-in'])
    for (let i = 0; i < 30; i++) detector.push(quiet)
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
