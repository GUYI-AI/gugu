import { createRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { until } from '../../../../../../../tests/support/awaitCondition'
import { ChatComposer, type PromptEditorRef, type ComposerVoice } from '@gugu/session-ui/react/components'
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider'
import '@gugu/session-ui/styles/global'
import '@gugu/session-ui/theme/theme.css'
import '@gugu/session-ui/theme/semantic.css'
import '@gugu/session-ui/styles/base.css'
import '@/styles/tokens.css'

let root: Root | undefined, host: HTMLDivElement | undefined
const ref = createRef<PromptEditorRef>()
function render(voice?: ComposerVoice, mobile = false, inFlowChat = false) {
  host ??= document.body.appendChild(document.createElement('div'))
  host.style.width = mobile ? '400px' : '768px'
  root ??= createRoot(host)
  root.render(<SessionLocalizationProvider><ChatComposer mobile={mobile} voice={voice} phoneChatActions={inFlowChat ? () => <div data-phone-composer-controls="">表情附件</div> : undefined} editorApiRef={ref} onSubmit={vi.fn()} /></SessionLocalizationProvider>)
}
afterEach(() => { root?.unmount(); host?.remove(); root = undefined; host = undefined })
it('keeps provisional text out of serialization, appends after user edits and restores the original rich draft on cancel', async () => {
  render(); await until('editor ready', () => !!ref.current)
  ref.current!.setText('原有草稿。')
  ref.current!.insertMention({ id: 'member', label: 'member', name: '成员', kind: 'custom' })
  const before = ref.current!.getText()
  const dictation = ref.current!.beginDictation()!
  dictation.partial(['正在识别'])
  expect(ref.current!.getText()).toBe(before)
  const partial = host!.querySelector<HTMLElement>('.gugu-dictation-partial')!
  expect(partial.contentEditable).toBe('false')
  dictation.append(['第一句。'])
  const input = host!.querySelector<HTMLElement>('[contenteditable="true"]')!
  await userEvent.click(input)
  await userEvent.keyboard('{Home}改过')
  const edited = ref.current!.getText()
  dictation.partial(['暂定']); dictation.append(['第二句。'])
  expect(ref.current!.getText()).toBe(edited + '第二句。')
  dictation.restore()
  expect(ref.current!.getText()).toBe(before)
  expect(host!.querySelector('[data-mention-id="member"]')).not.toBeNull()
  expect(host!.querySelector('.gugu-dictation-partial')).toBeNull()
})
it('hides the placeholder while an empty composer shows provisional words', async () => {
  render(); await until('editor ready', () => !!ref.current)
  const placeholder = () => host!.querySelector('[data-slot="prompt-editor-placeholder"]')
  await until('placeholder shown', () => !!placeholder())
  const dictation = ref.current!.beginDictation()!
  dictation.partial(['正在识别'])
  await until('placeholder hidden', () => !placeholder())
  dictation.partial([])
  await until('placeholder back', () => !!placeholder())
})
it.each([false, true])('uses one recording row with cancel/stop/send and no banner (phone=%s)', async mobile => {
  const voice = { recording: true, busy: false, denied: false, offline: true, levels: [0, .5, 1], start: vi.fn(), cancel: vi.fn(), stop: vi.fn(), send: vi.fn() }
  render(voice, mobile); await until('recording row', () => !!host!.querySelector('[data-slot="composer-voice-row"]'))
  const buttons = host!.querySelectorAll<HTMLButtonElement>('[data-slot="composer-voice-row"] button')
  expect(buttons).toHaveLength(3)
  expect(host!.querySelector('[data-slot="composer-toolbar"]')).toBeNull()
  expect(host!.querySelector('[role="alert"]')).toBeNull()
  expect(host!.querySelector('[data-slot="voice-offline"]')?.textContent).toBeTruthy()
  buttons[0].click(); buttons[1].click(); buttons[2].click()
  expect(voice.cancel).toHaveBeenCalledOnce(); expect(voice.stop).toHaveBeenCalledOnce(); expect(voice.send).toHaveBeenCalledOnce()
})
// Design 12-03 (voice input): the wave fills × to ■ from the first frame — what is not yet heard is a faint dot — and ■
// is a bordered circle with a small solid square in it, in the body text colour.
it.each([false, true])('fills the wave between cancel and stop, and stop is a bordered circle with a solid square (phone=%s)', async mobile => {
  const voice = { recording: true, busy: false, denied: false, offline: false, levels: [0, .5, 1], start: vi.fn(), cancel: vi.fn(), stop: vi.fn(), send: vi.fn() }
  render(voice, mobile); await until('wave drawn', () => (host!.querySelectorAll('[data-slot="voice-waveform"] i').length) > 3)
  const [cancel, stop] = host!.querySelectorAll<HTMLButtonElement>('[data-slot="composer-voice-row"] button')
  const wave = host!.querySelector<HTMLElement>('[data-slot="voice-waveform"]')!
  const bars = [...wave.querySelectorAll<HTMLElement>('i')], box = (element: Element) => element.getBoundingClientRect()
  expect(box(wave).left - box(cancel).right).toBeLessThanOrEqual(8)
  expect(box(stop).left - box(wave).right).toBeLessThanOrEqual(8)
  expect(box(bars[0]).left).toBeLessThanOrEqual(box(wave).left + 2)
  expect(box(bars.at(-1)!).right).toBeCloseTo(box(wave).right, 0)
  expect(bars.slice(-2).map(bar => bar.style.height)).toEqual(['11px', '22px'])
  expect(getComputedStyle(bars[0]).opacity).toBe('0.35')
  const ring = getComputedStyle(stop), glyph = stop.querySelector<HTMLElement>('[data-slot="voice-stop-glyph"]')!
  expect([ring.borderTopWidth, box(stop).width === box(stop).height, ring.borderTopLeftRadius]).toEqual(['1px', true, '50%'])
  expect(stop.querySelector('svg')).toBeNull()
  expect([box(glyph).width, box(glyph).height]).toEqual(mobile ? [8, 8] : [6, 6])
  const text = stop.appendChild(document.createElement('span')); text.style.color = 'var(--fg)'
  expect(getComputedStyle(glyph).backgroundColor).toBe(getComputedStyle(text).color)
  text.remove()
})

it('keeps the phone chat draft tools visible while listening and stops with the same microphone', async () => {
  const voice = { recording: true, phase: 'live' as const, busy: false, denied: false, offline: false, levels: [.5],
    start: vi.fn(), cancel: vi.fn(), stop: vi.fn(), send: vi.fn() }
  render(voice, true, true)
  await until('phone chat mic stays in its toolbar', () => !!host!.querySelector('[data-voice-microphone][data-listening]'))
  const button = host!.querySelector<HTMLButtonElement>('[data-voice-microphone]')!
  expect(host!.querySelector('[data-slot="composer-voice-row"]')).toBeNull()
  const controls = host!.querySelector('[data-phone-composer-controls]')!
  expect(controls.textContent).toBe('表情附件')
  expect(controls.closest('[data-slot="composer-bar"]')).toBeNull()
  button.click()
  expect(voice.stop).toHaveBeenCalledOnce()
  expect(voice.start).not.toHaveBeenCalled()
})
