import { useLayoutEffect, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it } from 'vitest'
import { ChatComposer, type ComposerAttachment, type PromptEditorRef } from '@gugu/session-ui/react/components'
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@/styles/tokens.css'
import '@renderer/index.css'

let root: Root | null = null
let host: HTMLElement | null = null
afterEach(() => { root?.unmount(); host?.remove(); root = null; host = null })

const pixel = 'data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA='
const picture = (id: string): ComposerAttachment => ({ id, name: `${id}.png`, kind: 'image', previewUrl: pixel, mimeType: 'image/png' })
const frames = (n: number) => new Promise<void>(resolve => {
  const step = (left: number) => left ? requestAnimationFrame(() => step(left - 1)) : resolve()
  step(n)
})

// A failed send hands its picture back to the host and writes its words, with that picture's marker, in front of
// what was typed since: both in one synchronous turn, before React renders the host's new list.
it('a picture handed back with its words stays where its words put it', async () => {
  const api: { current: PromptEditorRef | null } = { current: null }
  let hand: (update: (current: ComposerAttachment[]) => ComposerAttachment[]) => void = () => {}
  function Host() {
    const [attachments, setAttachments] = useState<ComposerAttachment[]>([picture('later')])
    hand = setAttachments
    return <ChatComposer editorApiRef={api} inlineImages attachments={attachments} onAttachmentsChange={setAttachments} onSubmit={() => {}} />
  }
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  root.render(<SessionLocalizationProvider><Host /></SessionLocalizationProvider>)
  await until('the later picture is in the words', () => !!host!.querySelector('[data-inline-image-id="later"]'))
  api.current!.setText('![image](gugu-attachment:later) Next words')
  await until('the later words are typed', () => api.current!.getText().endsWith('Next words'))

  hand(current => [picture('returned'), ...current])
  api.current!.insertText('![image](gugu-attachment:returned) First message', 'start')

  await until('both pictures are shown', () => host!.querySelectorAll('[data-inline-image-id]').length === 2)
  await frames(2)
  expect(api.current!.getText()).toBe('![image](gugu-attachment:returned) First message\n![image](gugu-attachment:later) Next words')
})

// The host acts between a commit and that commit's passive effects (a message or send handler landing there). The
// composer must not then match the editor against the list of the commit before: the editor already holds newer words.
function hostActingAfterCommit(start: ComposerAttachment[], act: (api: PromptEditorRef, hand: (next: (current: ComposerAttachment[]) => ComposerAttachment[]) => void) => void) {
  const api: { current: PromptEditorRef | null } = { current: null }
  let rerender: () => void = () => {}
  function Host() {
    const [attachments, setAttachments] = useState<ComposerAttachment[]>(start)
    const [acted, setActed] = useState(0)
    // Same pictures, a new list: the composer's sync runs for this commit.
    rerender = () => { setAttachments(current => [...current]); setActed(n => n + 1) }
    useLayoutEffect(() => { if (acted === 1) act(api.current!, setAttachments) }, [acted])
    return <ChatComposer editorApiRef={api} inlineImages attachments={attachments} onAttachmentsChange={setAttachments} onSubmit={() => {}} />
  }
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  root.render(<SessionLocalizationProvider><Host /></SessionLocalizationProvider>)
  return { api, rerender: () => rerender() }
}

it('a picture handed back right after a commit stays where its words put it', async () => {
  const { api, rerender } = hostActingAfterCommit([picture('later')], (editor, hand) => {
    hand(current => [picture('returned'), ...current])
    editor.insertText('![image](gugu-attachment:returned) First message', 'start')
  })
  await until('the later picture is in the words', () => !!host!.querySelector('[data-inline-image-id="later"]'))
  api.current!.setText('![image](gugu-attachment:later) Next words')
  await until('the later words are typed', () => api.current!.getText().endsWith('Next words'))

  rerender()

  await until('both pictures are shown', () => host!.querySelectorAll('[data-inline-image-id]').length === 2)
  await frames(2)
  expect(api.current!.getText()).toBe('![image](gugu-attachment:returned) First message\n![image](gugu-attachment:later) Next words')
})

it('a send that empties the composer right after a commit leaves nothing behind', async () => {
  const { api, rerender } = hostActingAfterCommit([picture('sent')], (editor, hand) => {
    hand(() => [])
    editor.clear()
  })
  await until('the picture is in the words', () => !!host!.querySelector('[data-inline-image-id="sent"]'))
  api.current!.setText('![image](gugu-attachment:sent) First message')
  await until('the words are typed', () => api.current!.getText().endsWith('First message'))

  rerender()

  await until('the picture has left', () => !host!.querySelector('[data-inline-image-id]'))
  await frames(2)
  expect(api.current!.getText()).toBe('')
})
