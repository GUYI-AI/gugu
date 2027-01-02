import '@/styles/tokens.css'
import '@/mobile/phone-shell.css'
import '@/mobile/phone-look.css'
import '@renderer/index.css'
import { act, createRef } from 'react'
import { expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { ChatComposer, type PromptEditorRef } from '@gugu/session-ui/react/components'
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider'
import { createReactHarness } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'

it.each([false, true])('swaps the composer call action with Send without dialing while typing (phone=%s)', async mobile => {
  const harness = createReactHarness()
  const editor = createRef<PromptEditorRef>()
  const start = vi.fn(), send = vi.fn()
  const call = { label: 'Call agent', disabled: false, start }
  const show = (mode: 'empty' | 'file' | 'busy' | 'unavailable' | 'create') => harness.render(
    <SessionLocalizationProvider>
      <ChatComposer mobile={mobile} compactDesktop={!mobile} phoneInlineTools={mobile && <span />}
        editorApiRef={editor} onSubmit={send} onStop={vi.fn()} isWorking={mode === 'busy'}
        allowEmptySubmit={mode === 'create'} voiceCall={mode === 'unavailable' ? null : call}
        attachments={mode === 'file' ? [{ id: 'x', kind: 'image', name: 'photo.png', state: 'error' }] : []} />
    </SessionLocalizationProvider>)
  const action = () => harness.container.querySelector<HTMLElement>('[data-composer-action]')?.dataset.composerAction
  try {
    await show('empty')
    expect(action()).toBe('call')
    const button = page.getByRole('button', { name: 'Call agent' })
    const box = button.element().getBoundingClientRect()
    await act(async () => editor.current!.setText('hello'))
    await until('typing shows send', () => action() === 'send')
    const arrow = harness.container.querySelector<HTMLElement>('[data-composer-action=send]')!.getBoundingClientRect()
    expect([arrow.width, arrow.height]).toEqual([box.width, box.height])
    await act(async () => editor.current!.clear())
    await until('clearing restores call', () => action() === 'call')
    expect(start).not.toHaveBeenCalled()
    await button.click()
    expect(start).toHaveBeenCalledOnce()
    expect(send).not.toHaveBeenCalled()
    await show('file')
    expect(action()).toBe('send')
    await show('busy')
    expect(action()).toBe('stop')
    await show('unavailable')
    expect(action()).toBe('send')
    await show('create')
    expect(action()).toBe('send')
  } finally {
    harness.cleanup()
  }
})
