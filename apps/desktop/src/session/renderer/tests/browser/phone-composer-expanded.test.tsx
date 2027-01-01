import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { ChatMessageComposer } from '@/components/chat/ChatMessageComposer'
import { LocalizationProvider } from '@/i18n'
import { PhoneViewportContext } from '@/mobile/usePhoneViewport'
import { PhoneComposerControlRow } from '@/mobile/composer/PhoneComposerControls'
import { until, untilStable, waitForEntranceSettled } from '../../../../../../../tests/support/awaitCondition'
import { translateSessionMessage } from '@renderer/localization/locale-store'
import '@/i18n/registerMessagingCatalog'
import '@/styles/tokens.css'
import '@/mobile/phone-shell.css'
import '@/mobile/phone-look.css'

let root: Root | null = null
let host: HTMLDivElement | null = null
afterEach(() => { root?.unmount(); host?.remove(); document.documentElement.removeAttribute('data-theme'); root = null; host = null })

async function mount(width = 390, isGroupChat = false, keyboardVisible: boolean | null = null) {
  await page.viewport(width, 844)
  host = document.body.appendChild(document.createElement('div'))
  host.setAttribute('data-phone-shell', '')
  host.style.cssText = `position:fixed;bottom:0;left:0;width:${width}px;padding:8px;box-sizing:border-box`
  const send = vi.fn(async () => {})
  root = createRoot(host)
  const keyboard = { viewportHeight: null, viewportOffsetTop: 0, inputFocused: false, keyboardVisible }
  root.render(<LocalizationProvider><PhoneViewportContext.Provider value={keyboard}><ChatMessageComposer onSend={send} isGroupChat={isGroupChat} roomControls={isGroupChat ? <PhoneComposerControlRow hideWithKeyboard><span /></PhoneComposerControlRow> : undefined} /></PhoneViewportContext.Provider></LocalizationProvider>)
  await until('phone editor mounted', () => !!host?.querySelector('[contenteditable]'))
  return { editor: host.querySelector<HTMLElement>('[contenteditable]')!, send }
}

it.each([320, 390, 600])('%ipx: the text fills three lines above the microphone and Send', async (width) => {
  const { editor } = await mount(width)
  const input = host!.querySelector<HTMLElement>('[data-slot="composer-input"]')!
  expect(host!.querySelector('[data-testid="chat-composer-attach-menu"]')).not.toBeNull()
  expect(host!.querySelector<HTMLButtonElement>('[data-phone-send]')!.disabled).toBe(true)
  const height = input.getBoundingClientRect().height
  expect(host!.querySelector('[data-phone-editor-toggle]')).toBeNull()
  await page.getByTestId('chat-composer').fill('第一行\n第二行\n第三行')
  await until('three rendered lines', () => !!host?.querySelector('[data-phone-attachment-row]'))
  expect(host!.querySelector('[data-phone-editor-toggle]')).toBeNull()
  await page.getByTestId('chat-composer').fill('第一行\n第二行\n第三行\n第四行')
  await until('expand control appears on line four', () => !!host?.querySelector('[data-phone-editor-toggle]'))
  const three = input.getBoundingClientRect().height
  expect(three).toBeGreaterThan(height)
  expect(three).toBe(118)
  await page.getByTestId('chat-composer').fill(Array.from({ length: 16 }, (_, i) => `第 ${i} 行中文`).join('\n'))
  await until('long input scrolls', () => input.scrollHeight > input.clientHeight)
  expect(input.getBoundingClientRect().height).toBe(three)
  const bounds = input.getBoundingClientRect()
  const send = host!.querySelector<HTMLElement>('[data-phone-send]')!
  await until('Send has slid into its place', () => send.getAnimations().length === 0)
  const attachment = host!.querySelector<HTMLElement>('[data-phone-attachment]')!
  const mic = host!.querySelector<HTMLElement>('[data-voice-microphone]')!
  const emoji = host!.querySelector<HTMLElement>('[data-phone-expressions]')!
  const sendStyle = getComputedStyle(send)
  expect(sendStyle.backgroundClip).toBe('padding-box')
  expect(send.getBoundingClientRect().width - 2 * parseFloat(sendStyle.borderLeftWidth)).toBe(32)
  expect(attachment).not.toBeNull()
  const card = host!.querySelector<HTMLElement>('[data-slot="composer-bar"]')!.getBoundingClientRect()
  for (const key of [emoji, attachment]) {
    const box = key.getBoundingClientRect()
    expect([box.width, box.height, box.bottom]).toEqual([36, 32, card.bottom - 4])
    expect(key.contains(document.elementFromPoint(box.left + 18, box.top + 16))).toBe(true)
  }
  const controls = [mic, send]
  const keyBounds = controls.map(control => control.getBoundingClientRect())
  const text = editor.getBoundingClientRect()
  const bandTop = bounds.bottom - Number.parseFloat(getComputedStyle(input).borderBottomWidth)
  for (const [index, control] of controls.entries()) {
    const box = keyBounds[index]!
    expect(box.left).toBeGreaterThanOrEqual(card.left)
    expect(box.right).toBeLessThanOrEqual(card.right)
    expect(box.top - 2).toBeGreaterThanOrEqual(bandTop)
    // The caret's line may run a few px into the key band, where the mask hides it; the keys stay clear of the shown text.
    expect(box.top - 2).toBeGreaterThanOrEqual(Math.min(text.bottom, bandTop))
    if (text.bottom > bandTop) expect(getComputedStyle(input).maskImage).toContain('calc(100% - 38px)')
    expect(box.bottom + 2).toBeLessThanOrEqual(card.bottom)
    expect([box.width, box.height]).toEqual([36, 32])
    if (index) expect(keyBounds[index - 1]!.right).toBeLessThanOrEqual(box.left)
    for (const y of [box.top - 1.5, box.top + box.height / 2, box.bottom + 1.5]) {
      expect(control.contains(document.elementFromPoint(box.left + box.width / 2, y))).toBe(true)
    }
    for (const x of [box.left + 1, box.right - 1]) {
      expect(control.contains(document.elementFromPoint(x, box.top + box.height / 2)), 'horizontal hit stays in its own column').toBe(true)
    }
  }
  expect(text.left - bounds.left).toBe(16)
  expect(bounds.right - text.right).toBe(16)
  expect(getComputedStyle(input).borderBottomWidth).toBe('38px')
})

it.each(['dark', 'light'] as const)('%s: expand/collapse preserves editor identity, selection and an ongoing composition without blur', async (theme) => {
  document.documentElement.dataset.theme = theme
  const { editor, send } = await mount()
  host!.style.transform = 'translateZ(0)'
  host!.style.overflow = 'hidden'
  host!.style.isolation = 'isolate'
  host!.style.zIndex = '1'
  const originalTransform = getComputedStyle(host!).transform
  await page.getByTestId('chat-composer').fill('第一行\n第二行\n第三行\n第四行，继续输入中文')
  await until('expand control appears', () => !!host?.querySelector('[data-phone-editor-toggle]'))
  const selection = window.getSelection()!
  const range = document.createRange()
  const textNode = editor.lastElementChild!.firstChild!
  range.setStart(textNode, 3); range.collapse(true)
  selection.removeAllRanges(); selection.addRange(range)
  const before = { node: selection.anchorNode, offset: selection.anchorOffset, text: editor.textContent }
  const blur = vi.fn(), compositionEnd = vi.fn()
  editor.addEventListener('blur', blur)
  editor.addEventListener('compositionend', compositionEnd)
  editor.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }))
  editor.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, data: 'zhong' }))
  // Browser pointer input exercises preventDefault instead of programmatic .click().
  await page.getByRole('button', { name: translateSessionMessage('composer.expandEditor') }).click()
  await until('expanded layout', () => !!host?.querySelector('[data-phone-expanded]'))
  expect(getComputedStyle(host!).transform).toBe('none')
  expect(getComputedStyle(host!).overflow).toBe('visible')
  expect(getComputedStyle(host!).isolation).toBe('auto')
  expect(getComputedStyle(host!).zIndex).toBe('auto')
  expect(host!.querySelector('[contenteditable]')).toBe(editor)
  expect(document.activeElement).toBe(editor)
  expect(selection.anchorNode).toBe(before.node)
  expect(selection.anchorOffset).toBe(before.offset)
  expect(editor.textContent).toBe(before.text)
  expect(blur).not.toHaveBeenCalled()
  expect(compositionEnd).not.toHaveBeenCalled()
  const panel = host!.querySelector<HTMLElement>('[data-slot="composer-bar"]')!
  await waitForEntranceSettled(panel)
  const expanded = panel.getBoundingClientRect()
  expect(expanded.left).toBe(0)
  expect(expanded.right).toBe(390)
  expect(expanded.top).toBeLessThan(60)
  expect(expanded.bottom).toBeLessThanOrEqual(844)
  const toggle = host!.querySelector<HTMLElement>('[data-phone-editor-toggle]')!
  const control = toggle.getBoundingClientRect()
  expect(toggle.contains(document.elementFromPoint(control.x + control.width / 2, control.y + control.height / 2))).toBe(true)
  await page.getByRole('button', { name: translateSessionMessage('composer.collapseEditor') }).click()
  await until('collapsed layout', () => !host?.querySelector('[data-phone-expanded]'))
  expect(host!.querySelector('[contenteditable]')).toBe(editor)
  expect(document.activeElement).toBe(editor)
  expect(selection.anchorNode).toBe(before.node)
  expect(selection.anchorOffset).toBe(before.offset)
  expect(blur).not.toHaveBeenCalled()
  expect(compositionEnd).not.toHaveBeenCalled()
  expect(getComputedStyle(host!).transform).toBe(originalTransform)
  expect(getComputedStyle(host!).overflow).toBe('hidden')
  expect(getComputedStyle(host!).isolation).toBe('isolate')
  expect(getComputedStyle(host!).zIndex).toBe('1')
  expect(send).not.toHaveBeenCalled()
  // A real completion is still delivered to the original node after both transitions.
  editor.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '中' }))
  expect(compositionEnd).toHaveBeenCalledTimes(1)
})

// Under the card: nothing (a direct message), a room's row of controls, or the same row put away by the keyboard.
it.each([
  { under: 'nothing', group: false, keyboard: null }, { under: 'a row', group: true, keyboard: null }, { under: 'a hidden row', group: true, keyboard: true },
])('$under under the card: grows and shrinks over 250 ms while the bottom keys stay put, from the first frame on', async ({ under, group, keyboard }) => {
  await mount(390, group, keyboard)
  await page.viewport(390, 548)
  await page.getByTestId('chat-composer').fill('第一行\n第二行\n第三行\n第四行')
  await until('expand control appears', () => !!host?.querySelector('[data-phone-editor-toggle]'))
  const bar = host!.querySelector<HTMLElement>('[data-slot="composer-bar"]')!
  await waitForEntranceSettled(bar)
  const row = host!.querySelector<HTMLElement>('[data-phone-composer-controls]')
  expect(row ? (row.hidden ? 'a hidden row' : 'a row') : 'nothing').toBe(under)
  const key = (name: string) => host!.querySelector(`[data-phone-${name}]`)!.getBoundingClientRect().bottom
  const compact = bar.getBoundingClientRect().height
  for (const step of ['expand', 'collapse'] as const) {
    const keys = [key('send'), key('editor-toggle')]
    const from = bar.getBoundingClientRect().height
    const toggle = host!.querySelector<HTMLElement>('[data-phone-editor-toggle]')!
    toggle.click()
    const heights: number[] = []
    const started = performance.now()
    while (performance.now() - started < 400) {
      await new Promise(requestAnimationFrame)
      heights.push(bar.getBoundingClientRect().height)
      expect(Math.abs(key('send') - keys[0])).toBeLessThan(0.1)
      expect(Math.abs(key('editor-toggle') - keys[1])).toBeLessThan(0.1)
    }
    expect(Math.abs(heights[0] - from)).toBeLessThan(40)
    expect(heights.some(height => height > compact + 40 && height < 500)).toBe(true)
    expect(heights.at(-1)).toBe(step === 'expand' ? 548 : compact)
  }
})

it('sending from the expanded editor collapses it and dismisses keyboard focus', async () => {
  const { editor, send } = await mount()
  await page.getByTestId('chat-composer').fill('第一行\n第二行\n第三行\n第四行')
  await until('expand control appears', () => !!host?.querySelector('[data-phone-editor-toggle]'))
  await page.getByRole('button', { name: translateSessionMessage('composer.expandEditor') }).click()
  await page.getByRole('button', { name: translateSessionMessage('composer.sendMessage') }).click()
  await until('sent', () => send.mock.calls.length === 1)
  const bar = host!.querySelector<HTMLElement>('[data-slot="composer-bar"]')!
  let last = bar.getBoundingClientRect().height
  await until('collapsed', () => {
    if (!host!.querySelector('[data-phone-expanded]')) return true
    last = bar.getBoundingClientRect().height
    return false
  })
  // It shrinks to the emptied card, not to the sent draft's height first.
  expect(last).toBeLessThan(132)
  expect(editor.textContent).toBe('')
  expect(document.activeElement).toBe(document.body)
})

it('sending a long group draft without compositionend restores the empty capsule', async () => {
  const { editor, send } = await mount(390, true)
  const composer = host!.querySelector<HTMLElement>('[data-phone-capsule]')!
  const input = composer.querySelector<HTMLElement>('[data-slot="composer-input"]')!
  const emptyHeight = input.getBoundingClientRect().height
  const draft = '第一行\n第二行\n第三行\n第四行'
  await page.getByTestId('chat-composer').fill(draft)
  await until('the long draft has an expand button', () => !!composer.querySelector('[data-phone-editor-toggle]'))
  expect(input.getBoundingClientRect().height).toBeGreaterThan(emptyHeight)
  expect(document.activeElement).toBe(editor)
  await waitForEntranceSettled(composer, { subtree: true })
  const ended = vi.fn()
  editor.addEventListener('compositionend', ended, { once: true })
  editor.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))

  await page.getByRole('button', { name: translateSessionMessage('composer.sendMessage') }).click()
  await until('send cleared the editor and dismissed focus', () =>
    send.mock.calls.length === 1 && editor.textContent === '' && document.activeElement !== editor)
  await expect.element(page.getByText(editor.dataset.placeholder!, { exact: true })).toBeVisible()
  await untilStable('settled capsule height after send', () => input.getBoundingClientRect().height)

  expect(send).toHaveBeenCalledWith(draft, expect.anything())
  expect(ended).not.toHaveBeenCalled()
  expect(input.getBoundingClientRect().height).toBe(emptyHeight)
  expect(composer.querySelector('[data-phone-editor-toggle]')).toBeNull()
  expect(composer.querySelector('[contenteditable]')).toBe(editor)
})

it.each([false, true])('group chat %s: a long composition, as dictation is, grows the capsule to several lines before it is committed', async (isGroupChat) => {
  const { editor } = await mount(390, isGroupChat)
  const composer = host!.querySelector<HTMLElement>('[data-phone-capsule]')!
  const input = composer.querySelector<HTMLElement>('[data-slot="composer-input"]')!
  const blur = vi.fn(), ended = vi.fn(); editor.addEventListener('blur', blur); editor.addEventListener('compositionend', ended)
  editor.focus()
  const oneLine = input.getBoundingClientRect().height
  editor.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
  const engine = (editor as HTMLElement & { editor: { commands: { setContent: (text: string) => void } } }).editor
  const spoken = 'I dictate a long message by voice and the words keep coming while the keyboard still holds them as one composition'
  engine.commands.setContent(spoken); editor.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true, data: spoken }))
  await until('multi-line layout while composing', () => composer.hasAttribute('data-phone-multiline') && input.getBoundingClientRect().height > oneLine * 2)
  expect(composer.querySelector('[contenteditable]')).toBe(editor)
  expect(document.activeElement).toBe(editor); expect(blur).not.toHaveBeenCalled(); expect(ended).not.toHaveBeenCalled()
})

it('leaving the phone layout closes expanded editing without replacing the editor', async () => {
  const { editor } = await mount()
  await page.getByTestId('chat-composer').fill('第一行\n第二行\n第三行\n第四行')
  await until('expand control appears', () => !!host?.querySelector('[data-phone-editor-toggle]'))
  await page.getByRole('button', { name: translateSessionMessage('composer.expandEditor') }).click()
  expect(host!.querySelector('[data-phone-expanded]')).not.toBeNull()
  await page.viewport(1280, 900)
  await until('desktop layout removes the phone overlay', () => !host?.querySelector('[data-phone-capsule]'))
  expect(host!.querySelector('[contenteditable]')).toBe(editor)
  expect(host!.querySelector('[data-phone-expanded]')).toBeNull()
  expect(host!.querySelector<HTMLElement>('[data-slot="composer"]')!.style.minHeight).toBe('')
})
