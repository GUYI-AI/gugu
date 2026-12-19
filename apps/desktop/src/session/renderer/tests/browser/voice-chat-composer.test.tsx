import { createRef, useState } from 'react'
import { page } from 'vitest/browser'
import { Plus } from '@/lib/icons'
import { PhoneComposerExpressionButton } from '@/components/chat/PhoneComposerExpressions'
import { ComposerToolbarButton } from '@/components/chat/ComposerAttachButton'
import type { PromptEditorRef } from '@gugu/session-ui/react/components'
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
import type { SegmentTranscriber } from '@/lib/voice/segment-transcription'
import '@gugu/session-ui/styles/global'
import '@gugu/session-ui/theme/theme.css'
import '@gugu/session-ui/theme/semantic.css'
import '@gugu/session-ui/styles/base.css'
import '@/styles/tokens.css'
import '@renderer/index.css'
import '@/mobile/phone-shell.css'
import '@/mobile/phone-look.css'

const capture = vi.hoisted(() => ({ audio: null as null | ((pcm: Uint8Array, level: number) => void), failed: undefined as undefined | (() => void), stop: vi.fn() }))
const transcribe = vi.hoisted(() => vi.fn<SegmentTranscriber['transcribe']>(() => new Promise(() => {})))
vi.mock('@/lib/voice/segment-transcription', async original => ({
  ...await original<typeof import('@/lib/voice/segment-transcription')>(), segmentTranscriber: () => ({ open: async () => {}, transcribe }),
}))
vi.mock('@/lib/voice/microphone', () => ({ captureMicrophone: async (_signal: AbortSignal, audio: typeof capture.audio, failed?: () => void) => {
  capture.audio = audio; capture.failed = failed
  return { stop: capture.stop }
} }))
let root: Root | undefined, host: HTMLDivElement | undefined
/** 0.3 s at speech level. Quiet alone is never transcribed (`realtime-transcription`), so a spoken frame is not zeros. */
const speech = () => new Uint8Array(14400).fill(0x22)
class FakeSocket implements VoiceSocket {
  readyState = 1
  onopen: ((event: Event) => void) | null = null
  onmessage: ((event: MessageEvent) => void) | null = null
  onclose: ((event: CloseEvent) => void) | null = null
  sent: string[] = []
  constructor(private readonly autoCommit = true) {}
  send(raw: string) {
    const event = JSON.parse(raw); this.sent.push(event.type)
    if (event.type === 'session.update') queueMicrotask(() => this.event('session.updated'))
    if (this.autoCommit && event.type === 'input_audio_buffer.commit') queueMicrotask(() => {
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
it('voice Send waits for the file of the tail and uses the host callback from the finalized draft render', async () => {
  transcribe.mockResolvedValueOnce('最后一句。')
  const sent = vi.fn(), socket = new FakeSocket(), dispose = vi.fn()
  mountDraftHost(socket, dispose, sent)
  await until('microphone control', () => !!host!.querySelector('[data-voice-microphone]'))
  host!.querySelector<HTMLButtonElement>('[data-voice-microphone]')!.click()
  await until('capturing', () => !!capture.audio)
  capture.audio!(speech(), .5)
  host!.querySelector<HTMLButtonElement>('[data-slot="composer-voice-row"] button:last-child')!.click()
  await until('final voice message sent', () => sent.mock.calls.length === 1)
  expect(sent).toHaveBeenCalledExactlyOnceWith('最后一句。')
  expect(capture.stop).toHaveBeenCalledOnce(); expect(dispose).toHaveBeenCalledOnce()
  expect(socket.sent).toContain('input_audio_buffer.commit')
})
it.each(['stop', 'send'])('goes on with the live text when the file hangs, and never lets the late file change the draft or a message (%s)', async action => {
  let late!: (text: string) => void
  transcribe.mockImplementationOnce(() => new Promise(resolve => { late = resolve }))
  const sent = vi.fn(), socket = new FakeSocket(), dispose = vi.fn()
  mountDraftHost(socket, dispose, sent)
  await until('microphone control', () => !!host!.querySelector('[data-voice-microphone]'))
  host!.querySelector<HTMLButtonElement>('[data-voice-microphone]')!.click()
  await until('capturing', () => !!capture.audio && socket.sent.includes('session.update'))
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    capture.audio!(speech(), .5)
    const row = host!.querySelector('[data-slot="composer-voice-row"]')!
    if (action === 'send') row.querySelector<HTMLButtonElement>('button:last-child')!.click()
    else row.querySelector('[data-slot="voice-stop-glyph"]')!.closest('button')!.click()
    await until('segment uploaded and live text complete', () => transcribe.mock.calls.length === 1 && host!.textContent!.includes('最后一句'))
    await vi.advanceTimersByTimeAsync(2999)
    expect(dispose).not.toHaveBeenCalled(); expect(sent).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
  } finally { vi.useRealTimers() }
  await until('recording finished', () => dispose.mock.calls.length === 1)
  const editable = () => host!.querySelector('[contenteditable]') as HTMLElement & { editor: { getText(): string; commands: { setContent(text: string): void } } }
  if (action === 'send') {
    await until('live text sent', () => sent.mock.calls.length === 1)
    expect(sent).toHaveBeenCalledExactlyOnceWith('最后一句')
    editable().editor.commands.setContent('下一条')
  }
  const draft = action === 'send' ? '下一条' : '最后一句'
  await until('the draft', () => editable().editor.getText() === draft)
  expect(transcribe.mock.calls[0][2].aborted).toBe(true)
  late('迟到的定稿')
  await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame)
  expect(editable().editor.getText()).toBe(draft)
  expect(sent).toHaveBeenCalledTimes(action === 'send' ? 1 : 0)
})
it('stops at 30 minutes and leaves the words editable without sending', async () => {
  transcribe.mockResolvedValueOnce('保留')
  const sent = vi.fn(), socket = new FakeSocket(false)
  mountDraftHost(socket, vi.fn(), sent)
  await until('microphone control', () => !!host!.querySelector('[data-voice-microphone]'))
  host!.querySelector<HTMLButtonElement>('[data-voice-microphone]')!.click()
  await until('capture started', () => !!capture.audio && socket.sent.includes('session.update'))
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    capture.audio!(speech(), .5)
    socket.event('conversation.item.input_audio_transcription.delta', { item_id: 'limit', content_index: 0, delta: '保留' })
    await vi.advanceTimersByTimeAsync(30 * 60 * 1000 - 1)
    expect(capture.stop).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(capture.stop).toHaveBeenCalledOnce()
    socket.event('input_audio_buffer.committed', { item_id: 'limit' })
    socket.event('conversation.item.input_audio_transcription.completed', { item_id: 'limit', content_index: 0, transcript: '保留' })
  } finally { vi.useRealTimers() }
  const draft = () => host!.querySelector<HTMLElement>('[contenteditable]')
  await until('editable transcript', () => !!draft()?.isContentEditable && draft()?.textContent === '保留')
  expect(sent).not.toHaveBeenCalled()
})

async function sendInterruptedRecording() {
  const sent = vi.fn(), socket = new FakeSocket(false), dispose = vi.fn()
  mountDraftHost(socket, dispose, sent)
  await until('microphone ready', () => !!host!.querySelector('[data-voice-microphone]'))
  host!.querySelector<HTMLButtonElement>('[data-voice-microphone]')!.click()
  await until('capturing', () => !!capture.audio && socket.sent.includes('session.update'))
  capture.audio!(speech(), .5)
  socket.event('conversation.item.input_audio_transcription.delta', { item_id: 'lost', content_index: 0, delta: '半句' })
  socket.onclose?.(new CloseEvent('close', { code: 1006 }))
  const button = host!.querySelector<HTMLButtonElement>('[data-slot="composer-voice-row"] button:last-child')!
  button.click()
  button.click()
  await until('waiting for the file', () => transcribe.mock.calls.length > 0)
  return { sent, dispose }
}
it('shows progress while waiting for the file and sends only one complete message after a double tap', async () => {
  let resolve!: (text: string) => void
  transcribe.mockImplementationOnce(() => new Promise(done => { resolve = done }))
  const { sent } = await sendInterruptedRecording()
  await until('pending Send', () => !!host!.querySelector('button[aria-busy="true"]:disabled'))
  expect(host!.querySelector('.gugu-dictation-partial')?.textContent).toBe('半句')
  expect(sent).not.toHaveBeenCalled()
  resolve('一整句')
  await until('full draft sent', () => sent.mock.calls.length === 1)
  expect(sent).toHaveBeenCalledExactlyOnceWith('一整句')
})
it.each([
  { mobile: false, action: 'accept' }, { mobile: true, action: 'edit' },
  { mobile: true, action: 'send' }, { mobile: false, action: 'edit' },
  { mobile: true, action: 'accept' }, { mobile: false, action: 'send' },
  { mobile: false, action: 'live' }, { mobile: true, action: 'live' },
  { mobile: false, action: 'outside' }, { mobile: true, action: 'outside' },
  { mobile: false, action: 'stall' }, { mobile: true, action: 'stall' },
])('Stop leaves the draft editable and sendable while the file is pending (phone=$mobile, $action)', async ({ mobile, action }) => {
  await page.viewport(mobile ? 390 : 1024, 844)
  const socket = new FakeSocket(false), sent = vi.fn(), dispose = vi.fn()
  const editor = createRef<PromptEditorRef>()
  let complete!: (text: string) => void, fail!: (error: Error) => void
  transcribe.mockImplementationOnce(() => new Promise((resolve, reject) => { complete = resolve; fail = reject }))
  host = document.body.appendChild(document.createElement('div'))
  if (mobile) host.setAttribute('data-phone-shell', '')
  host.style.cssText = 'position:fixed;inset:auto 12px 8px;'
  root = createRoot(host)
  root.render(<SessionLocalizationProvider><VoiceChatComposer mobile={mobile} editorApiRef={editor}
    phoneChatActions={mobile ? () => <PhoneComposerExpressionButton open={false} disabled={false} onClick={() => {}} /> : undefined}
    createVoiceAccess={() => ({ connect: async () => ({ socket, model: 'gpt-live-transcribe', release: vi.fn() }), dispose })}
    onSubmit={sent} /></SessionLocalizationProvider>)
  const mic = () => host!.querySelector<HTMLButtonElement>('[data-voice-microphone]')!
  const send = () => host!.querySelector<HTMLButtonElement>('button[aria-label="Send message"]:enabled, button[aria-label="发送消息"]:enabled')
  await until('composer mounted', () => !!editor.current && !!mic())
  const editable = host.querySelector('[contenteditable]') as HTMLElement & { editor: { commands: { insertContentAt(range: { from: number; to: number }, text: string): void } } }
  const focus = vi.fn()
  editable.addEventListener('focus', focus)
  await page.elementLocator(mic()).click()
  await until('live capture', () => !!capture.audio && socket.sent.includes('session.update'))
  capture.audio!(speech(), .5)
  socket.event('conversation.item.input_audio_transcription.delta', { item_id: 'lost', content_index: 0, delta: '半句' })
  if (action === 'stall') capture.audio!(new Uint8Array(3 * 48000).fill(0x22), .5)
  else if (action !== 'live') socket.onclose?.(new CloseEvent('close', { code: 1006 }))
  const stop = mobile ? mic() : host.querySelector('[data-slot="voice-stop-glyph"]')!.closest('button')!
  let start = 0
  stop.addEventListener('pointerdown', () => { start = performance.now() }, { once: true })
  await page.elementLocator(stop).click()
  await until('usable text while the final response is withheld', () =>
    editor.current?.getText() === '半句' && !!send() && editable.isContentEditable)
  expect(start).toBeGreaterThan(0)
  const timing = performance.measure(`voice-stop-to-editable/${mobile ? 'phone' : 'desktop'}/${action}`, { start })
  expect(timing.duration).toBeLessThan(1500)
  expect(focus).not.toHaveBeenCalled()
  if (action === 'live' || action === 'stall') {
    await until('live commit requested', () => socket.sent.includes('input_audio_buffer.commit'))
    socket.event('input_audio_buffer.committed', { item_id: 'lost' })
    socket.event('conversation.item.input_audio_transcription.completed', { item_id: 'lost', content_index: 0,
      transcript: action === 'live' ? '完整句' : '半句' })
  }
  await until('segment uploaded', () => transcribe.mock.calls.length === 1)
  if (action === 'outside') {
    editable.editor.commands.insertContentAt({ from: 3, to: 3 }, '后')
    editable.editor.commands.insertContentAt({ from: 1, to: 1 }, '前')
  }
  if (action === 'edit') editable.editor.commands.insertContentAt({ from: 1, to: 3 }, '手写')
  if (action === 'send') {
    await page.elementLocator(send()!).click()
    await until('preview sent', () => sent.mock.calls.length === 1)
    expect(sent.mock.calls[0][0]).toBe('半句')
    expect(transcribe.mock.calls[0][2].aborted).toBe(true)
  }
  if (action === 'live') fail(new Error('offline'))
  else complete('完整句')
  await until('capture released', () => dispose.mock.calls.length === 1)
  const expected = new Map([['send', ''], ['edit', '手写'], ['outside', '前完整句后']])
  expect(editor.current?.getText()).toBe(expected.get(action) ?? '完整句')
  expect(sent).toHaveBeenCalledTimes(action === 'send' ? 1 : 0)
})
it('keeps a late final out of the next message after an edited segment was sent', async () => {
  let late!: (text: string) => void
  transcribe.mockImplementationOnce(() => new Promise(resolve => { late = resolve }))
  const sent = vi.fn(), socket = new FakeSocket(false), dispose = vi.fn()
  mountDraftHost(socket, dispose, sent)
  await until('microphone ready', () => !!host!.querySelector('[data-voice-microphone]'))
  host!.querySelector<HTMLButtonElement>('[data-voice-microphone]')!.click()
  await until('capturing', () => !!capture.audio && socket.sent.includes('session.update'))
  capture.audio!(speech(), .5)
  socket.event('conversation.item.input_audio_transcription.delta', { item_id: 'sent', content_index: 0, delta: '前面半句' })
  host!.querySelector('[data-slot="voice-stop-glyph"]')!.closest('button')!.click()
  const editable = host!.querySelector('[contenteditable]') as HTMLElement & { editor: { getText(): string; commands: {
    insertContentAt(range: { from: number; to: number }, text: string): void; setContent(text: string): void } } }
  await until('the preview is the draft', () => editable.editor.getText() === '前面半句' && transcribe.mock.calls.length === 1)
  editable.editor.commands.insertContentAt({ from: 1, to: 2 }, '后')
  const send = () => host!.querySelector<HTMLButtonElement>('button[aria-label="Send message"]:enabled, button[aria-label="发送消息"]:enabled')
  await until('Send enabled', () => !!send())
  send()!.click()
  await until('the edited draft sent', () => sent.mock.calls.length === 1)
  expect(sent).toHaveBeenCalledExactlyOnceWith('后面半句')
  expect(dispose).toHaveBeenCalledOnce()
  editable.editor.commands.setContent('下一条')
  late('前面半句，还有后面的话')
  socket.event('input_audio_buffer.committed', { item_id: 'sent' })
  socket.event('conversation.item.input_audio_transcription.completed', { item_id: 'sent', content_index: 0, transcript: '前面半句，还有后面的话' })
  await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame)
  expect(editable.editor.getText()).toBe('下一条')
})
it('cancels a pending upload and preserves the visible draft when the document is hidden', async () => {
  let late!: (text: string) => void
  transcribe.mockImplementationOnce(() => new Promise(done => { late = done }))
  const { sent, dispose } = await sendInterruptedRecording()
  const signal = transcribe.mock.calls[0][2]
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  try {
    document.dispatchEvent(new Event('visibilitychange'))
    expect(signal.aborted).toBe(true)
    late('迟到的整稿')
    await until('preserved draft', () => host!.querySelector('[contenteditable]')?.textContent === '半句')
    expect(dispose).toHaveBeenCalledOnce()
    expect(sent).not.toHaveBeenCalled()
  } finally { hidden.mockRestore() }
})
it.each(['retry', 'send', 'leave'])('keeps incomplete text without automatically sending it (%s)', async action => {
  transcribe.mockRejectedValueOnce(new Error('offline')).mockRejectedValueOnce(new Error('offline'))
  const { sent, dispose } = await sendInterruptedRecording()
  const notice = () => persistentNotices.read().find(item => item.key === 'voice-input')
  await until('incomplete draft and retry action', () => !!notice()?.action && host!.querySelector('[contenteditable]')?.textContent === '半句')
  const retry = notice()!.action!.onClick
  expect(sent).not.toHaveBeenCalled()
  if (action === 'retry') {
    transcribe.mockResolvedValueOnce('补全')
    retry()
    await until('preview replaced', () => host!.querySelector('[contenteditable]')?.textContent === '补全')
    expect(sent).not.toHaveBeenCalled()
  } else if (action === 'send') {
    const send = () => host!.querySelector<HTMLButtonElement>('button[aria-label="Send message"]:enabled, button[aria-label="发送消息"]:enabled')
    await until('explicit Send enabled', () => !!send())
    send()!.click()
    await until('visible draft sent once', () => sent.mock.calls.length === 1)
    expect(sent).toHaveBeenCalledExactlyOnceWith('半句')
  } else {
    root!.unmount()
    root = undefined
    retry()
    expect(transcribe).toHaveBeenCalledTimes(2)
  }
  expect(dispose).toHaveBeenCalledOnce()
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

it.each([
  { width: 347, theme: 'light' }, { width: 347, theme: 'dark' },
  { width: 390, theme: 'light' }, { width: 390, theme: 'dark' },
])('renders actual streaming dictation in the phone composer at $width px ($theme)', async ({ width, theme }) => {
  await page.viewport(width, 844)
  transcribe.mockResolvedValueOnce('定稿字')
  const socket = new FakeSocket(false)
  const editor = createRef<PromptEditorRef>()
  host = document.body.appendChild(document.createElement('div'))
  host.setAttribute('data-theme', theme)
  host.setAttribute('data-phone-shell', '')
  host.style.cssText = 'position:fixed;inset:auto 12px 8px;'
  root = createRoot(host)
  root.render(<SessionLocalizationProvider><VoiceChatComposer
    mobile editorApiRef={editor} onSubmit={vi.fn()}
    createVoiceAccess={() => ({ connect: async () => ({ socket, model: 'gpt-live-transcribe', release: vi.fn() }), dispose: vi.fn() })}
    phoneChatActions={() => <>
      <PhoneComposerExpressionButton open={false} disabled={false} onClick={() => {}} />
      <ComposerToolbarButton aria-label="Add" data-phone-attachment=""><Plus /></ComposerToolbarButton>
    </>} />
  </SessionLocalizationProvider>)
  await until('phone editor and its actual tool row', () => !!editor.current && !!host!.querySelector('[data-voice-microphone]'))
  editor.current!.setText('左边右边')
  const editable = host.querySelector('[contenteditable]') as HTMLElement & { editor: { commands: { setTextSelection: (pos: number) => void } } }
  editable.focus()
  editable.editor.commands.setTextSelection(3)
  await until('the cursor is in the middle', () => document.getSelection()?.anchorOffset === 2)
  const mic = host.querySelector<HTMLButtonElement>('[data-voice-microphone]')!
  await page.elementLocator(mic).click()
  await until('the audio gateway is ready', () => !!capture.audio && socket.sent.includes('session.update'))
  capture.audio!(new Uint8Array(72000).fill(0x22), .7)
  capture.audio!(new Uint8Array(14400), 0)
  await until('audio is streaming', () => socket.sent.includes('input_audio_buffer.append'))
  expect(socket.sent).not.toContain('input_audio_buffer.commit')
  socket.event('conversation.item.input_audio_transcription.delta', { item_id: 'segment', content_index: 0, delta: '临时字' })
  await until('the real composer paints the provisional text', () => host!.querySelector('.gugu-dictation-partial')?.textContent === '临时字')
  expect(editable.textContent).toBe('左边临时字右边')
  expect(editor.current!.getText()).toBe('左边右边')
  expect(mic.hasAttribute('data-listening')).toBe(true)
  await Promise.all(mic.getAnimations().map(animation => animation.finished))
  const swatch = host.appendChild(document.createElement('span'))
  swatch.style.color = 'var(--live)'
  expect(getComputedStyle(mic).color).toBe(getComputedStyle(swatch).color)
  swatch.style.color = 'var(--faint-fg)'
  expect(getComputedStyle(host.querySelector('.gugu-dictation-partial')!).color).toBe(getComputedStyle(swatch).color)
  swatch.remove()
  if (import.meta.env.VITE_PHONE_CHAT_ACTIONS_CAPTURE) {
    await page.screenshot({ path: `__screenshots__/phone-chat-actions/d2-voice-composer/${width}-${theme}-voice.png`, animations: 'disabled' })
  }
  editable.editor.commands.setTextSelection(1)
  await page.elementLocator(mic).click()
  await until('stop commits the stream', () => socket.sent.includes('input_audio_buffer.commit'))
  await until('normalized final lands at the same location', () => editor.current!.getText() === '左边定稿字右边')
  expect(host.querySelector('.gugu-dictation-partial')).toBeNull()
  await until('same mic stops listening', () => !mic.hasAttribute('data-listening'))
})

it.each([
  { mobile: true, lines: 3, phrases: 30 }, { mobile: false, lines: 7, phrases: 60 },
])('keeps the newest dictated words in view until the user scrolls away (phone=$mobile)', async ({ mobile, lines, phrases }) => {
  await page.viewport(mobile ? 390 : 1024, 844)
  let complete!: (text: string) => void
  transcribe.mockImplementationOnce(() => new Promise(resolve => { complete = resolve }))
  const socket = new FakeSocket(false), editor = createRef<PromptEditorRef>()
  host = document.body.appendChild(document.createElement('div'))
  if (mobile) host.setAttribute('data-phone-shell', '')
  host.style.cssText = 'position:fixed;inset:auto 12px 8px;'
  root = createRoot(host)
  root.render(<SessionLocalizationProvider><VoiceChatComposer mobile={mobile} editorApiRef={editor} onSubmit={vi.fn()}
    phoneChatActions={mobile ? () => <PhoneComposerExpressionButton open={false} disabled={false} onClick={() => {}} /> : undefined}
    createVoiceAccess={() => ({ connect: async () => ({ socket, model: 'gpt-live-transcribe', release: vi.fn() }), dispose: vi.fn() })} /></SessionLocalizationProvider>)
  const mic = () => host!.querySelector<HTMLButtonElement>('[data-voice-microphone]')!
  await until('composer mounted', () => !!editor.current && !!mic())
  await page.elementLocator(mic()).click()
  await until('live capture', () => !!capture.audio && socket.sent.includes('session.update'))
  capture.audio!(speech(), .5)
  const box = host.querySelector<HTMLElement>('[data-slot="composer-input"]')!
  let said = ''
  const say = async (text: string) => {
    said += text
    socket.event('conversation.item.input_audio_transcription.delta', { item_id: 'long', content_index: 0, delta: text })
    await until('words painted', () => host!.querySelector('.gugu-dictation-partial')?.textContent === said)
    await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame)
  }
  /** How far the last line reaches past the visible part of the box. */
  const below = () => {
    const range = document.createRange(); range.selectNodeContents(host!.querySelector('[contenteditable]')!)
    return [...range.getClientRects()].at(-1)!.bottom - (box.getBoundingClientRect().top + box.clientTop + box.clientHeight)
  }
  const words = '录音的时候一直能看到刚刚说的话，'
  for (let spoken = 0; spoken < phrases; spoken++) { await say(words); expect(below()).toBeLessThan(1) }
  expect(box.scrollHeight).toBeGreaterThan(box.clientHeight * 2)
  expect(Math.round(box.clientHeight / parseFloat(getComputedStyle(box.querySelector('[contenteditable]')!).lineHeight))).toBe(lines)

  box.scrollTop = 10
  await say(words); await say(words)
  expect(box.scrollTop).toBe(10)

  box.scrollTop = box.scrollHeight
  for (let spoken = 0; spoken < 4; spoken++) { await say(words); expect(below()).toBeLessThan(1) }

  // Stop turns the words into the draft and the final replaces them. Neither moves what the user is reading.
  box.scrollTop = 10
  const stop = mobile ? mic() : host.querySelector('[data-slot="voice-stop-glyph"]')!.closest('button')!
  await page.elementLocator(stop).click()
  await until('the commit', () => socket.sent.includes('input_audio_buffer.commit') && editor.current?.getText() === said)
  expect(box.scrollTop).toBe(10)
  complete(said + '完。')
  await until('the final', () => editor.current?.getText() === said + '完。')
  await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame)
  expect(box.scrollTop).toBe(10)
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

it.each([false, true])('dictates with the file endpoint alone where the service has no live model (phone=%s)', async mobile => {
  const editor = createRef<PromptEditorRef>()
  transcribe.mockResolvedValueOnce('第一段。').mockResolvedValueOnce('第二段。')
  host = document.body.appendChild(document.createElement('div')); host.style.width = mobile ? '390px' : '768px'
  root = createRoot(host)
  root.render(<SessionLocalizationProvider><VoiceChatComposer mobile={mobile} editorApiRef={editor} onSubmit={vi.fn()} createVoiceAccess={() => ({
    connect: async () => { throw new VoiceAccessError('model_unavailable') }, dispose: vi.fn(),
  })} /></SessionLocalizationProvider>)
  await until('microphone control', () => !!host!.querySelector('[data-voice-microphone]'))
  host.querySelector<HTMLButtonElement>('[data-voice-microphone]')!.click()
  await until('capturing', () => !!capture.audio)
  capture.audio!(new Uint8Array(6 * 48000).fill(0x22), .5); capture.audio!(new Uint8Array(9600), 0)
  await until('first segment while recording', () => host!.querySelector('.gugu-dictation-partial')?.textContent === '第一段。')
  expect(host.querySelector('[data-slot="voice-offline"]')).toBeNull()
  capture.audio!(speech(), .5)
  host.querySelector('[data-slot="voice-stop-glyph"]')!.closest('button')!.click()
  await until('whole text in the draft', () => editor.current!.getText() === '第一段。第二段。')
  expect(persistentNotices.read().filter(({ key }) => key === 'voice-input')).toEqual([])
})

it('inserts the desktop transcript in the middle of a draft without moving it to the end', async () => {
  transcribe.mockResolvedValueOnce('最后一句')
  const socket = new FakeSocket()
  const editor = createRef<PromptEditorRef>()
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  root.render(<SessionLocalizationProvider><VoiceChatComposer editorApiRef={editor} onSubmit={vi.fn()}
    createVoiceAccess={() => ({ connect: async () => ({ socket, model: 'gpt-live-transcribe', release: vi.fn() }), dispose: vi.fn() })} />
  </SessionLocalizationProvider>)
  await until('desktop editor', () => !!editor.current && !!host!.querySelector('[data-voice-microphone]'))
  editor.current!.setText('左右')
  const editable = host.querySelector('[contenteditable]') as HTMLElement & { editor: { commands: { setTextSelection: (pos: number) => void } } }
  editable.focus()
  editable.editor.commands.setTextSelection(2)
  await page.elementLocator(host.querySelector<HTMLButtonElement>('[data-voice-microphone]')!).click()
  await until('capturing', () => !!capture.audio)
  capture.audio!(speech(), .5)
  await page.elementLocator(host.querySelector<HTMLButtonElement>('[data-slot="voice-stop-glyph"]')!.closest('button')!).click()
  await until('final transcript', () => !!editor.current?.getText().includes('最后一句'))
  expect(editor.current!.getText()).toBe('左最后一句右')
})
