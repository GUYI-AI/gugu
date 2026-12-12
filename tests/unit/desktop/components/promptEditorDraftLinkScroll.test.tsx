// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Editor } from '../../../../packages/session-ui/node_modules/@tiptap/core'
import { PromptEditor } from '../../../../packages/session-ui/src/react/components/prompt-editor/prompt-editor'
import { PromptLinkResolverContext } from '../../../../packages/session-ui/src/react/components/prompt-editor/link-resolver'
import type { DraftLinkName, PromptLinkResolver } from '../../../../packages/session-ui/src/react/components/prompt-editor/link-resolver'
import { createReactHarness } from '../../../support/testHarness'

const link = 'gugu-chat://11111111-2222-4333-8444-555555555555'
let harness: ReturnType<typeof createReactHarness> | undefined
afterEach(() => { harness?.cleanup(); vi.restoreAllMocks() })

it.each([true, false])('scrolls the paste and only scrolls link completion while focused: %s', async focused => {
  const name = Promise.withResolvers<DraftLinkName>()
  harness = createReactHarness()
  await harness.render(<PromptLinkResolverContext.Provider value={() => name.promise}>
    <PromptEditor inputTestId="link-editor" />
  </PromptLinkResolverContext.Provider>)
  const node = harness.container.querySelector<HTMLElement & { editor: Editor }>('[data-testid="link-editor"]')!
  const { editor } = node
  const calls: Array<[isPaste: boolean, didScroll: boolean]> = []
  editor.on('transaction', ({ transaction }) => {
    if (transaction.docChanged) calls.push([transaction.getMeta('paste') === true, transaction.scrolledIntoView])
  })
  // Geometry is covered by the real browser test; in jsdom make the view's scroll hook terminal.
  editor.setOptions({ editorProps: { ...editor.options.editorProps, handleScrollToSelection: () => true } })
  await act(async () => {
    node.focus()
    const paste = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(paste, 'clipboardData', { value: { files: [], getData: () => link } })
    node.dispatchEvent(paste)
    if (!focused) node.blur()
    name.resolve({ name: 'A named group', mark: 'group' })
  })
  await vi.waitFor(() => expect(node.querySelector('[data-mention-kind="link"]')).not.toBeNull())
  expect(calls).toEqual([[true, true], [false, focused]])
})

it('the editor owns an unresolved draft link until its view is destroyed', async () => {
  const name = Promise.withResolvers<DraftLinkName>()
  const resolve = vi.fn<PromptLinkResolver>(() => name.promise)
  harness = createReactHarness()
  await harness.render(<PromptLinkResolverContext.Provider value={resolve}>
    <PromptEditor inputTestId="link-editor" />
  </PromptLinkResolverContext.Provider>)
  const node = harness.container.querySelector<HTMLElement & { editor: Editor }>('[data-testid="link-editor"]')!
  node.editor.setOptions({ editorProps: { ...node.editor.options.editorProps, handleScrollToSelection: () => true } })
  await act(async () => {
    const paste = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(paste, 'clipboardData', { value: { files: [], getData: () => link } })
    node.dispatchEvent(paste)
  })
  const signal = resolve.mock.calls[0]![2]
  expect(signal.aborted).toBe(false)
  await harness.render(null)
  await vi.waitFor(() => expect(signal.aborted).toBe(true))
  name.resolve({ name: 'Gone', mark: 'group' })
})
