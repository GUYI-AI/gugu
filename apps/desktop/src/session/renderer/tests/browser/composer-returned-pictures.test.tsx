import { cdp } from 'vitest/browser'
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

it.each([false, true])('keeps pinyin next to a pasted image without adding spaces (delayed: %s)', async delayed => {
  const api: { current: PromptEditorRef | null } = { current: null }
  const ime = cdp() as unknown as { send: (method: string, params: unknown) => Promise<unknown> }
  host = document.body.appendChild(document.createElement('div'))
  host.style.width = '440px'
  root = createRoot(host)
  function Draft({ attachments }: { attachments: ComposerAttachment[] }) {
    const [, setText] = useState('')
    return <ChatComposer compactDesktop inlineImages editorApiRef={api} attachments={[...attachments]} onInputChange={setText} onSubmit={() => {}} />
  }
  function render(attachments: ComposerAttachment[]) {
    root!.render(<SessionLocalizationProvider><Draft attachments={attachments} /></SessionLocalizationProvider>)
  }
  render([])
  await until('editor ready', () => !!host?.querySelector('[contenteditable]'))
  host.querySelector<HTMLElement>('[contenteditable]')!.focus()
  await ime.send('Input.insertText', { text: '手机端' })
  if (delayed) await ime.send('Input.imeSetComposition', { text: 'd', selectionStart: 1, selectionEnd: 1 })
  render([picture('shot')])
  if (!delayed) await until('picture inserted', () => !!host?.querySelector('[data-inline-image-id]'))
  await frames(2)
  for (const text of ['d', 'dou', "dou'luan", "dou'luan'le"]) {
    await ime.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length })
    await frames(2)
    expect(api.current!.isComposing()).toBe(true)
  }
  await ime.send('Input.insertText', { text: '都乱了' })
  await until('the picture is in the committed draft', () => !!host?.querySelector('[data-inline-image-id]'))
  expect(api.current!.getText()).toBe('手机端![image](gugu-attachment:shot)都乱了')
})

it.each(['image', 'preview', 'failure', 'retry'] as const)('replaces dictated preedit during a pasted picture update: %s', async mode => {
  const api: { current: PromptEditorRef | null } = { current: null }
  const ime = cdp() as unknown as { send: (method: string, params: unknown) => Promise<unknown> }
  host = document.body.appendChild(document.createElement('div'))
  host.style.width = '440px'
  root = createRoot(host)
  function Draft({ attachments }: { attachments: ComposerAttachment[] }) {
    const [, setText] = useState('')
    return <ChatComposer compactDesktop inlineImages editorApiRef={api} attachments={[...attachments]} onInputChange={setText} onSubmit={() => {}} />
  }
  function render(attachments: ComposerAttachment[]) {
    root!.render(<SessionLocalizationProvider><Draft attachments={attachments} /></SessionLocalizationProvider>)
  }
  render([])
  await until('editor ready', () => !!host?.querySelector('[contenteditable]'))
  host.querySelector<HTMLElement>('[contenteditable]')!.focus()
  const shot = picture('shot')
  render([{ ...shot, previewUrl: undefined, state: 'uploading' }])
  await until('picture inserted', () => !!host?.querySelector('[data-inline-image-id]'))
  await frames(3)
  const prefix = api.current!.getText()
  const words = ['我现在', '我现在在这个测试版里', '我现在在这个测试版里，粘贴图片', '我现在在这个测试版里，粘贴图片失败，为什么会这样？我正在使用语音输入。']
  for (const [i, text] of words.entries()) {
    await ime.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length })
    await frames(2)
    if (mode === 'preview') render([{ ...shot, state: 'uploading', name: 'shot.jpg', previewUrl: pixel + '#' + i }])
    if (mode === 'failure' || mode === 'retry') render([{ ...shot, previewUrl: undefined, state: mode === 'retry' && i % 2 ? 'uploading' : 'error' }])
    await frames(3)
    expect(api.current!.getText()).toBe(prefix + text)
  }
  const text = '我现在在这个测试版里，粘贴图片失败，为什么会这样？'
  await ime.send('Input.insertText', { text })
  await frames(2)
  expect(api.current!.getText()).toBe(prefix + text)
})
