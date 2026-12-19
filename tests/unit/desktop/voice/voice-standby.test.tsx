// @vitest-environment jsdom
import type { Session } from '@supabase/supabase-js'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createNode, createReactHarness } from '../../../support/testHarness'
import { publishRendererSession } from '@/lib/sessionPublication'
import { rememberVoiceUse, takeVoiceSession, useVoiceStandby } from '@/lib/voice/voice-standby'
import type { VoiceSocket } from '@/lib/voice/realtime-transcription'
import type { SegmentTranscriber } from '@/lib/voice/segment-transcription'

const preferences = vi.hoisted(() => ({ voiceInputLanguage: 'auto', voiceInputModel: null as string | null }))
vi.mock('@/lib/devicePreferences', () => ({ readDevicePreferences: () => preferences }))
const service = vi.hoisted(() => {
  const offer = (preconnect?: boolean) => ({
    models: [{ id: 'gpt-live-transcribe', name: '', tagline: '', preconnect }, { id: 'other', name: '', tagline: '' }],
    default: 'gpt-live-transcribe',
  })
  return { offer, list: vi.fn(async () => offer(true)) }
})
vi.mock('@/lib/voice/voice-models', async original => ({
  ...await original<typeof import('@/lib/voice/voice-models')>(), voiceModels: { fetch: service.list },
}))
vi.mock('@/i18n', () => ({ getLocaleSnapshot: () => ({ resolvedLocale: 'en-US' }) }))

const user = (id: string) => ({ user: { id } }) as Session
const sockets: VoiceSocket[] = []
const getUserMedia = vi.fn()
const dispose = vi.fn()
function connect(sink: VoiceSocket[], model: string) {
  const socket = { onopen: null, onmessage: null, onclose: null, readyState: 1, close: vi.fn(), send: vi.fn() }
  sink.push(socket)
  return { socket, model, release: vi.fn() }
}
const factory = vi.fn(() => ({
  dispose,
  connect: async () => connect(sockets, 'gpt-live-transcribe'),
}))
function claim() {
  const transcribe = vi.fn<SegmentTranscriber['transcribe']>(() => new Promise(() => {}))
  const callbacks = { append: vi.fn(), partial: vi.fn(), failure: vi.fn(), changed: vi.fn(), files: { open: vi.fn(async () => {}), transcribe } }
  const { client, access } = takeVoiceSession(factory, callbacks)
  void client.start()
  return { callbacks, client, dispose() { client.dispose(); access.dispose() } }
}
/** Leaves the composer, as a chat switch does, and opens another one. */
async function openChat() {
  harness.cleanup()
  harness = createReactHarness()
  await harness.render(createNode(Composer, {}))
  await vi.advanceTimersByTimeAsync(300)
}
function Composer({ busy = false }: { busy?: boolean }) { useVoiceStandby(true, factory, busy); return null }
let harness: ReturnType<typeof createReactHarness>
beforeEach(async () => {
  vi.useFakeTimers()
  sockets.length = 0
  preferences.voiceInputModel = null
  preferences.voiceInputLanguage = 'auto'
  service.list.mockImplementation(async () => service.offer(true))
  vi.clearAllMocks()
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia }, locks: { request: async (_name: string, _opts: unknown, run: (lock: object) => Promise<void>) => run({}) } })
  rememberVoiceUse('first')
  publishRendererSession('SIGNED_IN', user('first'))
  harness = createReactHarness()
  await harness.render(createNode(Composer, {}))
  await vi.advanceTimersByTimeAsync(300)
})
afterEach(() => {
  harness.cleanup()
  publishRendererSession('SIGNED_OUT', null)
  vi.useRealTimers()
  vi.unstubAllGlobals()
  localStorage.clear()
})

it('expires without looping or opening a microphone', async () => {
  expect(sockets).toHaveLength(1)
  expect(sockets[0].send).toHaveBeenCalledOnce()
  expect(getUserMedia).not.toHaveBeenCalled()
  sockets[0].onmessage?.(new MessageEvent('message', { data: JSON.stringify({ type: 'session.updated' }) }))
  await vi.advanceTimersByTimeAsync(135_000)
  expect(sockets[0].close).toHaveBeenCalledOnce()
  expect(dispose).toHaveBeenCalledOnce()
  expect(factory).toHaveBeenCalledOnce()
})

it('does not let an idle timeout close the claimed recording', async () => {
  const socket = sockets[0]
  socket.onmessage?.(new MessageEvent('message', { data: JSON.stringify({ type: 'session.updated' }) }))
  const recording = claim()
  await vi.advanceTimersByTimeAsync(1)
  await vi.advanceTimersByTimeAsync(150_000)
  expect(socket.close).not.toHaveBeenCalled()
  expect(socket.send).toHaveBeenCalledOnce()
  expect(factory).toHaveBeenCalledOnce()
  recording.dispose()
})

it('discards a failed idle connection until the next press', async () => {
  sockets[0].onclose?.({ code: 1006 } as CloseEvent)
  await vi.advanceTimersByTimeAsync(5000)
  expect(sockets).toHaveLength(1)
  const recording = claim()
  await vi.advanceTimersByTimeAsync(10)
  expect(sockets).toHaveLength(2)
  recording.dispose()
})

it('never moves a configured socket between accounts', async () => {
  publishRendererSession('SIGNED_IN', user('second'))
  expect(sockets[0].close).toHaveBeenCalledOnce()
  const next = claim()
  expect(factory).toHaveBeenCalledTimes(2)
  next.dispose()
})

it('shares one ticket across chat switches and expires after seven days without use', async () => {
  await openChat()
  expect(factory).toHaveBeenCalledOnce()
  harness.cleanup()
  await vi.advanceTimersByTimeAsync(7 * 24 * 60 * 60 * 1000)
  await openChat()
  expect(factory).toHaveBeenCalledOnce()
})

it.each([
  ['does not mark the model', async () => service.offer()],
  ['has turned it off', async () => service.offer(false)],
  ['cannot be read', async () => { throw new Error('offline') }],
])('connects on the press when the service %s', async (_, answer) => {
  await vi.advanceTimersByTimeAsync(135_000)
  rememberVoiceUse('first')
  service.list.mockImplementation(answer)
  await openChat()
  expect(service.list).toHaveBeenCalledTimes(2)
  expect(factory).toHaveBeenCalledOnce()
  const recording = claim()
  await vi.advanceTimersByTimeAsync(10)
  expect(sockets).toHaveLength(2)
  recording.dispose()
})

it('rests after an unused connection for as long as the last dictation was ago, and starts over with the next one', async () => {
  const dictated = Number(localStorage.getItem('gugu.voice.last-use.first'))
  const visitAt = async (seconds: number) => {
    await vi.advanceTimersByTimeAsync(dictated + seconds * 1000 - Date.now())
    document.dispatchEvent(new Event('visibilitychange'))
    await openChat()
    return factory.mock.calls.length
  }
  expect(await visitAt(140)).toBe(2)
  expect(await visitAt(279)).toBe(2)
  expect(await visitAt(285)).toBe(3)
  // Unused and closed at once counts too: its ticket was issued.
  window.dispatchEvent(new Event('pagehide'))
  expect(await visitAt(300)).toBe(3)
  expect(await visitAt(565)).toBe(3)
  expect(await visitAt(575)).toBe(4)
  await vi.advanceTimersByTimeAsync(135_000)
  rememberVoiceUse('first')
  await openChat()
  expect(factory).toHaveBeenCalledTimes(5)
})

it('opens nine connections in eight hours for someone who changes chats every minute and does not dictate again', async () => {
  for (let minute = 0; minute < 8 * 60; minute++) { await openChat(); await vi.advanceTimersByTimeAsync(60_000) }
  expect(factory).toHaveBeenCalledTimes(9)
})

it('connects on the press when the profile cannot record that it connected', async () => {
  await vi.advanceTimersByTimeAsync(135_000)
  rememberVoiceUse('first')
  const { localStorage: kept } = window
  vi.stubGlobal('localStorage', { getItem: (key: string) => kept.getItem(key), setItem: () => { throw new Error('full') } })
  await openChat()
  vi.stubGlobal('localStorage', kept)
  expect(factory).toHaveBeenCalledOnce()
})

it('does not preconnect for a new account and releases immediately on hide', async () => {
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  document.dispatchEvent(new Event('visibilitychange'))
  expect(sockets[0].close).toHaveBeenCalledOnce()
  publishRendererSession('SIGNED_IN', user('new-user'))
  hidden.mockRestore()
  document.dispatchEvent(new Event('visibilitychange'))
  await vi.advanceTimersByTimeAsync(300)
  expect(factory).toHaveBeenCalledOnce()
})

it('does not warm another model, and cancels a visit shorter than 250 ms', async () => {
  harness.cleanup()
  publishRendererSession('SIGNED_OUT', null)
  rememberVoiceUse('first')
  preferences.voiceInputModel = 'other'
  publishRendererSession('SIGNED_IN', user('first'))
  harness = createReactHarness()
  await harness.render(createNode(Composer, {}))
  await vi.advanceTimersByTimeAsync(300)
  expect(factory).toHaveBeenCalledOnce()
  harness.cleanup()
  preferences.voiceInputModel = null
  rememberVoiceUse('first')
  harness = createReactHarness()
  await harness.render(createNode(Composer, {}))
  await vi.advanceTimersByTimeAsync(249)
  harness.cleanup()
  await vi.advanceTimersByTimeAsync(1)
  expect(factory).toHaveBeenCalledOnce()
})

it('replaces an obsolete language configuration on press', async () => {
  preferences.voiceInputLanguage = 'zh-CN'
  const recording = claim()
  await vi.advanceTimersByTimeAsync(1)
  expect(sockets[0].close).toHaveBeenCalledOnce()
  expect(sockets[1].send).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('"languages":["zh"]'))
  recording.dispose()
})

it('releases a standby on pagehide even if no visibility event was delivered', () => {
  window.dispatchEvent(new Event('pagehide'))
  expect(sockets[0].close).toHaveBeenCalledOnce()
  expect(dispose).toHaveBeenCalledOnce()
})

it.each(['cold', 'connecting', 'warm'])('keeps the same live messages and final for a %s press', async state => {
  if (state === 'cold') window.dispatchEvent(new Event('pagehide'))
  const event = (type: string, data = {}) => sockets.at(-1)!.onmessage?.(
    new MessageEvent('message', { data: JSON.stringify({ type, ...data }) }),
  )
  if (state === 'warm') event('session.updated')
  const recording = claim()
  await vi.advanceTimersByTimeAsync(1)
  const socket = sockets.at(-1)!
  const events = () => vi.mocked(socket.send).mock.calls.map(([data]) => JSON.parse(data))
  expect(events()).toEqual([{ type: 'session.update', session: { type: 'transcription', audio: { input: {
    format: { type: 'audio/pcm', rate: 24000 }, transcription: { model: 'gpt-live-transcribe', delay: 'low' }, turn_detection: null,
  } } } }])
  const speech = new Uint8Array(4800).fill(0x22)
  recording.client.audio(speech)
  recording.client.audio(speech)
  if (state !== 'warm') {
    expect(events()).toHaveLength(1)
    event('session.updated')
  }
  expect(events().slice(1)).toEqual([1, 2].map(() => ({
    type: 'input_audio_buffer.append', audio: btoa(String.fromCharCode(...speech)),
  })))
  event('conversation.item.input_audio_transcription.delta', { item_id: 'a', content_index: 0, delta: '好' })
  expect(recording.callbacks.partial).toHaveBeenCalledWith(['好'])
  const done = recording.client.finish()
  expect(events().slice(3)).toEqual([{ type: 'input_audio_buffer.commit' }])
  event('input_audio_buffer.committed', { item_id: 'a' })
  event('conversation.item.input_audio_transcription.completed', { item_id: 'a', content_index: 0, transcript: '好。' })
  await done
  expect(recording.callbacks.append).toHaveBeenCalledExactlyOnceWith(['好。'])
  expect(recording.callbacks.failure).not.toHaveBeenCalled()
  expect(factory).toHaveBeenCalledTimes(state === 'cold' ? 2 : 1)
  recording.dispose()
})

it('closes a late ticket if the page was hidden during issue', async () => {
  window.dispatchEvent(new Event('pagehide'))
  harness.cleanup()
  rememberVoiceUse('first')
  const ticket = Promise.withResolvers<ReturnType<typeof connect>>()
  factory.mockReturnValueOnce({ dispose, connect: () => ticket.promise })
  harness = createReactHarness()
  await harness.render(createNode(Composer, {}))
  await vi.advanceTimersByTimeAsync(300)
  window.dispatchEvent(new Event('pagehide'))
  const late = connect(sockets, 'gpt-live-transcribe')
  ticket.resolve(late)
  await vi.advanceTimersByTimeAsync(60000)
  expect(late.socket.send).not.toHaveBeenCalled()
  expect(late.socket.close).toHaveBeenCalledOnce()
  expect(late.release).toHaveBeenCalledOnce()
  expect(factory).toHaveBeenCalledTimes(2)
})

it('keeps the file result for a disconnect after takeover', async () => {
  sockets[0].onmessage?.(new MessageEvent('message', { data: JSON.stringify({ type: 'session.updated' }) }))
  const { client, callbacks, dispose } = claim()
  callbacks.files.transcribe.mockResolvedValue('恢复')
  client.audio(new Uint8Array(14400).fill(0x22))
  sockets[0].onclose?.({ code: 1006 } as CloseEvent)
  await client.finish()
  expect(callbacks.files.transcribe).toHaveBeenCalledOnce()
  expect(callbacks.append).toHaveBeenCalledExactlyOnceWith(['恢复'])
  dispose()
})

it('uses the ready socket after two minutes in the same chat, with no idle audio or replacement ticket', async () => {
  const socket = sockets[0]
  socket.onmessage?.(new MessageEvent('message', { data: JSON.stringify({ type: 'session.updated' }) }))
  await vi.advanceTimersByTimeAsync(120_000)
  expect(socket.close).not.toHaveBeenCalled()
  expect(getUserMedia).not.toHaveBeenCalled()
  expect(socket.send).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('session.update'))
  // Pressing may need to load a script converter before taking the session.
  await harness.render(createNode(Composer, { busy: true }))
  await vi.advanceTimersByTimeAsync(500)
  const recording = claim()
  recording.client.audio(new Uint8Array(9600).fill(0x22))
  expect(socket.send).toHaveBeenCalledTimes(3)
  expect(socket.send).toHaveBeenLastCalledWith(expect.stringContaining('input_audio_buffer.append'))
  expect(factory).toHaveBeenCalledOnce()
  recording.dispose()
})

it('releases the ticket soon after the last visible composer goes away', async () => {
  harness.cleanup()
  await vi.advanceTimersByTimeAsync(249)
  expect(dispose).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(dispose).toHaveBeenCalledOnce()
  expect(sockets[0].close).toHaveBeenCalledOnce()
})
