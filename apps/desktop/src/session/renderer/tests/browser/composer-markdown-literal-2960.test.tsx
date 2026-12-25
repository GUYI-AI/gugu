/**
 * The composer sends markdown exactly as written (#2960).
 *
 * The composer is plain text: `serializeDoc` sends text only. A formatting mark's input/paste rule used to turn
 * `` `x` `` / `**x**` / `__x__` into a mark and delete the markers, so code pasted in a ``` fence lost every inner
 * backtick and the agent received broken code. Both checks go through the real editor: a real paste event, and real
 * key presses, read back from what the composer submits.
 */
import { userEvent } from '@vitest/browser/context'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import { ChatComposer, type PromptEditorRef } from '@gugu/session-ui/react/components'
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider'
import '@/styles/tokens.css'
import '@renderer/index.css'
import { until } from '../../../../../../../tests/support/awaitCondition'

let root: Root | null = null
let host: HTMLElement | null = null

afterEach(() => {
  root?.unmount()
  root = null
  host?.remove()
  host = null
})

async function mount() {
  host = document.createElement('div')
  host.className = 'gugu-skin'
  document.body.appendChild(host)
  const submitted: string[] = []
  const editor: { current: PromptEditorRef | null } = { current: null }
  root = createRoot(host)
  root.render(
    <SessionLocalizationProvider>
      <ChatComposer editorApiRef={editor} onAttachmentsChange={() => {}} onSubmit={(text: string) => { submitted.push(text) }} />
    </SessionLocalizationProvider>,
  )
  await until('editor mounted', () => host?.querySelector('[contenteditable="true"]') != null && editor.current != null)
  const editable = host.querySelector<HTMLElement>('[contenteditable="true"]')!
  const submit = async () => {
    editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }))
    await until('submitted', () => submitted.length > 0)
    return submitted[0]
  }
  return { editable, submit }
}

describe('composer keeps markdown literal (#2960)', () => {
  it('a pasted ``` code block keeps its inner backticks', async () => {
    const code = [
      '```js',
      'const greet = (name) => `Hello, ${name}!`;',
      'console.log(`${greet("a")} and ${greet("b")}`);',
      'def __init__(self): pass  # **not bold**',
      '```',
    ].join('\n')
    const { editable, submit } = await mount()
    const dt = new DataTransfer()
    dt.setData('text/plain', code)
    editable.focus()
    editable.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
    await until('paste landed', () => editable.innerText.includes('greet'))

    const formatted = editable.querySelector('code, strong, em')?.outerHTML ?? null
    expect(await submit()).toBe(code)
    expect(formatted).toBeNull()
  })

  it('typed `code`, **bold** and __init__ stay as typed', async () => {
    const text = 'run `npm test` then **ship** via __init__ and _x_'
    const { editable, submit } = await mount()
    editable.focus()
    await userEvent.keyboard(text)
    // The last key lands either way: as `_x_` typed, or as an italic `x` once the rule ate the underscores.
    await until('typed', () => /and _?x_?$/.test(editable.innerText.trim()))

    const formatted = editable.querySelector('code, strong, em')?.outerHTML ?? null
    expect(await submit()).toBe(text)
    expect(formatted).toBeNull()
  })
})
