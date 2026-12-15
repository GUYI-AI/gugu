import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it } from 'vitest'
import { userEvent } from 'vitest/browser'
import { ChatComposer, type PromptEditorRef } from '@gugu/session-ui/react/components'
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@/styles/tokens.css'
import '@renderer/index.css'

let root: Root | null = null
const cleanup: Array<() => void> = []
afterEach(() => { root?.unmount(); root = null; for (const done of cleanup.splice(0)) done() })

async function mount() {
  const api: { current: PromptEditorRef | null } = { current: null }
  const host = document.createElement('div')
  // The file viewer a quote is made from: an App page, its own frame (a webview in the client).
  const viewer = document.createElement('iframe')
  viewer.srcdoc = '<p>第一段文字</p>'
  document.body.append(host, viewer)
  cleanup.push(() => { host.remove(); viewer.remove() })
  root = createRoot(host)
  root.render(<SessionLocalizationProvider><ChatComposer editorApiRef={api} onSubmit={() => {}} /></SessionLocalizationProvider>)
  await until('composer mounted', () => api.current !== null && host.querySelector('[contenteditable=true]') != null)
  await until('viewer loaded', () => viewer.contentDocument?.body?.textContent === '第一段文字')
  return { editor: api.current!, editable: host.querySelector<HTMLElement>('[contenteditable=true]')!, viewer }
}

it('typing after a file is quoted from another frame goes after the quoted chip', async () => {
  const { editor, editable, viewer } = await mount()
  await userEvent.click(editable)
  await userEvent.keyboard('前面的字')
  // The person picks 「引用整个文件」 in the viewer: focus is in that frame while the draft gets the file.
  viewer.contentWindow!.focus()
  viewer.contentDocument!.body.focus()
  await until('focus left the composer', () => document.activeElement === viewer)
  editor.insertText('[主线.md](gugu-file://11111111-2222-4333-8444-555555555555)', 'end')
  // The host brings the composer back the way the focus contract does (lib/focusComposer.ts): the element's own focus.
  editable.focus({ preventScroll: true })
  await userEvent.keyboard('接着')
  expect(editor.getText()).toBe('前面的字\n[主线.md](gugu-file://11111111-2222-4333-8444-555555555555)接着')
})
