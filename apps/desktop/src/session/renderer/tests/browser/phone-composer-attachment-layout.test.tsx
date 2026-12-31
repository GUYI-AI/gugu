import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { ChatMessageComposer } from '@/components/chat/ChatMessageComposer'
import { LocalizationProvider } from '@/i18n'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@/i18n/registerMessagingCatalog'
import '@/styles/tokens.css'
import '@/mobile/phone-shell.css'
import '@/mobile/phone-look.css'
let root: Root | null = null, host: HTMLDivElement | null = null
afterEach(() => { root?.unmount(); host?.remove(); root = null; host = null })
async function mount() {
  await page.viewport(390, 844)
  host = document.body.appendChild(document.createElement('div')); host.dataset.phoneShell = ''
  host.style.cssText = 'position:fixed;bottom:0;left:0;width:390px;padding:8px;box-sizing:border-box'
  root = createRoot(host); root.render(<LocalizationProvider><ChatMessageComposer onSend={vi.fn(async () => {})} /></LocalizationProvider>)
  await until('composer mounted', () => !!host?.querySelector('[contenteditable]'))
  const editor = host.querySelector<HTMLElement>('[contenteditable]')!, composer = host.querySelector<HTMLElement>('[data-phone-capsule]')!
  const attach = () => composer.querySelector<HTMLElement>('[data-phone-attachment]'), input = composer.querySelector<HTMLElement>('[data-slot=composer-input]')!
  const blur = vi.fn(), end = vi.fn(); editor.addEventListener('blur', blur); editor.addEventListener('compositionend', end)
  return { editor, composer, attach, input, blur, end }
}
type ComposerEngine = {
  isEmpty: boolean
  commands: { clearContent: (emitUpdate: boolean) => boolean; setContent: (html: string) => boolean }
  on: (event: 'update', callback: () => void) => unknown
  off: (event: 'update', callback: () => void) => unknown
}
async function clearComposer(editor: HTMLElement) {
  const engine = (editor as HTMLElement & { editor: ComposerEngine }).editor
  let committed = false
  const updated = () => { if (engine.isEmpty) committed = true }
  engine.on('update', updated)
  try {
    // The App clears this same way after send. fill('') instead selects only
    // the DOM and presses Delete, before ProseMirror must know that selection.
    engine.commands.clearContent(true)
    await until('empty editor transaction committed', () => committed && engine.isEmpty && !editor.textContent?.trim())
  } finally { engine.off('update', updated) }
}
it('keeps the plus in the card\'s key row when Send turns on without moving or remounting the editor', async () => {
  const { editor, composer, attach, blur } = await mount()
  const send = () => composer.querySelector<HTMLButtonElement>('[data-phone-send]')
  expect(attach()).not.toBeNull()
  expect(send()!.disabled).toBe(true)
  await page.getByTestId('chat-composer').fill('一行文字')
  await until('one-line draft committed', () => !send()!.disabled)
  expect(attach()).not.toBeNull()
  await until('Send has slid into its place', () => send()!.getAnimations().length === 0)
  expect(attach()!.getBoundingClientRect().bottom).toBe(send()!.getBoundingClientRect().bottom)
  expect(attach()!.getBoundingClientRect().right).toBeLessThanOrEqual(editor.getBoundingClientRect().left)
  const engine = (editor as HTMLElement & { editor: ComposerEngine }).editor
  engine.commands.setContent('<p>第一行</p><p>第二行</p><p>第三行</p>')
  await until('three lines laid out', () => composer.hasAttribute('data-phone-multiline'))
  expect(attach()).not.toBeNull()
  expect(host!.querySelector('[contenteditable]')).toBe(editor)
  await clearComposer(editor)
  await until('empty draft turns Send off', () => !composer.hasAttribute('data-phone-has-text') && send()!.disabled)
  expect(attach()).not.toBeNull()
  expect(host!.querySelector('[contenteditable]')).toBe(editor); expect(document.activeElement).toBe(editor); expect(blur).not.toHaveBeenCalled()
})
it('opens the photo picker from the attachment sheet with or without a draft', async () => {
  const { composer, attach } = await mount()
  const input = host!.querySelector<HTMLInputElement>('input[accept="image/*,video/*"][multiple]')!
  const pick = vi.spyOn(input, 'click').mockImplementation(() => {})
  await page.elementLocator(attach()!).click()
  await page.getByTestId('chat-composer-attach-photos').click()
  expect(pick).toHaveBeenCalledTimes(1)
  await page.getByTestId('chat-composer').fill('一行文字')
  await until('single-line draft committed', () => composer.hasAttribute('data-phone-has-text'))
  await page.elementLocator(attach()!).click()
  await page.getByTestId('chat-composer-attach-photos').click()
  expect(pick).toHaveBeenCalledTimes(2)
  expect(host!.querySelector('[contenteditable]')?.textContent).toBe('一行文字')
})
it('shows the third-line expand control while composing without replacing the input, losing the caret or ending the composition', async () => {
  const { editor, composer, blur, end } = await mount()
  await page.getByTestId('chat-composer').fill('第一行\n第二行')
  await until('two committed lines with Send', () => composer.hasAttribute('data-phone-multiline') && !!composer.querySelector('[data-phone-send]'))
  editor.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
  const engine = (editor as HTMLElement & { editor: { commands: { setContent: (text: string) => void } } }).editor
  engine.commands.setContent('<p>第一行</p><p>第二行</p><p>正在输入中文</p>')
  const selection = getSelection()!, node = editor.lastElementChild!.firstChild!, range = document.createRange()
  range.setStart(node, 2); range.collapse(true); selection.removeAllRanges(); selection.addRange(range)
  await until('third-line expand while composing', () => composer.hasAttribute('data-phone-attachment-row') && !!composer.querySelector('[data-phone-editor-toggle]'))
  expect(host!.querySelector('[contenteditable]')).toBe(editor)
  expect(selection.anchorNode).toBe(node); expect(selection.anchorOffset).toBe(2)
  expect(document.activeElement).toBe(editor); expect(blur).not.toHaveBeenCalled(); expect(end).not.toHaveBeenCalled()
})
it('keeps attachments reachable on clear even if DOM selectionchange has not reached the editor', async () => {
  const { editor, composer, attach, blur } = await mount()
  await page.getByTestId('chat-composer').fill('删回一行')
  await until('one-line text committed', () => composer.hasAttribute('data-phone-has-text'))
  const defer = (event: Event) => event.stopImmediatePropagation()
  document.addEventListener('selectionchange', defer, true)
  try {
    const selection = getSelection()!, range = document.createRange()
    range.selectNodeContents(editor); selection.removeAllRanges(); selection.addRange(range)
    await clearComposer(editor)
    await until('attachment stays reachable after delayed selection', () => !composer.hasAttribute('data-phone-has-text') && !!attach())
    expect(host!.querySelector('[contenteditable]')).toBe(editor)
    expect(document.activeElement).toBe(editor); expect(blur).not.toHaveBeenCalled()
  } finally { document.removeEventListener('selectionchange', defer, true) }
})
