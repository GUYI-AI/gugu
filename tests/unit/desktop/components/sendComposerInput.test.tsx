// @vitest-environment jsdom
import { act, useState } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { ChatComposer, MessageProvider, type ComposerAttachment, type PromptEditorRef } from '@gugu/session-ui/react/components'
import { sendComposerInput } from '@/session/renderer/features/sessions/acp/send-composer-input'

const picture: ComposerAttachment = { id: 'picture', name: 'test.png', kind: 'image' }
const marker = '![image](gugu-attachment:picture)'
const cases = [
  { name: 'only an image', caption: '', result: '' },
  { name: 'image and caption', caption: 'Compare  both ', result: '' },
  { name: 'new draft while accepting', caption: '', later: 'new  draft  ', result: 'new  draft  ' },
  { name: 'rejected persistence', caption: 'Keep  this ', reject: true },
] as const

it.each(cases)('publishes one coherent composer state after $name', async scenario => {
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const editorApiRef = { current: null as PromptEditorRef | null }
  let setAttachments!: (attachments: ComposerAttachment[]) => void
  function Fixture() {
    const [attachments, set] = useState([picture])
    setAttachments = set
    return <ChatComposer attachments={attachments} inlineImages editorApiRef={editorApiRef}
      onSubmit={() => {}} placeholder="Write a message" />
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  // jsdom has a DOM selection but does not implement the coordinates Tiptap uses to scroll it into view.
  const oldRects = Object.getOwnPropertyDescriptor(Range.prototype, 'getClientRects')
  const oldBounding = Object.getOwnPropertyDescriptor(Range.prototype, 'getBoundingClientRect')
  Object.defineProperty(Range.prototype, 'getClientRects', { configurable: true, value: () => [] })
  Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true, value: () => new DOMRect() })
  try {
    await act(async () => root.render(<MessageProvider locale="en-US" translate={key => key}><Fixture /></MessageProvider>))
    const editor = editorApiRef.current!
    expect(editor.getText()).toBe(marker + ' ')
    if (scenario.caption) await act(async () => editor.setText(scenario.caption + marker + ' '))
    const submitted = editor.getText()
    const observed = vi.fn()
    await act(async () => sendComposerInput({ text: submitted.trim() }, {
      attachedFiles: () => 1, hasFailedAttachments: () => false, status: () => {},
      deliver: async (_text, _annotations, accepted) => {
        if ('reject' in scenario) throw new Error('write rejected')
        // Exercise a pending attachment update with the same image id at the outbox's publication boundary.
        flushSync(() => {
          setAttachments([picture])
          if ('later' in scenario) editor.setText(scenario.later)
          accepted()
          observed(editor.getText())
        })
      },
      committed: () => {
        if (editor.getText() === submitted) editor.clear()
        setAttachments([])
      },
    }))
    const expected = 'reject' in scenario ? submitted : scenario.result
    expect(observed.mock.calls).toEqual('reject' in scenario ? [] : [[expected]])
    expect(editor.getText()).toBe(expected)
    expect(editor.isEmpty()).toBe(!expected)
  } finally {
    await act(async () => root.unmount())
    host.remove()
    for (const [key, descriptor] of [['getClientRects', oldRects], ['getBoundingClientRect', oldBounding]] as const) {
      if (descriptor) Object.defineProperty(Range.prototype, key, descriptor)
      else Reflect.deleteProperty(Range.prototype, key)
    }
    vi.unstubAllGlobals()
  }
})
