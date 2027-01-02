// @vitest-environment jsdom
import { act, createElement, Fragment, Profiler, type ComponentProps, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ChatMessageComposer } from '../../../../apps/desktop/src/components/chat/ChatMessageComposer'
import { sessionAnnotations } from '../../../../apps/desktop/src/session/renderer/features/sessions/annotations/session-annotations'
import { messageItemFromRow } from '@gugu/core/cloud/messageItem'
import { attachmentEnvelope } from '@gugu/core/shared/ui/attachmentModels'
import { useMessageQuote } from '../../../../apps/desktop/src/hooks/useMessageQuote'
import { AuthContext } from '../../../../apps/desktop/src/store/auth'
import { setLocalePreference } from '../../../../apps/desktop/src/i18n'
import { ChatStoreProvider, useDraftAttachmentsStore, useDraftStore, type ChatContextValue } from '../../../../apps/desktop/src/store/chatContext'
import { chatStore, createReactHarness, holdContacts, message } from '../../../support/testHarness'
import { followRendererSession } from '../../../../apps/desktop/src/lib/replica'
import { AUTOMATION_TEST_IDS } from '../../../../apps/desktop/src/lib/automationDom'
import { appendToComposer, readComposer, writeComposer, selectComposer } from '../../../support/composerEditor'
import type { GroupRosterCandidate } from '../../../../apps/desktop/src/lib/mention'
// Opt-in contract for the follow-up rollout; production defaults are covered separately.
vi.mock('../../../../apps/desktop/src/components/markdown/Markdown', () => ({ Markdown: ({ content }: { content: string }) => createElement('span', null, content) }))
const { noticeMock } = vi.hoisted(() => ({ noticeMock: vi.fn() }))
vi.mock('../../../../apps/desktop/src/lib/notices', () => ({ notify: noticeMock, dismissNotice: vi.fn(), useNotice: vi.fn() }))
const { toastMock } = vi.hoisted(() => ({
  toastMock: vi.fn(),
}))
const sendErrorLog = vi.hoisted(() => vi.fn())
vi.mock('../../../../apps/desktop/src/lib/log', () => ({ rendererLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: sendErrorLog }) }))
vi.mock('../../../../apps/desktop/src/components/toastContext', () => ({
  useToast: () => ({ toast: toastMock }),
}))
const mobileShellState = vi.hoisted(() => ({ enabled: false }))
vi.mock('../../../../apps/desktop/src/hooks/useMobileShell', () => ({ useMobileShell: () => mobileShellState.enabled, readMobileShell: () => mobileShellState.enabled }))
let container: HTMLDivElement
let harness: ReturnType<typeof createReactHarness>
async function flush() {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}
beforeEach(() => {
  mobileShellState.enabled = false
  setLocalePreference('zh-CN')
  toastMock.mockClear(); noticeMock.mockClear()
  harness = createReactHarness()
  container = harness.container
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:gugu-preview')
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
})
afterEach(() => {
  harness.cleanup()
  setLocalePreference('zh-CN')
  vi.useRealTimers()
})
// A draft's words, @s and files live in the chat store: the composer holds none without one.
function Drafts({ value, children }: { value?: Partial<ChatContextValue>; children?: ReactNode }) {
  return createElement(ChatStoreProvider, { value: { ...chatStore(), ...useDraftStore(), ...useDraftAttachmentsStore(), ...value } }, children)
}
/** The composer of one chat, over its draft. */
const composer = (props: ComponentProps<typeof ChatMessageComposer>, value?: Partial<ChatContextValue>) =>
  createElement(Drafts, { value }, createElement(ChatMessageComposer, { chatId: 'chat', ...props }))
describe('ChatMessageComposer', () => {
  it.each([true, false])('focuses the composer when a quote is attached (phone=%s)', async (mobile) => {
    mobileShellState.enabled = mobile
    const onSend = vi.fn(async () => {})
    await harness.render(createElement(ChatMessageComposer, { onSend }))
    const source = document.createTextNode('Beta')
    document.body.append(source)
    const range = document.createRange(); range.selectNodeContents(source)
    window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(range)
    await harness.render(createElement(ChatMessageComposer, { onSend,
      quoteContent: { messageId: 'source-1', senderName: 'Ada', content: 'Beta', source: message({ id: 'source-1' }) },
    }))
    const editor = container.querySelector('[contenteditable]')!
    await vi.waitFor(() => expect(document.activeElement).toBe(editor))
    source.remove()
  })

  it.each([false, true])('sends a selected excerpt in the existing quote format while preserving its message ID (phone=%s)', async mobile => {
    mobileShellState.enabled = mobile
    const onSend = vi.fn(async () => {})
    await harness.render(createElement(ChatMessageComposer, {
      onSend,
      quoteContent: { messageId: 'source-1', senderName: 'Ada', content: 'Beta paragraph\n\nFirst item', originalContent: 'Alpha paragraph\n\nBeta paragraph\n\nFirst item', source: message({ id: 'source-1' }) },
    }))
    await flush()
    await typeInComposer('Please explain this part.')
    await clickSend()
    expect(onSend).toHaveBeenCalledWith('> [Ada]: Beta paragraph\n> \n> First item\n\nPlease explain this part.', expect.objectContaining({ replyToMessageId: 'source-1' }))
  })

  it.each([false, true])('sends an image-only reply with its source message ID (phone=%s)', async mobile => {
    mobileShellState.enabled = mobile
    const onSend = vi.fn(async () => {})
    const onSendAttachments = vi.fn(async () => {})
    const onQuoteConsumed = vi.fn()
    await harness.render(composer({ onSend, onSendAttachments, onQuoteConsumed,
      chatId: 'group-1', isGroupChat: true, currentUserId: 'me',
      quoteContent: { messageId: 'source-image', senderName: 'Ada', content: '[Attachment]', source: message({ id: 'source-image' }) },
    }))
    const image = new File(['png'], 'annotated.png', { type: 'image/png' })
    const input = container.querySelector('input[type="file"]') as HTMLInputElement
    Object.defineProperty(input, 'files', { configurable: true, value: [image] })
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })) })
    await clickSend()
    expect(onSendAttachments).toHaveBeenCalledExactlyOnceWith([image], expect.objectContaining({ replyToMessageId: 'source-image', isWhisper: false }))
    expect(onSend).not.toHaveBeenCalled()
    expect(onQuoteConsumed).toHaveBeenCalledOnce()
    expect(container.querySelectorAll('[data-slot="composer-attachment"]')).toHaveLength(0)
  })
  it('keeps touch Enter for a new line and sends only through the visible control', async () => {
    mobileShellState.enabled = true
    const onSend = vi.fn<(content: string) => Promise<void>>(async () => {})
    await harness.render(createElement(ChatMessageComposer, { onSend }))
    const textarea = container.querySelector('[contenteditable]') as HTMLElement
    await act(async () => {
      writeComposer(textarea, '手机输入')
    })
    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    await act(async () => { textarea.dispatchEvent(enter) })
    expect(enter.defaultPrevented).toBe(true)
    expect(textarea.querySelector('br')).not.toBeNull()
    expect(onSend).not.toHaveBeenCalled()
    expect(readComposer(textarea)).toBe('手机输入')
    expect(textarea.getAttribute('enterkeyhint')).toBe('enter')
    const send = container.querySelector('button[aria-label="发送消息"]') as HTMLButtonElement
    await act(async () => { send.click() })
    expect(onSend).toHaveBeenCalledTimes(1)
    expect(onSend.mock.calls[0]?.[0]).toBe('手机输入')
  })
  it('switches composer chrome without changing the draft or command token', async () => {
    await harness.render(createElement(ChatMessageComposer, { onSend: vi.fn(async () => {}) }))
    await flush()
    const textarea = container.querySelector('[contenteditable]') as HTMLElement
    await act(async () => {
      writeComposer(textarea, '用户草稿 /clear')
    })
    expect(textarea.getAttribute('data-placeholder')).toBe('发送消息…')
    await act(async () => {
      setLocalePreference('en-US')
    })
    expect(textarea.getAttribute('data-placeholder')).toBe('Write a message…')
    expect(readComposer(textarea)).toBe('用户草稿 /clear')
    expect(container.querySelector('button[aria-label="Send message"]')).not.toBeNull()
  })
  // @@@6200 “Typing writes only the text”: every edit must reach the draft exactly once. The toolbar
  // subscribes to text shape, so ordinary keys can skip rendering. A trailing state write can still
  // cause nested updates (#185) during fast typing; drain each key before measuring both counts.
  it('#6200 a keystroke saves once — no state write trails the input', async () => {
    const keepDraft = vi.fn()
    let commits = 0
    await harness.render(createElement(ChatStoreProvider, { value: chatStore({ keepDraft }) },
      createElement(Profiler, { id: 'composer', onRender: () => { commits += 1 } },
        createElement(ChatMessageComposer, { chatId: 'chat', onSend: vi.fn(async () => {}) }))))
    await flush()
    // Mounting leaves one frame callback: the prompt editor reports its mention menu closed on the next frame,
    // a same-value state write that still commits once with nothing rendered. When that frame comes depends on
    // the clock, so without this wait it lands in whichever key is being counted. Wait for the frame itself.
    await act(() => new Promise<void>((resolve) => { requestAnimationFrame(() => resolve()) }))
    const textarea = container.querySelector('[contenteditable]') as HTMLElement
    const perKey: number[] = []
    for (const value of ['h', 'he', 'hel', 'hell', 'hello']) {
      const before = commits
      const saved = keepDraft.mock.calls.length
      await act(async () => {
        writeComposer(textarea, value)
      })
      await flush()
      perKey.push(keepDraft.mock.calls.length - saved)
      expect(keepDraft).toHaveBeenLastCalledWith('chat', value)
      expect(commits - before).toBeLessThanOrEqual(1)
    }
    expect(perKey).toEqual([1, 1, 1, 1, 1])
    expect(readComposer(textarea)).toBe('hello')
  })
  it('revokes pending image preview urls when unmounted', async () => {
    await harness.render(composer({ onSend: vi.fn(async () => {}) }))
    const input = container.querySelector('input[type="file"]') as HTMLInputElement | null
    expect(input).not.toBeNull()
    const file = new File(['image'], 'avatar.png', { type: 'image/png' })
    Object.defineProperty(input, 'files', {
      configurable: true,
      value: [file],
    })
    await act(async () => {
      input?.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await flush()
    expect(URL.createObjectURL).toHaveBeenCalledWith(file)
    const revokeObjectURL = vi.mocked(URL.revokeObjectURL)
    harness.cleanup()
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:gugu-preview')
  })
  it('restores pending attachments and reports send failures', async () => {
    const file = new File(['image'], 'avatar.png', { type: 'image/png' })
    const onSendAttachments = vi.fn(async () => {
      throw new Error('upload denied /Users/test/private sk-synthetic-secret\nstack detail')
    })
    await harness.render(composer({
      onSend: vi.fn(async () => {}),
      onSendAttachments,
    }))
    const input = container.querySelector('input[type="file"]') as HTMLInputElement | null
    expect(input).not.toBeNull()
    Object.defineProperty(input, 'files', {
      configurable: true,
      value: [file],
    })
    await act(async () => {
      input?.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await flush()
    // A picture sits in the words (an inline chip), not on the strip.
    expect(container.querySelectorAll('[data-inline-image-id]')).toHaveLength(1)
    const sendButton = Array.from(container.querySelectorAll('button')).find((button) => button.getAttribute('aria-label') === '发送消息')
    expect(sendButton).toBeDefined()
    await act(async () => {
      sendButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await Promise.resolve()
    })
    await flush()
    expect(onSendAttachments).toHaveBeenCalledWith([file], { toUserIds: [], isWhisper: false })
    expect(container.querySelectorAll('[data-inline-image-id]')).toHaveLength(1)
    expect(URL.createObjectURL).toHaveBeenCalledOnce()
    expect(URL.revokeObjectURL).not.toHaveBeenCalled()
    await harness.render(null)
    expect(URL.revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:gugu-preview')
    expect(noticeMock).toHaveBeenCalledWith(expect.objectContaining({ title: '图片 avatar.png 发送失败：发送未完成，请稍后重新发送', tier: 'error', key: expect.any(String) }))
    expect(sendErrorLog).toHaveBeenCalledWith(expect.objectContaining({ error: 'upload denied /Users/test/private sk-synthetic-secret\nstack detail' }), 'message send failed')
  })
  it.each([false, true])('#2581 four screenshots and text are one composer send (phone=%s)', async mobile => {
    mobileShellState.enabled = mobile
    const files = Array.from({ length: 4 }, (_, index) => new File(['png'], `screen-${index}.png`, { type: 'image/png' }))
    const onSendAttachments = vi.fn(async (_files: File[], _opts?: unknown) => 'last-file-row')
    const onSend = vi.fn(async () => {})
    await harness.render(composer({ onSend, onSendAttachments, chatId: 'group-1', isGroupChat: true, currentUserId: 'me' }))
    const input = container.querySelector('input[type="file"]') as HTMLInputElement
    Object.defineProperty(input, 'files', { configurable: true, value: files })
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })) })
    // The phone keeps its photo tiles; on desktop the pictures are in the words, so the text goes after them.
    if (mobile) await typeInComposer('你看看')
    else { await act(async () => { appendToComposer(container.querySelector('[contenteditable]'), '你看看') }); await flush() }
    await clickSend()
    // One message as typed: the pictures as its files, the words (without the pictures' places) as its caption.
    expect(onSendAttachments).toHaveBeenCalledExactlyOnceWith(files, expect.objectContaining({ caption: '你看看' }))
    expect(onSend, 'no separate text message').not.toHaveBeenCalled()
    expect(readComposer(container.querySelector('[contenteditable]'))).toBe('')
    expect(container.querySelectorAll('[data-slot="composer-attachment"]')).toHaveLength(0)
  })
  it('#2188 files that did not become rows all return to the draft with the unsent text', async () => {
    const first = new File(['a'], 'first.txt', { type: 'text/plain' })
    const second = new File(['b'], 'second.txt', { type: 'text/plain' })
    const onSendAttachments = vi.fn<(files: File[], opts?: unknown) => Promise<string | undefined>>(async () => { throw new Error('staging refused') })
    const onSend = vi.fn(async () => {})
    await harness.render(composer({ onSend, onSendAttachments }))
    const input = container.querySelector('input[type="file"]') as HTMLInputElement
    Object.defineProperty(input, 'files', { configurable: true, value: [first, second] })
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })) })
    await typeInComposer('text never attempted')
    await clickSend()
    const chips = container.querySelectorAll('[data-slot="composer-attachment"]')
    expect(chips, 'both files return to the draft').toHaveLength(2)
    expect(chips[0].textContent).toContain('first.txt')
    expect(chips[1].textContent).toContain('second.txt')
    expect(readComposer(container.querySelector('[contenteditable]')), 'the unattempted text stays recoverable').toBe('text never attempted')
    expect(onSend, 'the text half never ran').toHaveBeenCalledTimes(0)
    expect(noticeMock).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ title: '2 个文件发送失败：发送未完成，请稍后重新发送' }))
    const failureFiles = renderToStaticMarkup(createElement(Fragment, null, noticeMock.mock.calls[0][0].description))
    expect(failureFiles).toContain('first.txt')
    expect(failureFiles).toContain('second.txt')
    onSendAttachments.mockResolvedValueOnce('second-row')
    await clickSend()
    expect(onSendAttachments.mock.calls[1]?.[0], 'retry sends the same files, in order').toEqual([first, second])
    expect(onSendAttachments.mock.calls[1]?.[1], 'and the text with them (#2581)').toEqual(expect.objectContaining({ caption: 'text never attempted' }))
    expect(onSend).not.toHaveBeenCalled()
  })
  it('uses disabled placeholder and hover hint independently', async () => {
    await harness.render(createElement(ChatMessageComposer, {
      onSend: vi.fn(async () => {}),
      disabled: true,
      disabledReason: 'Agent 正在激活，完成后可发送消息',
      placeholder: 'Agent 正在激活中，稍后即可对话…',
    }))
    const textarea = container.querySelector(`[data-testid="${AUTOMATION_TEST_IDS.chatComposer}"]`) as HTMLElement | null
    expect(textarea).not.toBeNull()
    expect(textarea?.getAttribute('aria-disabled')).toBe('true')
    expect(textarea?.getAttribute('data-placeholder')).toBe('Agent 正在激活中，稍后即可对话…')
    expect(textarea?.closest('[data-chat-composer-host]')?.getAttribute('title')).toBe('Agent 正在激活，完成后可发送消息')
    const sendButton = Array.from(container.querySelectorAll('button')).find((button) => button.getAttribute('aria-label') === '发送消息')
    expect(sendButton).toBeDefined()
    expect(sendButton?.disabled).toBe(true)
    expect(sendButton?.getAttribute('aria-label')).toBe('发送消息')
  })
  // @@@at-mention-draft (#951) / @@@draft-attachment (#1872) - words, @s and queued files round-trip through the draft store.
  function StatefulHost({ chatId, onSend, onSendAttachments, groupMembers = [] }: { chatId: string; onSend: (c: string, o?: unknown) => Promise<void>; onSendAttachments?: (files: File[], opts?: unknown) => Promise<void>; groupMembers?: GroupRosterCandidate[] }) {
    return composer({ onSend, onSendAttachments, chatId, isGroupChat: true, groupMembers })
  }
  function rosterMember(id: string, name: string, type: 'human' | 'agent' = 'human'): GroupRosterCandidate {
    return { id, name, type }
  }
  async function typeInComposer(value: string) {
    const textarea = container.querySelector('[contenteditable]') as HTMLElement
    await act(async () => {
        writeComposer(textarea, value)
    })
    await flush()
  }
  async function clickMentionOption(name: string) {
    const option = Array.from(document.body.querySelectorAll('[role="option"]')).find((el) => el.textContent?.includes(name))
    expect(option, `mention option "${name}" should be in the picker`).toBeTruthy()
    await act(async () => {
      option!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    })
    await flush()
  }
  async function clickSend() {
    const sendButton = Array.from(container.querySelectorAll('button')).find((b) => b.getAttribute('aria-label') === '发送消息')
    await act(async () => {
      sendButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await Promise.resolve()
    })
    await flush()
  }
  async function pressEnter() {
    const textarea = container.querySelector('[contenteditable]') as HTMLElement
    await act(async () => {
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      await Promise.resolve()
    })
  }
  it('a second Enter while a batch is in flight does not resend the same attachments', async () => {
    let finish: () => void = () => {}
    const beforeSend = vi.fn(() => new Promise<void>((resolve) => { finish = resolve }))
    const onSendAttachments = vi.fn(async () => {})
    await harness.render(composer({ onSend: vi.fn(async () => {}), onSendAttachments, beforeSend }))
    const input = container.querySelector('input[type="file"]') as HTMLInputElement
    Object.defineProperty(input, 'files', { configurable: true, value: [new File(['a'], 'a.txt', { type: 'text/plain' })] })
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })) })
    await pressEnter()
    await pressEnter()
    await act(async () => { finish(); await Promise.resolve() })
    await flush()
    expect(beforeSend).toHaveBeenCalledTimes(1)
    expect(onSendAttachments).toHaveBeenCalledTimes(1)
  })
  it('a failed send merges back into a draft typed while it was in flight instead of overwriting it', async () => {
    let rejectSend: (e: Error) => void = () => {}
    const onSendAttachments = vi.fn(() => new Promise<void>((_, reject) => { rejectSend = reject }))
    await harness.render(composer({ onSend: vi.fn(async () => {}), onSendAttachments }))
    const input = container.querySelector('input[type="file"]') as HTMLInputElement
    Object.defineProperty(input, 'files', { configurable: true, value: [new File(['a'], 'first.txt', { type: 'text/plain' })] })
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })) })
    await typeInComposer('first words')
    await clickSend()
    Object.defineProperty(input, 'files', { configurable: true, value: [new File(['b'], 'added-mid-send.txt', { type: 'text/plain' })] })
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })) })
    await typeInComposer('typed mid-send')
    await act(async () => { rejectSend(new Error('upload denied')); await Promise.resolve() })
    await flush()
    const chips = container.querySelectorAll('[data-slot="composer-attachment"]')
    expect(Array.from(chips).map((chip) => chip.textContent)).toEqual([
      expect.stringContaining('first.txt'),
      expect.stringContaining('added-mid-send.txt'),
    ])
    expect(readComposer(container.querySelector('[contenteditable]'))).toBe('first words\ntyped mid-send')
  })
  it('#1872 a send that fails after switching chats restores into the ORIGINAL chat, not the active one', async () => {
    let rejectSend: (e: Error) => void = () => {}
    const onSendAttachments = vi.fn(() => new Promise<void>((_, reject) => { rejectSend = reject }))
    const chips = () => container.querySelectorAll('[data-slot="composer-attachment"]')
    await harness.render(createElement(StatefulHost, { chatId: 'chat-a', onSend: vi.fn(async () => {}), onSendAttachments }))
    await flush()
    const input = container.querySelector('input[type="file"]') as HTMLInputElement
    Object.defineProperty(input, 'files', { configurable: true, value: [new File(['secret'], 'secret.txt', { type: 'text/plain' })] })
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })) })
    await flush()
    expect(chips()).toHaveLength(1)
    await clickSend()
    expect(onSendAttachments).toHaveBeenCalledTimes(1)
    expect(chips(), 'optimistic clear emptied the composer').toHaveLength(0)
    await harness.render(createElement(StatefulHost, { chatId: 'chat-b', onSend: vi.fn(async () => {}), onSendAttachments }))
    await flush()
    await act(async () => { rejectSend(new Error('upload denied')); await Promise.resolve() })
    await flush()
    expect(chips(), 'failed send must not leak into the now-active chat-b').toHaveLength(0)
    expect(noticeMock).toHaveBeenCalledWith(expect.objectContaining({ title: expect.stringContaining('发送失败：发送未完成，请稍后重新发送'), tier: 'error', key: expect.any(String) }))
    await harness.render(createElement(StatefulHost, { chatId: 'chat-a', onSend: vi.fn(async () => {}), onSendAttachments }))
    await flush()
    expect(chips(), 'failed send is recoverable in its original chat-a').toHaveLength(1)
  })
  it('a send failing after the user came back and drafted anew merges into that draft instead of overwriting it', async () => {
    let rejectSend: (e: Error) => void = () => {}
    const onSendAttachments = vi.fn(() => new Promise<void>((_, reject) => { rejectSend = reject }))
    const chips = () => container.querySelectorAll('[data-slot="composer-attachment"]')
    const render = async (chatId: string) => {
      await harness.render(createElement(StatefulHost, { chatId, onSend: vi.fn(async () => {}), onSendAttachments }))
      await flush()
    }
    const attach = async (name: string) => {
      const input = container.querySelector('input[type="file"]') as HTMLInputElement
      Object.defineProperty(input, 'files', { configurable: true, value: [new File(['x'], name, { type: 'text/plain' })] })
      await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })) })
      await flush()
    }
    await render('chat-a')
    await attach('first.txt')
    await typeInComposer('first words')
    await clickSend()
    await render('chat-b')
    await render('chat-a')
    await attach('second.txt')
    await typeInComposer('second words')
    await render('chat-b')
    await act(async () => { rejectSend(new Error('upload denied')); await Promise.resolve() })
    await flush()
    await render('chat-a')
    expect(Array.from(chips()).map((chip) => chip.textContent)).toEqual([
      expect.stringContaining('first.txt'),
      expect.stringContaining('second.txt'),
    ])
    expect(readComposer(container.querySelector('[contenteditable]'))).toBe('first words\nsecond words')
  })
  it('#2581 a send of files and text that fails before its files are rows returns both to the ORIGINAL chat', async () => {
    let rejectSend: (e: Error) => void = () => {}
    const onSendAttachments = vi.fn((_files: File[], _opts?: unknown) => new Promise<void>((_, reject) => { rejectSend = reject }))
    const onSend = vi.fn(async () => {})
    const chips = () => container.querySelectorAll('[data-slot="composer-attachment"]')
    await harness.render(createElement(StatefulHost, { chatId: 'chat-a', onSend, onSendAttachments }))
    await flush()
    const input = container.querySelector('input[type="file"]') as HTMLInputElement
    Object.defineProperty(input, 'files', { configurable: true, value: [new File(['sent'], 'sent.txt', { type: 'text/plain' })] })
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })) })
    await typeInComposer('unsent text')
    await clickSend()
    expect(onSendAttachments).toHaveBeenCalledExactlyOnceWith([expect.any(File)], expect.objectContaining({ caption: 'unsent text' }))
    expect(onSend).not.toHaveBeenCalled()
    expect(chips(), 'optimistic clear emptied chat-a while the send is in flight').toHaveLength(0)
    await harness.render(createElement(StatefulHost, { chatId: 'chat-b', onSend, onSendAttachments }))
    await flush()
    await act(async () => { rejectSend(new Error('staging refused')); await Promise.resolve() })
    await flush()
    expect(readComposer(container.querySelector('[contenteditable]'))).toBe('')
    expect(chips(), 'nothing leaks into chat-b').toHaveLength(0)
    await harness.render(createElement(StatefulHost, { chatId: 'chat-a', onSend, onSendAttachments }))
    await flush()
    expect(readComposer(container.querySelector('[contenteditable]'))).toBe('unsent text')
    expect(chips(), 'the file that never became a row comes back with its text').toHaveLength(1)
  })
  it('#951 token-boundary: typing @Bobby routes to Bobby, never Bob (no substring misroute)', async () => {
    const groupMembers = [rosterMember('u-bob', 'Bob'), rosterMember('u-bobby', 'Bobby')]
    const onSend = vi.fn(async () => {})
    await harness.render(createElement(StatefulHost, { chatId: 'group-1', onSend, groupMembers }))
    await flush()
    await typeInComposer('@Bob')
    await clickMentionOption('Bob') // picks Bob → mentionTargets=[u-bob], text "@Bob "
    await typeInComposer('@Bobby ')
    await clickSend()
    // @@@1703: a typed @Bobby now resolves to the real member at send time (whole-token match) → u-bobby.
    expect(onSend).toHaveBeenCalledWith('@Bobby', expect.objectContaining({ toUserIds: ['u-bobby'] }))
  })
  it('#6819 a pick of Claude lapses once the text reads @Claude 2 (longest match, as send routing reads it)', async () => {
    const groupMembers = [rosterMember('u-claude', 'Claude'), rosterMember('u-claude-2', 'Claude 2')]
    const onSend = vi.fn(async () => {})
    await harness.render(createElement(StatefulHost, { chatId: 'group-1', onSend, groupMembers }))
    await flush()
    await typeInComposer('@Claude')
    await clickMentionOption('Claude')
    expect(readComposer(container.querySelector('[contenteditable]'))).toBe('@Claude ')
    await typeInComposer('@Claude 2 ')
    await clickSend()
    expect(onSend).toHaveBeenCalledWith('@Claude 2', expect.objectContaining({ toUserIds: ['u-claude-2'] }))
  })
  it('C1 会话就绪不挡上屏:输入框立刻清空、onSend 立刻被调,就绪交给投递前置', async () => {
    const readiness = new Promise<void>(() => {}) // 模拟重开会话:永远没就绪
    const beforeSend = vi.fn(() => readiness)
    const onSend = vi.fn(async () => {})
    await harness.render(createElement(ChatMessageComposer, { onSend, beforeSend, chatId: 'dm-agent' }))
    await typeInComposer('你好')
    await clickSend()
    expect(readComposer(container.querySelector('[contenteditable]')), '输入框不等会话就绪').toBe('')
    expect(onSend).toHaveBeenCalledTimes(1)
    expect(onSend).toHaveBeenCalledWith('你好', expect.objectContaining({ beforeDeliver: beforeSend }))
    expect(beforeSend, '文字消息的就绪由 outbox 在投递前 await,composer 不自己挡').not.toHaveBeenCalled()
  })
  it.each(['deleted', 'unknown', 'comments', 'attachment', 'mixed', 'screenshot'] as const)('reads three quoted passages back with %s', async mode => {
    const chatId = 'multi-' + mode
    const notes = sessionAnnotations.forConversation({ kind: 'chat', chatId })
    const onSend = vi.fn<ComponentProps<typeof ChatMessageComposer>['onSend']>(async () => {})
    const onSendAttachments = vi.fn<NonNullable<ComponentProps<typeof ChatMessageComposer>['onSendAttachments']>>(async () => {})
    let pick!: ReturnType<typeof useMessageQuote>['onQuote']
    const Composer = () => {
      const { quote, onQuote } = useMessageQuote(chatId, id => id === 'ada' ? 'Ada' : '', [])
      pick = onQuote
      return createElement(ChatMessageComposer, { onSend, onSendAttachments, chatId, quoteContent: quote, currentUserId: 'me' })
    }
    try {
      await harness.render(createElement(AuthContext.Provider, { value: { user: { id: 'me' }, status: 'authenticated' } as never },
        createElement(Drafts, null, createElement(Composer))))
      await act(async () => {
        for (const word of ['first', 'second', 'third']) {
          const sender = word !== 'second' ? 'ada' : mode === 'deleted' ? null : mode === 'unknown' ? 'unknown' : 'ada'
          pick(message({ id: word, chat_id: chatId, sender_user_id: sender, content: word }),
            { originalContent: word + ' extra', anchor: { itemId: word, start: 0, raw: word } })
        }
        if (mode === 'screenshot') {
          notes.add({ kind: 'browser', browserId: 'page', url: 'https://example.org', selector: null, targetPath: null,
            rect: { x: 0, y: 0, width: 10, height: 10 }, viewport: { width: 800, height: 600, scrollX: 0, scrollY: 0 },
            text: 'Page', annotation: 'Existing screenshot', screenshot: new File(['image'], 'marked-7.png') }, 7)
        }
        if (mode === 'comments' || mode === 'mixed') {
          for (const n of [1, 2]) notes.add({ kind: 'file', file: { name: 'note.md', target: 'note.md' }, places: [], annotation: 'note ' + n })
        }
      })
      const labels = [...container.querySelectorAll('.gg-quote-number')].map(el => Number(el.textContent))
      if (mode === 'screenshot') {
        expect(labels).toEqual([8, 9, 10, 7])
        expect(container.querySelector('[data-composer-annotations] .gg-quote-locate')?.textContent).toBe('7Existing screenshot')
      }
      if (mode === 'comments' || mode === 'mixed') expect(labels).toEqual([3, 4, 5])
      if (mode === 'attachment') {
        const input = container.querySelector<HTMLInputElement>('input[type="file"]')!
        Object.defineProperty(input, 'files', { value: [new File(['test'], 'note.txt', { type: 'text/plain' })] })
        await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })) })
      } else if (mode !== 'comments') await typeInComposer('Question')
      await clickSend()
      expect(onSend.mock.calls.length + onSendAttachments.mock.calls.length).toBe(1)
      const file = onSendAttachments.mock.calls[0]?.[1]
      const opts = file ?? onSend.mock.calls[0]?.[1]
      expect(opts?.replyToMessageId).toBe('first')
      const item = messageItemFromRow({ id: 'out', chat_id: chatId, sender_user_id: 'me',
        content_type: file ? 'attachment' : 'text', annotations: opts?.annotations, reply_to_message_id: opts?.replyToMessageId,
        content: file ? attachmentEnvelope('note.txt', 4, 'text/plain', file.caption) : onSend.mock.calls[0]![0] }, 'me')!
      expect(item.unreadable).toBeUndefined()
      const citations = item.annotations ?? []
      const excerpts = [item.content, ...citations.map(a => a.source?.excerpt)].join(' ')
      for (const word of ['first', 'second', 'third']) expect(excerpts).toContain(word)
      expect(excerpts).not.toContain('extra')
      if (mode === 'deleted' || mode === 'unknown') expect(citations[0]?.target).toBe('未知成员')
      if (mode === 'screenshot') {
        expect(citations.map(a => a.number)).toEqual(labels)
        expect(citations.at(-1)?.promptText).toContain('marked-7.png')
      }
      if (mode === 'comments' || mode === 'attachment') {
        expect(citations.slice(0, 3).map(a => a.number)).toEqual(labels)
        expect(citations.slice(0, 3).map(a => a.source?.kind === 'chat' && a.source.messageId)).toEqual(['first', 'second', 'third'])
      }
      expect(new Set(citations.map(a => a.number)).size).toBe(citations.length)
      if (mode === 'mixed' || mode === 'comments') expect(citations.filter(a => a.comment).map(a => a.number)).toEqual([1, 2])
    } finally { await act(async () => notes.clear()) }
  })

  /** The composer as the panel draws it: the app's own draft store, and replies picked the way the panel picks them. */
  async function renderReplying(onSend: () => Promise<void>, source: ReturnType<typeof message>) {
    let reply!: () => void
    const Composer = () => {
      const { quote, setQuote, onQuote } = useMessageQuote('group-1', () => 'Ada', [])
      reply = () => onQuote(source)
      return createElement(ChatMessageComposer, {
        onSend, chatId: 'group-1', isGroupChat: true, currentUserId: 'me', groupMembers: [rosterMember('ada', 'Ada')],
        quoteContent: quote, onQuoteConsumed: () => setQuote(null),
      })
    }
    const Host = () => createElement(ChatStoreProvider, { value: { ...chatStore(), ...useDraftStore() } }, createElement(Composer))
    await harness.render(createElement(AuthContext.Provider, { value: { user: { id: 'me' }, status: 'authenticated' } as never }, createElement(Host)))
    const pick = async () => { await act(async () => reply()) }
    await pick()
    return pick
  }
  it.each([
    { sender_user_id: 'ada', to_user_ids: ['me'] },
    { sender_user_id: 'me', to_user_ids: ['ada'] },
  ])('replies privately to the original peer for $sender_user_id → $to_user_ids', async (pair) => {
    const onSend = vi.fn(async () => {})
    await renderReplying(onSend, message({ ...pair, id: 'private-source', is_whisper: true }))
    expect(container.textContent).toContain('悄悄话给 Ada')
    await typeInComposer('private reply')
    await clickSend()
    expect(onSend).toHaveBeenCalledWith('private reply', expect.objectContaining({
      toUserIds: ['ada'], isWhisper: true, replyToMessageId: 'private-source',
    }))
  })
  it('requires Send publicly to publish a private reply and defaults a new reply back to private', async () => {
    const onSend = vi.fn(async () => {})
    const source = message({ sender_user_id: 'ada', to_user_ids: ['me'], is_whisper: true })
    const renderQuote = await renderReplying(onSend, source)
    await act(async () => { (container.querySelector('button[aria-label="改为公开发送"]') as HTMLButtonElement).click() })
    await typeInComposer('public reply')
    await clickSend()
    expect(onSend).toHaveBeenLastCalledWith('public reply', expect.objectContaining({ toUserIds: [], replyToMessageId: source.id }))
    expect(onSend).toHaveBeenLastCalledWith('public reply', expect.not.objectContaining({ isWhisper: true }))
    await renderQuote()
    expect(container.querySelector('button[aria-label="改为公开发送"]')).not.toBeNull()
    await typeInComposer('private again')
    await clickSend()
    expect(onSend).toHaveBeenLastCalledWith('private again', expect.objectContaining({ toUserIds: ['ada'], isWhisper: true }))
  })
  it('does not send a reply whose original privacy metadata is unavailable', async () => {
    const onSend = vi.fn(async () => {})
    await harness.render(createElement(ChatMessageComposer, {
      onSend, quoteContent: { messageId: 'missing', senderName: 'Ada', content: 'unavailable' },
    }))
    expect(container.querySelector('[data-chat-composer-host]')?.getAttribute('title')).toContain('原消息不可用')
    expect(container.querySelector('[contenteditable]')?.getAttribute('contenteditable')).toBe('false')
    expect(onSend).not.toHaveBeenCalled()
  })
  it.each([
    { currentUserId: undefined, sender_user_id: 'ada' },
    { currentUserId: 'me', sender_user_id: null },
  ])('disables private replies when the pair cannot be resolved: $sender_user_id / $currentUserId', async ({ currentUserId, sender_user_id }) => {
    const onSend = vi.fn(async () => {})
    await harness.render(createElement(ChatMessageComposer, {
      onSend, currentUserId,
      quoteContent: { messageId: 'unavailable-private-source', senderName: 'Ada', content: 'private',
        source: message({ sender_user_id, to_user_ids: ['me'], is_whisper: true }) },
    }))
    expect(container.querySelector('[data-chat-composer-host]')?.getAttribute('title')).toContain('原消息不可用')
    expect(container.querySelector('[contenteditable]')?.getAttribute('contenteditable')).toBe('false')
    expect(onSend).not.toHaveBeenCalled()
  })
  it('sends a draft kept private to a peer as a whisper without any reply, and drops that audience after sending', async () => {
    const onSend = vi.fn(async () => {})
    let draftWhispers: Record<string, string> = { 'group-1': 'ada' }
    const setDraftWhisper = vi.fn((chatId: string, userId: string | null) => { draftWhispers = { ...draftWhispers }; if (userId) draftWhispers[chatId] = userId; else delete draftWhispers[chatId] })
    const takeDraftAudience = vi.fn((chatId: string) => { const whisper = draftWhispers[chatId]; setDraftWhisper(chatId, null); return { whisper } })
    const renderComposer = () => harness.render(createElement(ChatStoreProvider, { value: { ...chatStore(), draftWhispers, setDraftWhisper, takeDraftAudience } },
      createElement(ChatMessageComposer, { onSend, chatId: 'group-1', isGroupChat: true, currentUserId: 'me', groupMembers: [rosterMember('ada', 'Ada')] })))
    await renderComposer()
    expect(container.textContent).toContain('悄悄话给 Ada')
    expect(container.querySelector('[data-testid="quote-thumb"]')).toBeNull()
    await typeInComposer('annotated')
    await clickSend()
    expect(onSend).toHaveBeenCalledWith('annotated', expect.objectContaining({ toUserIds: ['ada'], isWhisper: true, replyToMessageId: null }))
    expect(takeDraftAudience).toHaveBeenCalledWith('group-1')
    await renderComposer()
    expect(container.textContent).not.toContain('悄悄话给 Ada')
  })
  it('preserves the reply id when whisper mode was selected manually', async () => {
    const onSend = vi.fn(async () => {})
    await harness.render(createElement(ChatStoreProvider, { value: { ...chatStore(), draftWhispers: { 'group-1': 'ada' } } }, createElement(ChatMessageComposer, {
      onSend, chatId: 'group-1', currentUserId: 'me',
      quoteContent: { messageId: 'public-source', senderName: 'Ada', content: 'public', source: message({ is_whisper: false }) },
    })))
    await typeInComposer('manual private reply')
    await clickSend()
    expect(onSend).toHaveBeenCalledWith('manual private reply', expect.objectContaining({ toUserIds: ['ada'], isWhisper: true, replyToMessageId: 'public-source' }))
  })
  it('#1641 preserves @, reply, whisper, DM, and @all routing precedence', async () => {
    const agent = rosterMember('agent-codex', 'Codex 8', 'agent')
    const onSend = vi.fn(async () => {})
    const render = async (props: Record<string, unknown>, whisperTo?: string) => {
      const draftWhispers: Record<string, string> = whisperTo ? { 'group-1': whisperTo } : {}
      await harness.render(createElement(ChatStoreProvider, { value: { ...chatStore(), draftWhispers } }, createElement(ChatMessageComposer, {
        onSend,
        chatId: 'group-1',
        isGroupChat: true,
        groupMembers: [agent],
        ...props,
      })))
      await flush()
    }
    await render({})
    await typeInComposer('@Codex 8 请检查')
    await clickSend()
    expect(onSend).toHaveBeenLastCalledWith('@Codex 8 请检查', expect.objectContaining({
      toUserIds: ['agent-codex'],
      replyToMessageId: null,
    }))
    await render({ quoteContent: { messageId: 'message-1', senderName: 'Codex 8', content: '原消息', source: message({ id: 'message-1' }) } })
    await typeInComposer('Codex 8 收到')
    await clickSend()
    expect(onSend).toHaveBeenLastCalledWith('Codex 8 收到', expect.objectContaining({
      toUserIds: [],
      replyToMessageId: 'message-1',
    }))
    await render({}, 'human-private')
    await typeInComposer('Codex 8 这条只发给人类')
    await clickSend()
    expect(onSend).toHaveBeenLastCalledWith('Codex 8 这条只发给人类', expect.objectContaining({
      toUserIds: ['human-private'],
      replyToMessageId: null,
      isWhisper: true,
    }))
    await render({ isGroupChat: false })
    await typeInComposer('Codex 8 这是 DM')
    await clickSend()
    expect(onSend).toHaveBeenLastCalledWith('Codex 8 这是 DM', expect.objectContaining({
      toUserIds: [],
      replyToMessageId: null,
    }))
    await render({})
    await typeInComposer('@所有人 大家看一下')
    await clickSend()
    expect(onSend).toHaveBeenLastCalledWith('@所有人 大家看一下', expect.objectContaining({
      toUserIds: ['*'],
      replyToMessageId: null,
    }))
  })
  it('@@@2104 updates candidates from the subscribed roster without a chat switch', async () => {
    const agentA = rosterMember('a-1', '旧成员', 'agent')
    const agentB = rosterMember('a-2', '新入群 Agent', 'agent')
    const onSend = vi.fn(async () => {})
    await harness.render(createElement(ChatMessageComposer, {
      onSend,
      chatId: 'group-1',
      isGroupChat: true,
      groupMembers: [agentA],
    }))
    await flush()
    const ta = container.querySelector('[contenteditable]') as HTMLElement
    const setVal = (v: string, caret: number) => {
      writeComposer(ta, v)
      selectComposer(ta, caret)
    }
    await act(async () => { setVal('@', 1) })
    await flush()
    expect(document.body.textContent).toContain('旧成员')
    expect(document.body.textContent).not.toContain('新入群 Agent')
    await act(async () => { setVal('', 0) })
    await flush()
    await harness.render(createElement(ChatMessageComposer, {
      onSend,
      chatId: 'group-1',
      isGroupChat: true,
      groupMembers: [agentA, agentB],
    }))
    await flush()
    await act(async () => { setVal('@', 1) })
    await flush()
    expect(document.body.textContent).toContain('新入群 Agent')
  })
  it.each([
    ['offline', '当前离线，可能无法及时回复'],
    ['archived', '对方已归档'],
  ] as const)('#1987 keeps the %s picker warning without a selected-Agent banner', async (status, warning) => {
    const offlineAgent = rosterMember('offline-agent', '设备离线 Agent', 'agent')
    const reachableAgent = rosterMember('reachable-agent', '可对话 Agent', 'agent')
    const onSend = vi.fn(async () => {})
    await harness.render(createElement(ChatMessageComposer, {
      onSend,
      chatId: 'group-1',
      isGroupChat: true,
      groupMembers: [offlineAgent, reachableAgent],
      agentStatuses: { 'offline-agent': status, 'reachable-agent': 'idle' },
    }))
    await flush()
    await typeInComposer('@')
    const offlineOption = Array.from(document.body.querySelectorAll('[role="option"]')).find((el) => el.textContent?.includes('设备离线 Agent'))
    const reachableOption = Array.from(document.body.querySelectorAll('[role="option"]')).find((el) => el.textContent?.includes('可对话 Agent'))
    expect(offlineOption?.textContent).toContain(warning)
    expect(reachableOption?.textContent).not.toContain(warning)
    expect(offlineOption?.querySelector('[data-agent-display-status]')?.getAttribute('data-agent-display-status')).toBe(status)
    expect(reachableOption?.querySelector('[data-agent-display-status]')?.getAttribute('data-agent-display-status')).toBe('idle')
    await act(async () => {
      offlineOption?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    })
    await flush()
    expect(container.querySelector('[data-agent-status-surface="mention-selection"]')).toBeNull()
    const mention = container.querySelector('[data-mention-id="offline-agent"]')
    expect(mention?.textContent).toBe('@设备离线 Agent')
    expect(mention?.getAttribute('title') ?? '').not.toContain(warning)
    expect(container.textContent).not.toContain(warning)
    await clickSend()
    expect(onSend).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('@设备离线 Agent'), expect.objectContaining({ toUserIds: ['offline-agent'] }))
  })
  it('3a a name with a space stays pickable, and picking it closes the popup', async () => {
    const onSend = vi.fn(async (_content: string, _opts?: unknown) => {})
    await harness.render(createElement(ChatMessageComposer, {
      onSend, chatId: 'group-1', isGroupChat: true,
      groupMembers: [rosterMember('a-2', 'Claude 2', 'agent'), rosterMember('a-3', 'gpt-5.4', 'agent')],
    }))
    await flush()
    await typeInComposer('@Claude 2')
    const options = () => Array.from(document.body.querySelectorAll('[role="option"]')).map((el) => el.textContent ?? '')
    expect(options().some((text) => text.includes('Claude 2'))).toBe(true)
    await typeInComposer('@gpt5')
    expect(options().some((text) => text.includes('gpt-5.4'))).toBe(true)
    await typeInComposer('@Claude 2')
    const textarea = container.querySelector('[contenteditable]') as HTMLElement
    await act(async () => { textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
    await flush()
    expect(readComposer(textarea)).toBe('@Claude 2 ')
    await act(async () => { textarea.dispatchEvent(new Event('select', { bubbles: true })) })
    await flush()
    expect(document.body.querySelector('[role="listbox"]')).toBeNull()
  })
  it('ranks loaded group history and inserts the keyboard-selected identity', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 9, 25, 12))
    const onSend = vi.fn(async () => {})
    await harness.render(createElement(ChatMessageComposer, {
      onSend, chatId: 'group-1', isGroupChat: true, currentUserId: 'me',
      groupMembers: [rosterMember('alice', 'Alice', 'human'), rosterMember('atlas', 'Atlas', 'agent')],
      messages: [message({ chat_id: 'group-1', sender_user_id: 'me', to_user_ids: ['atlas'], created_at: '2026-10-25T11:59:00Z' })],
    }))
    await flush()
    await typeInComposer('@a')
    const options = Array.from(document.body.querySelectorAll('[role="option"]'))
    expect(options).toHaveLength(2)
    expect(options[0].querySelector('[data-agent-id="atlas"]')).not.toBeNull()
    expect(options[1].textContent).toContain('Alice')
    await pressEnter()
    expect(readComposer(container.querySelector('[contenteditable]') as HTMLElement)).toBe('@Atlas ')
    await clickSend()
    expect(onSend).toHaveBeenCalledWith('@Atlas', expect.objectContaining({ toUserIds: ['atlas'] }))
  })
  it('#6722 keeps the keyboard-highlighted mention visible beyond the first popup viewport', async () => {
    const members = Array.from({ length: 12 }, (_, index) =>
      rosterMember(`agent-${index}`, `Agent ${index}`, 'agent'))
    await harness.render(createElement(ChatMessageComposer, {
      onSend: vi.fn(async () => {}),
      chatId: 'group-1',
      isGroupChat: true,
      groupMembers: members,
    }))
    await flush()
    await typeInComposer('@')
    // Scrolling the highlighted line into the popup's view needs layout: growing-list-window.test.tsx (Chromium).

    const textarea = container.querySelector('[contenteditable]') as HTMLElement
    await act(async () => {
      for (let index = 0; index < 11; index += 1) {
        textarea.dispatchEvent(new KeyboardEvent('keydown', {
          key: 'ArrowDown',
          bubbles: true,
          cancelable: true,
        }))
      }
    })
    await flush()

    expect(document.body.querySelector('[role="option"][aria-selected="true"]')?.textContent).toContain('Agent 11')

    await pressEnter()
    await flush()
    expect(readComposer(textarea)).toBe('@Agent 11 ')
  })
  it('#6722 keeps a valid highlight when the open mention roster shrinks', async () => {
    const onSend = vi.fn(async () => {})
    const members = Array.from({ length: 5 }, (_, index) =>
      rosterMember(`agent-${index}`, `Agent ${index}`, 'agent'))
    await harness.render(createElement(ChatMessageComposer, {
      onSend,
      isGroupChat: true,
      groupMembers: members,
    }))
    await flush()
    await typeInComposer('@Agent')

    const textarea = container.querySelector('[contenteditable]') as HTMLElement
    await act(async () => {
      for (let index = 0; index < 4; index += 1) {
        textarea.dispatchEvent(new KeyboardEvent('keydown', {
          key: 'ArrowDown',
          bubbles: true,
          cancelable: true,
        }))
      }
    })
    await flush()
    expect(document.body.querySelector('[role="option"][aria-selected="true"]')?.textContent).toContain('Agent 4')

    await harness.render(createElement(ChatMessageComposer, {
      onSend,
      isGroupChat: true,
      groupMembers: members.slice(0, 2),
    }))
    await flush()

    expect(document.body.querySelectorAll('[role="option"]')).toHaveLength(2)
    expect(document.body.querySelector('[role="option"][aria-selected="true"]')?.textContent).toContain('Agent 1')
    await pressEnter()
    await flush()
    expect(readComposer(textarea)).toBe('@Agent 1 ')
  })
  it('3a finds members by pinyin and by the alias the owner gave them', async () => {
    followRendererSession('SIGNED_IN', 'user-1')
    holdContacts('user-1', [{ id: 'u-1', display_name: 'Ada Lovelace', avatar: null, alias: '数学家' }])
    await harness.render(createElement(ChatMessageComposer, {
      onSend: vi.fn(async () => {}), chatId: 'group-1', isGroupChat: true, currentUserId: 'user-1',
      groupMembers: [rosterMember('u-1', 'Ada Lovelace'), rosterMember('u-2', '张三丰')],
    }))
    await flush()
    const options = () => Array.from(document.body.querySelectorAll('[role="option"]')).map((el) => el.textContent ?? '')
    await typeInComposer('@zsf')
    expect(options().some((text) => text.includes('张三丰'))).toBe(true)
    await typeInComposer('@数学')
    expect(options().some((text) => text.includes('数学家'))).toBe(true)
    await pressEnter()
    await flush()
    // The row reads my alias; what is written into the message is the person's own name.
    expect(readComposer(container.querySelector('[contenteditable]') as HTMLElement)).toBe('@Ada Lovelace ')
  })
  it('3a no match keeps the popup with「没有匹配的成员」until the text reads as a sentence', async () => {
    await harness.render(createElement(ChatMessageComposer, {
      onSend: vi.fn(async () => {}), chatId: 'group-1', isGroupChat: true,
      groupMembers: [rosterMember('u-1', 'Ada')],
    }))
    await flush()
    vi.useFakeTimers()
    await typeInComposer('@nobody')
    await act(async () => { await vi.runOnlyPendingTimersAsync() })
    vi.useRealTimers()
    expect(document.body.querySelector('[role="listbox"]')?.textContent).toBe('没有匹配的成员')
    expect(document.body.querySelector('[role="option"]')).toBeNull()
    await typeInComposer('@nobody, hi')
    expect(document.body.querySelector('[role="listbox"]')).toBeNull()
  })
  it('shares attachment chips and preserves the whisper / quote close controls', async () => {
    await harness.render(createElement(Drafts, { value: { draftWhispers: { 'group-1': 'u-1' } } }, createElement(ChatMessageComposer, {
      onSend: vi.fn(async () => {}), chatId: 'group-1',
      quoteContent: { messageId: 'm-1', senderName: 'Ada', content: 'hi' }, onQuoteConsumed: vi.fn(),
    })))
    await flush()
    await act(async () => {
      window.dispatchEvent(new CustomEvent('__chat_composer_attach_files', { detail: { files: [new File(['x'], 'note.txt', { type: 'text/plain' })] } }))
    })
    await flush()
    expect(container.querySelector('[data-slot="composer-attachment"]')?.textContent).toContain('note.txt')
    for (const label of ['改为公开发送', '取消回复']) {
      const button = container.querySelector(`button[aria-label="${label}"]`)
      expect(button?.getAttribute('data-slot'), label).toBe('icon-button')
      expect(button?.getAttribute('data-size'), label).toBe('sm')
    }
  })
})
