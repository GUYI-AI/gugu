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
function render(voice?: ComposerVoice, mobile = false) {
  host ??= document.body.appendChild(document.createElement('div'))
  host.style.width = mobile ? '400px' : '768px'
  root ??= createRoot(host)
  root.render(<SessionLocalizationProvider><ChatComposer mobile={mobile} voice={voice} editorApiRef={ref} onSubmit={vi.fn()} /></SessionLocalizationProvider>)
}
afterEach(() => { root?.unmount(); host?.remove(); root = undefined; host = undefined })
it('keeps provisional text out of serialization, appends after user edits and restores the original rich draft on cancel', async () => {
  render(); await until('editor ready', () => !!ref.current)
  ref.current!.setText('原有草稿。')
  ref.current!.insertMention({ id: 'member', label: 'member', name: '成员', kind: 'custom' })
  const before = ref.current!.getText()
  const dictation = ref.current!.beginDictation()!
  dictation.partial('正在识别')
  expect(ref.current!.getText()).toBe(before)
  const partial = host!.querySelector<HTMLElement>('.gugu-dictation-partial')!
  expect(partial.contentEditable).toBe('false')
  dictation.append('第一句。')
  const input = host!.querySelector<HTMLElement>('[contenteditable="true"]')!
  await userEvent.click(input)
  await userEvent.keyboard('{Home}改过')
  const edited = ref.current!.getText()
  dictation.partial('暂定'); dictation.append('第二句。')
  expect(ref.current!.getText()).toBe(edited + '第二句。')
  dictation.restore()
  expect(ref.current!.getText()).toBe(before)
  expect(host!.querySelector('[data-mention-id="member"]')).not.toBeNull()
  expect(host!.querySelector('.gugu-dictation-partial')).toBeNull()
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
