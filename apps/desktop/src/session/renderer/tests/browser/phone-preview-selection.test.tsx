import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { MessageFilePreviewPanel } from '@/components/chat/MessageFilePreviewPanel'
import { AuthContext } from '@/store/auth'
import { ChatStoreProvider } from '@/store/chatContext'
import { commandRegistry } from '@renderer/lib/commands/registry'
import { KeyboardDispatcher } from '@renderer/lib/commands/keyboard-dispatcher'
import { openCommentLine, SelectionLineLayer } from '@renderer/features/sessions/annotations/selection-line'
import { sessionAnnotations } from '@renderer/features/sessions/annotations/session-annotations'
import { chat, chatStore, displayIdentity } from '../../../../../../../tests/support/testHarness'
import { PhoneViewportShell } from '@/mobile/PhoneViewportShell'
import { platform } from '@/platform'
import { pressBack } from '@/components/ui/sheetStack'
import { Sheet } from '@/components/ui/Sheet'
import { until, waitForEntranceSettled } from '../../../../../../../tests/support/awaitCondition'
import '@renderer/lib/stores/app-state'
import '@/i18n/registerMessagingCatalog'
import '@renderer/index.css'
import '@/styles/tokens.css'
import '@/mobile/phone-shell.css'
import '@/mobile/phone-look.css'

vi.mock('@renderer/features/settings/use-app-settings-key', async () => {
  const { fakeAppSettings } = await import('../../../../../../../tests/support/appSettingsDouble')
  return { useAppSettingsKey: () => fakeAppSettings({ 'app.navigateBack': 'Alt+F10', 'app.navigateForward': 'Alt+ArrowLeft' }) }
})

vi.mock('@renderer/features/sessions/annotations/selection-line', { spy: true })

const actions = ['cite', 'send', 'formula', 'plain', 'agent', 'cancel', 'archived', 'switch', 'switch-confirm']
const collapse = ['cite', 'send', 'agent', 'plain', 'formula', 'cancel', 'switch', 'other'].map(action => 'collapse-' + action)
const webkit = ['no-up-cite', 'no-up-send', 'no-up-agent', 'no-up-other', 'no-up-mismatch', 'up-cite', 'up-send', 'up-agent'].map(action => 'webkit-' + action)
it.each([...actions, ...collapse, ...webkit, 'sheet-drag-cite', 'sheet-drag-comment', 'sheet-drag-clear', 'sheet-keyboard-live', 'sheet-keyboard-space', 'sheet-interrupted-press', 'scroll', 'desktop-escape', 'desktop-nav', 'desktop-rebind', 'sheet-nav', 'sheet-keys', 'sheet-height', 'sheet-back', 'sheet-close', ...actions.map(action => 'desktop-' + action)])('a file selection stays native until %s', async (scenario) => {
  const mobile = !scenario.startsWith('desktop-'), action = scenario.replace(/^(desktop|collapse)-/, '')
  await page.viewport(mobile ? 375 : 1440, 700)
  const host = document.body.appendChild(document.createElement('div'))
  host.className = 'gugu-skin'
  host.style.cssText = 'position:fixed;inset:0'
  const root = createRoot(host)
  const conversation = { kind: 'chat', chatId: crypto.randomUUID() } as const
  const lesson = scenario === 'webkit-up-cite'
  const file = { name: touchFile(), target: 'gugu-file://' + crypto.randomUUID() }
  const cite = vi.fn(), sendMessageToChat = vi.fn().mockResolvedValue('sent'), close = vi.fn()
  const user = { id: 'me', nickname: 'Me', email: 'fixture@example.invalid' }
  const agent = displayIdentity('agent', { type: 'agent', owner_user_id: 'me', display_name: 'Atlas' })
  const draft = sessionAnnotations.forConversation(conversation)
  const nested = action.startsWith('sheet-')
  const formula = 'Compute $x^2$ exactly.'
  function touchFile() {
    if (!scenario.startsWith('webkit-')) return 'notes.md'
    return lesson ? 'Lesson.md' : 'Quadratic.md'
  }
  function markdown() {
    if (lesson) return '# Practice\n\nRead the example.\n\n' + formula
    if (scenario.startsWith('webkit-') || action === 'formula') return formula
    return '# Meeting notes\n\nDiscuss next Friday at 10.'
  }
  const preview = (selectedFile: typeof file) => <MessageFilePreviewPanel mobile={mobile} fill kind={action === 'plain' ? 'text' : 'markdown'}
    content={markdown()}
    file={{ fileName: file.name, mimeType: 'text/markdown', sizeBytes: 44 }} loading={false} onClose={close}
    selectable={{ conversation, file: selectedFile, sends: true, cite }} />
  const render = (archive = false, selectedFile = file) => act(async () => root.render(
    <AuthContext.Provider value={{ user, loading: false, logout: vi.fn(), updateUser: vi.fn(), status: 'authenticated' }}>
      <ChatStoreProvider value={chatStore({ sendMessageToChat,
        identitiesById: { agent, friend: displayIdentity('friend') },
        profilesById: { agent: archive ? { ...agent, session_archived_at: '2026-04-01' } : agent },
        chats: [chat({ id: 'private', peer_user_id: 'agent' }), chat({ id: 'other', peer_user_id: 'friend' }), chat({ kind: 'group', id: 'group' })] })}>
        <PhoneViewportShell mobile={mobile} style={{ height: '100%' }}>
          {nested ? <Sheet fullScreenMobile onClose={close} testId="preview" ariaLabel={file.name}>{preview(selectedFile)}</Sheet> : preview(selectedFile)}
          <KeyboardDispatcher />
          <SelectionLineLayer />
        </PhoneViewportShell>
      </ChatStoreProvider>
    </AuthContext.Provider>))
  const menu = mobile ? '[data-slot="pane-header"]' : '.gugu-selection-menu'
  const button = (id: string) => document.querySelector<HTMLButtonElement>(menu + ' [data-file-selection-action="'+id+'"]')
  const select = async (end: number) => {
    const text = document.createTreeWalker(document.querySelector(action === 'plain' ? '[data-file-line="3"]' : '[data-file-cite] p')!, NodeFilter.SHOW_TEXT).nextNode()!
    await act(async () => {
      document.getSelection()!.setBaseAndExtent(text, 8, text, end)
      document.dispatchEvent(new Event('selectionchange'))
    })
  }
  async function testNavigation() {
    const execute = vi.fn()
    const id = action === 'rebind' ? 'app.navigateBack' : 'app.navigateForward'
    const release = commandRegistry.register({ scopeId: 'app', getCommands: () => [{ id, execute }] })
    try {
      const focused = button(mobile ? 'cite' : 'copy')!
      focused.focus()
      await userEvent.keyboard(action === 'rebind' ? '{Alt>}{F10}{/Alt}' : '{Alt>}{ArrowLeft}{/Alt}')
      expect(execute).toHaveBeenCalledOnce()
      expect(document.activeElement).toBe(focused)
    } finally { release() }
  }
  async function testAbandonedPress() {
    const comment = button('send')!
    if (action.startsWith('sheet-keyboard-')) {
      // A release on the button does not guarantee that a click follows.
      await act(async () => {
        for (const type of ['pointerdown', 'pointerup']) comment.dispatchEvent(new PointerEvent(type, {
          bubbles: true, cancelable: true, pointerType: 'touch', pointerId: 3, isPrimary: true,
        }))
      })
    } else await act(async () => userEvent.dragAndDrop(comment, document.querySelector('[data-file-cite] p')!))
    if (action === 'sheet-drag-clear') {
      await act(async () => { document.getSelection()!.removeAllRanges(); document.dispatchEvent(new Event('selectionchange')) })
      expect(button('send')).toBeNull()
      return
    }
    await select(19)
    if (action === 'sheet-keyboard-space') {
      // Activate directly without a navigation key. A sheet may stop the key before document bubble.
      comment.focus()
      comment.addEventListener('keydown', event => event.stopPropagation(), { once: true })
      await act(async () => userEvent.keyboard(' '))
      await act(async () => userEvent.keyboard('Check{Enter}'))
      expect(draft.items[0]).toMatchObject({ text: 'next Friday', annotation: 'Check' })
      return
    }
    await act(async () => userEvent.keyboard('{Alt>}{F10}{/Alt}'))
    expect(document.activeElement).toBe(button('cite'))
    if (action === 'sheet-drag-cite') {
      await act(async () => userEvent.keyboard('{Enter}'))
      expect(cite).toHaveBeenCalledOnce()
    } else {
      await act(async () => userEvent.keyboard('{ArrowRight}{Enter}'))
      await act(async () => userEvent.keyboard('Check{Enter}'))
      expect(draft.items[0]).toMatchObject({ text: 'next Friday', annotation: 'Check' })
    }
  }
  async function testSheet() {
    if (action === 'sheet-interrupted-press') {
      const target = button('cite')!
      const pointer = (type: string) => target.dispatchEvent(new PointerEvent(type, {
        bubbles: true, cancelable: true, pointerType: 'touch', pointerId: 7, isPrimary: true, detail: type === 'click' ? 1 : 0,
      }))
      await userEvent.keyboard('{Alt>}{F10}{/Alt}')
      await act(async () => { pointer('pointerdown') })
      await userEvent.keyboard('{ArrowRight}')
      await act(async () => { pointer('pointerup'); pointer('click') })
      expect(cite).not.toHaveBeenCalled()
      expect(close).not.toHaveBeenCalled()
      expect(document.activeElement).toBe(button('send'))
      expect(document.getSelection()!.isCollapsed).toBe(false)
      return
    }
    if (action.startsWith('sheet-drag-') || action.startsWith('sheet-keyboard-')) return testAbandonedPress()
    if (action === 'sheet-keys') {
      await userEvent.keyboard('{Alt>}{F10}{/Alt}')
      expect(document.activeElement).toBe(button('cite'))
      await userEvent.keyboard('{ArrowRight}')
      expect(document.activeElement).toBe(button('send'))
      await userEvent.keyboard('{End}')
      expect(document.activeElement).toBe(button('agent'))
      return
    }
    await act(async () => userEvent.click(button('send')!))
    const input = document.querySelector<HTMLTextAreaElement>('[data-annotation-editor] textarea')!
    // The area above the box only positions it; painted, it would hide what the comment is about.
    const room = document.querySelector('[data-selection-line]')!.parentElement!
    expect(getComputedStyle(room).backgroundColor).toBe('rgba(0, 0, 0, 0)')
    await act(async () => userEvent.keyboard('check'))
    if (action === 'sheet-back') {
      await act(async () => { input.blur(); pressBack() })
      expect(close).not.toHaveBeenCalled()
    } else if (action === 'sheet-height') {
      const vv = window.visualViewport!
      vi.spyOn(vv, 'height', 'get').mockReturnValue(360)
      vi.spyOn(vv, 'offsetTop', 'get').mockReturnValue(24)
      await act(async () => { vv.dispatchEvent(new Event('resize')) })
      expect(document.querySelector('[data-selection-line]')!.getBoundingClientRect().bottom).toBeLessThanOrEqual(384)
      await act(async () => userEvent.keyboard('{Escape}'))
    } else await render(false, { ...file, target: 'gugu-file://another' })
    expect(document.querySelector('[data-selection-line]')).toBeNull()
    expect(draft.items).toHaveLength(0)
  }
  async function testAgent(selected: string, other: typeof file) {
    await until('private target', () => !!document.querySelector('[data-pick-row="private"]'))
    expect(document.querySelector('[data-testid="forward-several"]')).toBeNull()
    expect(document.querySelectorAll('[data-pick-row]')).toHaveLength(1)
    await act(async () => userEvent.click(document.querySelector('[data-pick-row="private"]')!))
    await until('confirmation', () => !!document.querySelector('[data-testid="forward-send"]'))
    expect(document.querySelector('[data-testid="forward-preview"]')?.textContent).toContain(selected)
    expect(sendMessageToChat).not.toHaveBeenCalled()
    if (action === 'switch-confirm') {
      await render(false, other)
      expect(document.querySelector('[data-testid="forward-send"]')).toBeNull()
      expect(document.querySelector('[data-pick-row="private"]')).toBeNull()
    } else if (action === 'archived') {
      await render(true)
      expect(document.querySelector('[data-testid="forward-send"]')).toBeNull()
    } else {
      await act(async () => userEvent.click(document.querySelector('[data-testid="forward-' + (action === 'cancel' ? 'cancel' : 'send') + '"]')!))
    }
  }
  async function webkitTap() {
    await until('math', () => !!document.querySelector('.katex'))
    const id = scenario.split('-').at(-1)!
    const paragraph = document.querySelector('[data-file-cite] p:last-child')!
    const selected = scenario === 'webkit-no-up-send' ? 'exactly' : 'Compute'
    await act(async () => {
      const selection = document.getSelection()!
      if (id === 'agent') selection.selectAllChildren(paragraph)
      else {
        const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT, {
          acceptNode: node => node.textContent!.includes(selected) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT,
        })
        const node = walker.nextNode()!
        const start = node.textContent!.indexOf(selected)
        selection.setBaseAndExtent(node, start, node, start + selected.length)
        expect(selection.toString()).toBe(selected)
      }
      document.dispatchEvent(new Event('selectionchange'))
    })
    await until('touch actions', () => !!button('agent'))
    const target = button(id === 'other' || id === 'mismatch' ? 'agent' : id)!
    vi.mocked(openCommentLine).mockClear()
    await act(async () => replayTouch(target, id))
    if (id === 'cite') {
      const line = lesson ? '5' : '1'
      expect(cite).toHaveBeenCalledOnce()
      const { refs, draft } = cite.mock.calls[0]![0]
      expect(refs).toEqual([{ label: expect.stringContaining(file.name), link: file.target + '#lines=' + line }])
      expect(refs[0].label).toContain(line)
      expect(draft.split(refs[0].link)).toHaveLength(2)
      expect(close).toHaveBeenCalledOnce()
    } else if (id === 'send') {
      expect(openCommentLine).toHaveBeenCalledOnce()
      expect(document.querySelectorAll('[data-annotation-editor]')).toHaveLength(1)
      await act(async () => userEvent.keyboard('Check{Enter}'))
      expect(draft.items).toHaveLength(1)
      expect(draft.items[0]).toMatchObject({ file, places: [{ at: { lines: '1' } }], text: selected, annotation: 'Check' })
    } else if (id === 'agent') {
      expect(document.querySelector('[data-pick-row]')).not.toBeNull()
      await testAgent(formula, file)
      expect(sendMessageToChat.mock.calls).toEqual([['private', formula]])
    } else {
      expect(openCommentLine).not.toHaveBeenCalled()
      expect(document.querySelector('[data-pick-row]')).toBeNull()
    }
  }
  function replayTouch(target: HTMLElement, id: string) {
    const pointerId = -37
    const pointer = (type: string) => target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: 'touch', pointerId }))
    pointer('pointerdown')
    target.dispatchEvent(new Event('touchstart', { bubbles: true }))
    pointer('gotpointercapture')
    // iOS can skip these three events before synthesizing the mouse click with the same pointer ID.
    if (scenario.startsWith('webkit-up-')) {
      pointer('pointerup')
      pointer('lostpointercapture')
      target.dispatchEvent(new Event('touchend', { bubbles: true }))
    }
    expect(document.getSelection()!.isCollapsed).toBe(false)
    target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    target.focus()
    document.getSelection()!.removeAllRanges()
    target.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    const clicked = id === 'other' ? button('send')! : target
    clicked.dispatchEvent(new PointerEvent('click', { bubbles: true, pointerType: 'mouse', pointerId: id === 'mismatch' ? 8 : pointerId }))
  }
  // A touch can clear the native selection between pressing a header action and its click.
  async function tapAfterCollapse(other: typeof file) {
    const id = ['cite', 'send'].includes(action) ? action : 'agent'
    const target = button(id)!
    const pointer = (type: string) => target.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerType: 'touch', pointerId: 3, isPrimary: true,
    }))
    await act(async () => { pointer('pointerdown') })
    expect(document.getSelection()!.isCollapsed).toBe(false)
    if (action === 'plain') {
      // The click can also arrive before selectionchange has removed the toolbar.
      await act(async () => {
        document.getSelection()!.removeAllRanges()
        pointer('pointerup')
        target.click()
      })
      expect(document.querySelector('[data-pick-row="private"]')).not.toBeNull()
      return true
    }
    await act(async () => {
      document.getSelection()!.removeAllRanges()
      document.dispatchEvent(new Event('selectionchange'))
    })
    expect(document.getSelection()!.rangeCount).toBe(0)
    if (action === 'switch') await render(false, other)
    await act(async () => { pointer(action === 'cancel' ? 'pointercancel' : 'pointerup') })
    if (action === 'cancel' || action === 'switch') {
      expect(button(id)).toBeNull()
      await act(async () => target.click())
    } else {
      expect(button(id)).toBe(target)
      await act(async () => button(action === 'other' ? 'send' : id)!.click())
      if (action !== 'other') return true
    }
    expect(document.querySelector('[data-annotation-editor], [data-pick-row]')).toBeNull()
    expect(sendMessageToChat).not.toHaveBeenCalled()
    expect(draft.items).toHaveLength(0)
    return false
  }
  function systemCopy() {
    const copy = new ClipboardEvent('copy', { cancelable: true, clipboardData: new DataTransfer() })
    document.dispatchEvent(copy)
    expect(copy.defaultPrevented).toBe(action === 'formula')
    if (action === 'formula') expect(copy.clipboardData!.getData('text/plain')).toBe(formula)
  }
  async function testSelection(body: Element, top: number) {
    const items = [...document.querySelectorAll<HTMLElement>(menu + ' [data-file-selection-action]')]
    expect(items.map(item => item.dataset.fileSelectionAction)).toEqual([...(mobile ? [] : ['copy']), 'cite', 'send', 'agent'])
    expect(items.every(item => item.querySelector('svg') && item.innerText.trim())).toBe(true)
    if (mobile) expect(document.querySelector('.gugu-selection-menu')).toBeNull()
    expect(body.getBoundingClientRect().top).toBe(top)
    if (action !== 'formula') await select(19)
    if (!mobile) await act(async () => { await new Promise(resolve => requestAnimationFrame(resolve)) })
    const selected = action === 'formula' ? formula : 'next Friday'
    if (['formula', 'agent'].includes(scenario)) systemCopy()
    if (!mobile && (action === 'formula' || action === 'plain')) {
      const copy = vi.spyOn(platform, 'writeClipboardText').mockResolvedValue(undefined)
      await act(async () => userEvent.click(button('copy')!))
      expect(copy).toHaveBeenCalledExactlyOnceWith(selected)
      await act(async () => { document.dispatchEvent(new Event('selectionchange')) })
      await until('actions again', () => !!button('agent'))
    }
    if (action === 'escape') {
      await act(async () => userEvent.keyboard('{Escape}'))
      expect(button('cite')).toBeNull()
      expect(cite).not.toHaveBeenCalled()
      expect(close).not.toHaveBeenCalled()
      return
    }
    if (action === 'cite' && !scenario.startsWith('collapse-')) {
      if (mobile) {
        const back = vi.fn()
        const release = commandRegistry.register({ scopeId: 'app', getCommands: () => [{ id: 'app.navigateBack', execute: back }] })
        try {
          await userEvent.keyboard('{Alt>}{F10}{/Alt}')
          expect(back).toHaveBeenCalledOnce()
          expect(document.activeElement).not.toBe(button('cite'))
        } finally { release() }
      }
      await userEvent.keyboard('{Alt>}{F10}{/Alt}{End}')
      expect(document.activeElement).toBe(button('agent'))
      await userEvent.keyboard('{Home}' + (mobile ? '' : '{ArrowRight}'))
      expect(document.activeElement).toBe(button('cite'))
    }
    const other = { name: 'other.md', target: 'gugu-file://' + crypto.randomUUID() }
    if (scenario.startsWith('collapse-')) {
      if (!await tapAfterCollapse(other)) return
    } else if (action === 'switch') {
      await render(false, other)
      await act(async () => { document.dispatchEvent(new Event('selectionchange')) })
      expect(button('cite')).toBeNull()
      expect(cite).not.toHaveBeenCalled()
      return
    } else if (action === 'scroll') {
      const root = body as HTMLElement
      root.style.flex = '0 0 200px'
      const spacer = root.appendChild(document.createElement('div'))
      spacer.style.height = '600px'
      root.scrollTop = 300
      await act(async () => { root.dispatchEvent(new Event('scroll')) })
      expect(button('agent')).toBeNull()
      root.scrollTop = 0
      await act(async () => { root.dispatchEvent(new Event('scroll')) })
      expect(button('agent')).not.toBeNull()
      return
    } else await act(async () => action === 'cite' ? userEvent.keyboard('{Enter}') : userEvent.click(button(action === 'send' ? action : 'agent')!))
    await verifyAction(selected, other)
  }
  async function verifyAction(selected: string, other: typeof file) {
    if (action === 'cite') {
      expect(cite).toHaveBeenCalledWith(expect.objectContaining({ quote: '', refs: [expect.objectContaining({ label: expect.stringContaining('notes.md') })] }))
      expect(close).toHaveBeenCalledTimes(mobile ? 1 : 0)
    } else if (action === 'send') {
      await until('comment editor', () => !!document.querySelector('[data-annotation-editor]'))
      expect(draft.items).toHaveLength(0)
      await act(async () => userEvent.keyboard('Check this{Enter}'))
      await until('saved', () => draft.items.length === 1)
      expect(draft.items[0]).toMatchObject({ file, places: [{ at: { lines: '3' } }], text: 'next Friday', annotation: 'Check this' })
    } else {
      await testAgent(selected, other)
    }
    if (['agent', 'formula', 'plain'].includes(action)) expect(sendMessageToChat.mock.calls).toEqual([['private', selected]])
    else expect(sendMessageToChat).not.toHaveBeenCalled()
  }
  try {
    await render()
    if (nested) await waitForEntranceSettled(document.querySelector('[data-testid="preview"]')!)
    const body = document.querySelector('[data-file-selection]')!
    const top = body.getBoundingClientRect().top
    expect(button('cite')).toBeNull()
    if (scenario.startsWith('webkit-')) return await webkitTap()
    if (action === 'formula') {
      await until('math', () => !!document.querySelector('.katex'))
      await act(async () => {
        document.getSelection()!.selectAllChildren(document.querySelector('[data-file-cite] p')!)
        document.dispatchEvent(new Event('selectionchange'))
      })
    } else await select(12)
    await until('actions', () => !!button('agent'))
    if (action.endsWith('nav') || action === 'rebind') await testNavigation()
    else if (nested) await testSheet()
    else await testSelection(body, top)
  } finally {
    vi.restoreAllMocks()
    await act(async () => { document.querySelector<HTMLElement>('[data-annotation-editor] button[type="button"]')?.click() })
    draft.clear()
    document.getSelection()?.removeAllRanges()
    await act(async () => root.unmount())
    host.remove()
  }
})
