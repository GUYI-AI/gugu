import { useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { until } from '../../../../../../../tests/support/awaitCondition'
import { dismissNotice, noticeText, persistentNotices } from '@/lib/notices'
import { UI_EVENTS } from '@/lib/uiEvents'
import { VoiceAccessError } from '@/lib/voice/voice-access'
import { i18n } from '@/i18n'
import { VoiceChatComposer } from '@/components/chat/VoiceChatComposer'
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider'
import type { VoiceSocket } from '@/lib/voice/realtime-transcription'
import '@gugu/session-ui/styles/global'
import '@gugu/session-ui/theme/theme.css'
import '@gugu/session-ui/theme/semantic.css'
import '@gugu/session-ui/styles/base.css'
import '@/styles/tokens.css'

const capture = vi.hoisted(() => ({ audio: null as null | ((pcm: Uint8Array, level: number) => void), failed: undefined as undefined | (() => void), stop: vi.fn() }))
vi.mock('@/lib/voice/microphone', () => ({ captureMicrophone: async (_signal: AbortSignal, audio: typeof capture.audio, failed?: () => void) => {
  capture.audio = audio; capture.failed = failed
  return { stop: capture.stop }
} }))
vi.mock('@/lib/voice/voice-journal', () => ({ openVoiceJournal: async () => ({ save: async () => {}, remove: async () => {}, clear: async () => {} }) }))
let root: Root | undefined, host: HTMLDivElement | undefined
/** 0.3 s at speech level. Quiet alone is never transcribed (`realtime-transcription`), so a spoken frame is not zeros. */
const speech = () => new Uint8Array(14400).fill(0x22)
class FakeSocket implements VoiceSocket {
  readyState = 1
  onopen: ((event: Event) => void) | null = null
  onmessage: ((event: MessageEvent) => void) | null = null
  onclose: ((event: CloseEvent) => void) | null = null
  sent: string[] = []
  send(raw: string) {
    const event = JSON.parse(raw); this.sent.push(event.type)
    if (event.type === 'session.update') queueMicrotask(() => this.event('session.updated'))
    if (event.type === 'input_audio_buffer.commit') queueMicrotask(() => {
      this.event('input_audio_buffer.committed', { item_id: 'tail' })
      this.event('conversation.item.input_audio_transcription.completed', { item_id: 'tail', content_index: 0, transcript: '最后一句' })
    })
  }
  event(type: string, fields = {}) { this.onmessage?.(new MessageEvent('message', { data: JSON.stringify({ type, ...fields }) })) }
  close() { this.readyState = 3 }
}
afterEach(() => { dismissNotice('voice-input'); root?.unmount(); host?.remove(); capture.audio = null; capture.failed = undefined; vi.clearAllMocks() })
/** A host like the real ones: Send is enabled only by a non-empty draft. */
function mountDraftHost(socket: FakeSocket, dispose: () => void, sent: (draft: string) => void) {
  function Host() {
    const [draft, setDraft] = useState('')
    return <VoiceChatComposer createVoiceAccess={() => ({ connect: async () => ({ socket, model: 'gpt-live-transcribe', release: vi.fn() }), dispose })}
      canSubmit={!!draft.trim()} onInputChange={setDraft} onSubmit={() => sent(draft)} />
  }
  host = document.body.appendChild(document.createElement('div')); host.style.width = '768px'
  root = createRoot(host)
  root.render(<SessionLocalizationProvider><Host /></SessionLocalizationProvider>)
}
it('voice Send waits for the tail and uses the host callback from the finalized draft render', async () => {
  const sent = vi.fn(), socket = new FakeSocket(), dispose = vi.fn()
  mountDraftHost(socket, dispose, sent)
  await until('microphone control', () => !!host!.querySelector('[data-voice-microphone]'))
  host!.querySelector<HTMLButtonElement>('[data-voice-microphone]')!.click()
  await until('capturing', () => !!capture.audio)
  capture.audio!(speech(), .5)
  host!.querySelector<HTMLButtonElement>('[data-slot="composer-voice-row"] button:last-child')!.click()
  await until('final voice message sent', () => sent.mock.calls.length === 1)
  expect(sent).toHaveBeenCalledExactlyOnceWith('最后一句')
  expect(capture.stop).toHaveBeenCalledOnce(); expect(dispose).toHaveBeenCalledOnce()
  expect(socket.sent).toContain('input_audio_buffer.commit')
})
it('a recording with no speech in it sends nothing and gives the composer back', async () => {
  const sent = vi.fn(), socket = new FakeSocket(), dispose = vi.fn()
  mountDraftHost(socket, dispose, sent)
  await until('microphone control', () => !!host!.querySelector('[data-voice-microphone]'))
  host!.querySelector<HTMLButtonElement>('[data-voice-microphone]')!.click()
  await until('capturing', () => !!capture.audio)
  capture.audio!(new Uint8Array(14400), .5)
  host!.querySelector<HTMLButtonElement>('[data-slot="composer-voice-row"] button:last-child')!.click()
  await until('the recording ended', () => dispose.mock.calls.length === 1)
  await until('the composer is back', () => !host!.querySelector('[data-slot="composer-voice-row"]') && !!host!.querySelector('[data-voice-microphone]'))
  expect(socket.sent).not.toContain('input_audio_buffer.commit')
  expect(sent).not.toHaveBeenCalled()
})
it('ignores cancelled microphone frames and failures after a new recording starts', async () => {
  const dispose = vi.fn()
  host = document.body.appendChild(document.createElement('div')); host.style.width = '768px'
  root = createRoot(host)
  root.render(<SessionLocalizationProvider><VoiceChatComposer
    createVoiceAccess={() => ({ connect: async () => ({ socket: new FakeSocket(), model: 'gpt-live-transcribe', release: vi.fn() }), dispose })}
    onSubmit={vi.fn()} /></SessionLocalizationProvider>)
  const start = () => host!.querySelector<HTMLButtonElement>('[data-voice-microphone]')
  const row = () => host!.querySelector('[data-slot="composer-voice-row"]')
  await until('first microphone control', () => !!start())
  start()!.click()
  await until('first capture', () => !!capture.failed)
  const failed = capture.failed!
  const audio = capture.audio!
  row()!.querySelector<HTMLButtonElement>('button')!.click()
  await until('cancel restored the composer', () => !!start() && !start()!.disabled)
  start()!.click()
  await until('new microphone capture', () => !!capture.failed && capture.failed !== failed)
  audio(speech(), .9)
  failed()
  await new Promise(requestAnimationFrame)
  await new Promise(requestAnimationFrame)
  expect(row()).not.toBeNull()
  // The stale frame (level .9) drew nothing: every bar is still the silent placeholder.
  expect([...row()!.querySelectorAll<HTMLElement>('[data-slot="voice-waveform"] i')].map(bar => bar.style.height)).not.toContain('20px')
  expect(dispose).toHaveBeenCalledOnce()
})

it.each(['no_credits', 'credits_exhausted'])('shows the conversation quota words and action for a refused voice ticket (%s)', async code => {
  await i18n.changeLanguage('zh-CN')
  const disposed = vi.fn(), openSettings = vi.fn()
  window.addEventListener(UI_EVENTS.openSettings, openSettings, { once: true })
  try {
    host = document.body.appendChild(document.createElement('div')); host.style.width = '768px'
    root = createRoot(host)
    root.render(<SessionLocalizationProvider><VoiceChatComposer createVoiceAccess={() => ({
      connect: async () => { throw new VoiceAccessError(code) }, dispose: disposed,
    })} onSubmit={vi.fn()} /></SessionLocalizationProvider>)
    await until('microphone control', () => !!host!.querySelector('[data-voice-microphone]'))
    host.querySelector<HTMLButtonElement>('[data-voice-microphone]')!.click()
    const notice = () => persistentNotices.read().find(item => item.key === 'voice-input')
    await until('voice notice', () => !!notice())
    expect(noticeText(notice()?.title)).toBe('积分已用完，充值后继续')
    expect(noticeText(notice()?.action?.label)).toBe('充值')
    notice()?.action?.onClick()
    expect(openSettings).toHaveBeenCalledOnce()
    expect(disposed).toHaveBeenCalledOnce()
  } finally {
    window.removeEventListener(UI_EVENTS.openSettings, openSettings)
  }
})
