// @vitest-environment jsdom
import { act, useRef } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Session } from '@supabase/supabase-js'
import type { PromptEditorRef } from '@gugu/session-ui/react/components'
import { i18n } from '@/i18n'
import { publishRendererSession } from '@/lib/sessionPublication'
import { useVoiceInput } from '@/lib/voice/use-voice-input'
import type { VoiceSocket } from '@/lib/voice/realtime-transcription'
import { createNode, createReactHarness } from '../../../support/testHarness'

const fakes = vi.hoisted(() => ({
  warn: vi.fn(),
  notify: vi.fn<(entry: { title?: string | (() => string); description?: () => string; action?: unknown }) => void>(),
}))
vi.mock('@/lib/log', () => ({ rendererLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: fakes.warn, error: vi.fn() }) }))
vi.mock('@/lib/notices', () => ({ notify: fakes.notify, dismissNotice: vi.fn() }))
vi.mock('@/lib/devicePreferences', () => ({ readDevicePreferences: () => ({ voiceInputLanguage: 'auto' }) }))
vi.mock('@/lib/voice/voice-consent', () => ({ hasVoiceConsent: () => true }))
vi.mock('@/lib/voice/microphone', () => ({ captureMicrophone: async () => ({ stop: async () => {} }) }))
// The file transcriber asks the backend for a ticket as dictation starts; this test is about the live socket's error, with
// the ticket service out of reach as it always was here (it used to be the real request failing).
vi.mock('@/lib/voice/segment-transcription', async (original) => {
  const { VoiceAccessError } = await import('@/lib/voice/voice-access')
  return { ...await original<object>(), segmentTranscriber: () => ({
    open: async () => { throw new VoiceAccessError('gateway_unreachable', true) },
    transcribe: async () => { throw new VoiceAccessError('gateway_unreachable', true) },
  }) }
})

const sockets: VoiceSocket[] = []
const retain = vi.fn(() => true)
function VoiceButton() {
  const editor = useRef({ beginDictation: () => ({ append: vi.fn(), partial: vi.fn(), restore: vi.fn(), retain }) } as unknown as PromptEditorRef)
  const { voice } = useVoiceInput(editor, () => ({
    connect: async () => {
      const socket: VoiceSocket = { readyState: 1, onopen: null, onmessage: null, onclose: null, send: vi.fn(), close: vi.fn() }
      sockets.push(socket)
      return { socket, model: 'gpt-live-transcribe', release: vi.fn() }
    },
    dispose: vi.fn(),
  }))
  return <button type="button" onClick={voice.start}>Start dictation</button>
}

beforeEach(() => {
  fakes.notify.mockClear(); fakes.warn.mockClear(); retain.mockClear(); sockets.length = 0
  publishRendererSession('SIGNED_IN', { access_token: 'fixture-not-a-credential', user: { id: 'fixture-account' } } as Session)
})
afterEach(() => publishRendererSession('SIGNED_OUT', null))

// The 12-19 staging and production outage: the transcription upstream answered every session with the first event.
const exhausted = { type: 'insufficient_quota', code: 'credit_balance_exhausted', message: 'You have no credits remaining.' }
const quota = { type: 'insufficient_quota', message: 'You exceeded your current quota.' }

it.each([
  ['zh-CN', exhausted, '语音服务暂时不可用', '转写服务这边出了问题，我们在处理，稍后再试。已经转出的文字还在。'],
  ['en-US', exhausted, 'Voice service temporarily unavailable', 'The transcription service is down on our side and we are on it; try again later. The text already transcribed is kept.'],
  ['zh-CN', quota, '语音服务暂时不可用', '转写服务这边出了问题，我们在处理，稍后再试。已经转出的文字还在。'],
  ['en-US', quota, 'Voice service temporarily unavailable', 'The transcription service is down on our side and we are on it; try again later. The text already transcribed is kept.'],
])('says the voice service is unavailable in %s for %o, logs the code and keeps the draft', async (lang, error, title, description) => {
  await i18n.changeLanguage(lang)
  const harness = createReactHarness()
  await harness.render(createNode(VoiceButton, {}))
  try {
    await act(async () => harness.container.querySelector('button')!.click())
    await vi.waitFor(() => expect(sockets).toHaveLength(1))
    await act(async () => sockets[0].onmessage?.(new MessageEvent('message', { data: JSON.stringify({ type: 'error', error }) })))
    await vi.waitFor(() => expect(fakes.notify).toHaveBeenCalledTimes(1))
    const entry = fakes.notify.mock.calls[0][0]
    expect((entry.title as () => string)()).toBe(title)
    expect(entry.description?.()).toBe(description)
    expect(entry.action).toBeUndefined()
    expect(retain).toHaveBeenCalled()
    expect(fakes.warn).toHaveBeenCalledWith({ reason: 'code' in error ? error.code : error.type }, expect.any(String))
  } finally { harness.cleanup() }
})
