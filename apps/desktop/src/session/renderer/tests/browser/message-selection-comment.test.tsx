import { messageItemFromRow } from '@gugu/core/cloud/messageItem'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import type { ChatMessageComposerProps } from '@/components/chat/chatComposerModels'
import { ChatAreaPanel } from '@/components/ChatAreaPanel'
import { ChatStoreProvider } from '@/store/chatContext'
import { i18n } from '@/i18n'
import { SelectionLineLayer } from '@renderer/features/sessions/annotations/selection-line'
import { sessionAnnotations } from '@renderer/features/sessions/annotations/session-annotations'
import { attachmentEnvelope } from '@gugu/core/shared/ui/attachmentModels'
import { chat, chatStore, createReactHarness, displayIdentity, message, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@/i18n/registerMessagingCatalog'
import '@gugu/session-ui/styles/global'
import '@gugu/session-ui/theme/theme.css'
import '@gugu/session-ui/theme/semantic.css'
import '@/styles/tokens.css'
import '@renderer/index.css'

// These use the desktop context menu. The Capacitor shell maps Enter to a newline.
vi.mock('@/platform', async () => ({ platform: { ...(await import('../../../../../../../tests/support/capacitorPlatformTestDouble')).platform, kind: 'web' } }))
vi.mock('@/lib/chat', async original => ({ ...await original<object>(), ...await import('../../../../../../../tests/support/contactsChatServiceTestDouble') }))
vi.mock('@/lib/topics', async original => ({ ...await original<object>(), topicService: { listTopicsOfChat: vi.fn(async () => []) } }))

// Selecting part of a member's message in a group and choosing 评论: the numbered box opens at the selection, and the
// comment joins the chat's draft (its tray counts it) — nothing is sent, and the whole message is not quoted.
const group = chat({ id: 'comment-group', kind: 'group', name: 'Group' } as never)
const MESSAGES = [message({ id: 'm1', chat_id: 'comment-group', sender_user_id: 'ada', seq: 1, content: 'Run the gates before merge, then tag the beta.' })]
let harness: ReturnType<typeof createReactHarness>, layerHost: HTMLDivElement, layer: Root
const draft = () => sessionAnnotations.forConversation({ kind: 'chat', chatId: 'comment-group' })

beforeEach(async () => {
  await i18n.changeLanguage('zh-CN')
  draft().clear()
  layerHost = document.createElement('div')
  document.body.append(layerHost)
  layer = createRoot(layerHost)
  await act(async () => layer.render(<ChatStoreProvider value={chatStore()}><SelectionLineLayer /></ChatStoreProvider>))
})
afterEach(async () => {
  harness.cleanup()
  await act(async () => layer.unmount())
  layerHost.remove()
  draft().clear()
  window.getSelection()?.removeAllRanges()
})

function select(root: Element, words: string): DOMRect {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const at = node.textContent?.indexOf(words) ?? -1
    if (at < 0) continue
    const range = document.createRange()
    range.setStart(node, at); range.setEnd(node, at + words.length)
    window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(range)
    return range.getBoundingClientRect()
  }
  throw new Error(`no "${words}" in the message`)
}

it('comments on part of a message at the selection, into the chat\'s draft', async () => {
  harness = createReactHarness()
  harness.container.style.height = '640px'
  await renderWithAppProviders(harness, <div style={{ height: 640, display: 'flex', flexDirection: 'column' }}><ChatAreaPanel /></div>, {
    auth: { id: 'me' },
    chat: { activeChat: group, activeChatId: 'comment-group', identitiesById: { ada: displayIdentity('ada', { display_name: 'Ada' }) }, messages: MESSAGES } as never,
  })
  await until('the message is drawn', () => !!harness.container.querySelector('[data-msg-id="m1"]'))
  const bubble = harness.container.querySelector<HTMLElement>('[data-msg-id="m1"]')!
  const box = select(bubble, 'Run the gates')
  await act(async () => { (document.elementFromPoint(box.left + 2, box.top + box.height / 2) ?? bubble).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: box.left + 10, clientY: box.bottom + 4 })) })
  await until('the message menu', () => !!document.querySelector('[data-testid="message-action-menu"]'))
  const rows = [...document.querySelectorAll('[role="menuitem"]')].map((row) => row.textContent?.trim())
  expect(rows).toEqual(['复制', '引用', '评论'])
  await act(async () => { await userEvent.click(document.querySelector<HTMLElement>('[data-testid="message-action-comment"]')!) })
  await until('the numbered box at the selection', () => !!document.querySelector('[data-selection-line] [data-annotation-editor]'))
  const line = document.querySelector<HTMLElement>('[data-selection-line]')!
  expect(line.textContent).toContain('1')
  expect(Math.abs(line.getBoundingClientRect().left - box.left)).toBeLessThan(40)
  // The box's input takes the page's selection away; the words being commented on stay marked while it is open.
  const marked = () => [...(CSS.highlights.get('gugu-selection-line') ?? [])].map((range) => range.toString())
  expect(window.getSelection()?.toString()).toBe('')
  expect(marked()).toEqual(['Run the gates'])
  await userEvent.keyboard('Which gates?')
  await userEvent.keyboard('{Enter}')
  await until('the comment joined the draft', () => draft().items.length === 1)
  expect(CSS.highlights.has('gugu-selection-line'), 'saved: the mark goes with the box').toBe(false)
  expect(draft().items[0]).toMatchObject({ kind: 'message', messageId: 'm1', authorId: 'ada', text: 'Run the gates', annotation: 'Which gates?' })
  expect(document.querySelector('[data-selection-line]')).toBeNull()
  await until('the tray counts it', () => harness.container.querySelector('[data-composer-annotations]')?.textContent?.includes('1 条评论') ?? false)
})

// A picture sent with words under it (图在上、字在下): picking some of the words is the same menu as a text message's,
// and 引用 drafts the words picked as the excerpt, not the picture's file name.
it('offers 复制 · 引用 · 评论 on the words under a picture, and quotes only them', async () => {
  harness = createReactHarness()
  harness.container.style.height = '640px'
  const picture = message({ id: 'p1', chat_id: 'comment-group', sender_user_id: 'ada', seq: 1, content_type: 'attachment',
    content: attachmentEnvelope('chart.png', 1234, 'image/png', 'The pro tier needs a second look') } as never)
  await renderWithAppProviders(harness, <div style={{ height: 640, display: 'flex', flexDirection: 'column' }}><ChatAreaPanel /></div>, {
    auth: { id: 'me' },
    chat: { activeChat: group, activeChatId: 'comment-group', identitiesById: { ada: displayIdentity('ada', { display_name: 'Ada' }) }, messages: [picture] } as never,
  })
  await until('the caption is drawn', () => harness.container.querySelector('[data-msg-id="p1"]')?.textContent?.includes('second look') ?? false)
  const bubble = harness.container.querySelector<HTMLElement>('[data-msg-id="p1"]')!
  const box = select(bubble, 'pro tier')
  await act(async () => { (document.elementFromPoint(box.left + 2, box.top + box.height / 2) ?? bubble).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: box.left + 10, clientY: box.bottom + 4 })) })
  await until('the message menu', () => !!document.querySelector('[data-testid="message-action-menu"]'))
  expect([...document.querySelectorAll('[role="menuitem"]')].map((row) => row.textContent?.trim())).toEqual(['复制', '引用', '评论'])
  await act(async () => { await userEvent.click([...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((row) => row.textContent?.trim() === '引用')!) })
  await until('the reply bar quotes the words', () => harness.container.querySelector('[data-chat-composer-host]')?.textContent?.includes('pro tier') ?? false)
  expect(harness.container.querySelector('[data-chat-composer-host]')?.textContent).not.toContain('chart.png')
})

async function quoteIn(id: string, words: string) {
  const row = harness.container.querySelector<HTMLElement>(`[data-msg-id="${id}"]`)!
  const box = select(row, words)
  const target = document.elementFromPoint(box.left + 2, box.top + box.height / 2)!
  await act(async () => { target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: box.left + 2, clientY: box.bottom })) })
  await until('quote menu', () => !!document.querySelector('[data-testid="message-action-menu"]'))
  await userEvent.click([...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent?.trim() === '引用')!)
  await until('quote menu closed', () => !document.querySelector('[data-testid="message-action-menu"]'))
}

it.each(['group', 'dm'] as const)('pairs selected passages with %s messages and sends both sources', async kind => {
  await page.viewport(860, 650)
  harness = createReactHarness()
  const chatId = 'quotes-' + kind
  const groupChat = kind === 'group'
  const activeChat = chat({ id: chatId, kind, name: groupChat ? '周末读书会' : '林夏', peer_user_id: groupChat ? null : 'ada' })
  const sendMessage = vi.fn(async (..._input: Parameters<ChatMessageComposerProps['onSend']>) => undefined)
  const rows = [
    message({ id: 'r1', chat_id: chatId, sender_user_id: 'ada', seq: 1, content: '本周六下午两点开始，大家先留五分钟选一段想分享的文字。' }),
    message({ id: 'r2', chat_id: chatId, sender_user_id: groupChat ? 'bo' : 'ada', seq: 2, content: '讨论时先两人一组，每人讲两分钟，再回到大组交流。' }),
  ]
  harness.container.style.cssText = 'position:fixed;inset:0;display:flex;flex-direction:column;background:var(--bg)'
  const draw = (messages: typeof rows) => renderWithAppProviders(harness, <ChatAreaPanel mobile={false} />, {
    auth: { id: 'me' },
    chat: { activeChat, activeChatId: chatId, sendMessage, messages, identitiesById: {
      ada: displayIdentity('ada', { display_name: '林夏' }), bo: displayIdentity('bo', { display_name: '陈禾' }),
    } },
  })
  await draw(rows)
  const all = (selector: string) => Array.from(harness.container.querySelectorAll<HTMLButtonElement>(selector))
  const marks = () => all('.gg-quote-mark')
  const chips = () => all('.gg-quote-locate')
  await until('both messages render', () => !!harness.container.querySelector('[data-msg-id="r2"]')?.textContent?.includes('每人讲两分钟'))
  await quoteIn('r1', '先留五分钟')
  await until('first excerpt', () => marks().length === 1)
  await quoteIn('r2', '每人讲两分钟')
  await until('second excerpt', () => marks().length === 2)
  expect(chips().map(button => button.textContent)).toEqual(['1先留五分钟', '2每人讲两分钟'])
  await userEvent.click(chips()[1]!)
  expect(document.activeElement).toBe(marks()[1])
  await userEvent.click(marks()[0]!)
  expect(document.activeElement).toBe(chips()[0])
  await userEvent.click(all('.gg-quote-remove')[0]!)
  await until('renumber both ends', () => marks().length === 1 && marks()[0]?.dataset.number === '1')
  expect(chips()[0]!.textContent).toBe('1每人讲两分钟')
  await quoteIn('r1', '先留五分钟')
  await until('add the earlier source again', () => marks().length === 2)
  await page.getByTestId('chat-composer').click()
  await userEvent.keyboard('这两段时间够用吗？')
  if (groupChat) await userEvent.keyboard('{Enter}')
  else await page.getByRole('button', { name: '发送消息', exact: true }).click()
  await until('submitted once', () => sendMessage.mock.calls.length === 1)
  expect(sendMessage).toHaveBeenCalledWith(expect.stringContaining('1 · 每人讲两分钟'), expect.objectContaining({
    replyToMessageId: 'r2', annotations: [expect.objectContaining({ source: { kind: 'chat', chatId, messageId: 'r1', excerpt: '2 · 先留五分钟' } })],
  }))
  expect(sendMessage.mock.calls[0]![0]).not.toContain('再回到大组')
  await until('draft markers consumed', () => !chips().length && !marks().length)

  // Render the exact submitted body and citations as a returned row. The reply preview reads Markdown.
  const [content, options] = sendMessage.mock.calls[0]!
  await draw([...rows, message({ id: 'r3', chat_id: chatId, seq: 3, content, is_mine: true, sender_user_id: 'me',
    reply_to_message_id: options!.replyToMessageId!, reply_to_content: rows[1]!.content,
    reply_to_sender_user_id: rows[1]!.sender_user_id, annotations: options!.annotations })])
  const shown = () => harness.container.querySelector('[data-msg-id="r3"]')
  await until('both passages returned', () => !!shown()?.querySelector('[data-citation-excerpt]'))
  const text = shown()!.textContent!
  expect(text).toContain('1 · 每人讲两分钟')
  expect(text).toContain('2 · 先留五分钟')
  expect(text).toContain('这两段时间够用吗？')
  expect(text).not.toContain('再回到大组')
})

it.each(['comments', 'attachment'] as const)('renders the first selected passage once without a typed reply (%s)', async mode => {
  await page.viewport(860, 750)
  harness = createReactHarness()
  harness.container.style.cssText = 'position:fixed;inset:0;display:flex;flex-direction:column;background:var(--bg)'
  const sendMessage = vi.fn(async (..._input: Parameters<ChatMessageComposerProps['onSend']>) => undefined)
  const sendAttachments = vi.fn(async (..._input: Parameters<NonNullable<ChatMessageComposerProps['onSendAttachments']>>) => undefined)
  const rows = [message({ id: 'a', chat_id: group.id, sender_user_id: 'ada', seq: 1, content: '周六下午开场，先留五分钟给大家准备。' }),
    message({ id: 'b', chat_id: group.id, sender_user_id: null, seq: 2, content: '讨论分两组，每人讲两分钟。' })]
  const draw = (messages: typeof rows) => renderWithAppProviders(harness, <ChatAreaPanel mobile={false} />, {
    auth: { id: 'me' }, chat: { activeChat: group, activeChatId: group.id, messages, sendMessage, sendAttachments,
      identitiesById: { ada: displayIdentity('ada', { display_name: '林夏' }) } },
  })
  await draw(rows)
  await until('render both sources', () => !!harness.container.querySelector('[data-msg-id="b"]')?.textContent?.includes('每人讲两分钟'))
  await quoteIn('a', '先留五分钟')
  await quoteIn('b', '每人讲两分钟')
  await quoteIn('a', '周六下午')
  if (mode === 'comments') {
    await act(async () => {
      // A removed draft can have spent earlier numbers. Set this fixture's two existing labels explicitly.
      for (const [i, note] of ['开场', '讨论'].entries()) {
        draft().add({ kind: 'file', file: { name: 'plan.md', target: 'plan.md' }, places: [], annotation: note }, i + 1)
      }
    })
  } else {
    const input = harness.container.querySelector<HTMLInputElement>('[data-chat-composer-host] input[type="file"]')!
    const transfer = new DataTransfer()
    transfer.items.add(new File(['test'], 'notes.txt', { type: 'text/plain' }))
    input.files = transfer.files
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })) })
  }
  const numbers = mode === 'comments' ? ['3', '4', '5'] : ['1', '2', '3']
  const markers = () => Array.from(harness.container.querySelectorAll<HTMLElement>('.gg-quote-mark'), mark => mark.dataset.number).sort()
  await until('numbers agree after adding notes', () => markers().join() === numbers.join())
  expect(Array.from(harness.container.querySelectorAll('.gg-quote-chip .gg-quote-number'), e => e.textContent)).toEqual(numbers)
  await page.getByRole('button', { name: '发送消息', exact: true }).click()
  await until('sent without a body', () => sendMessage.mock.calls.length + sendAttachments.mock.calls.length === 1)
  const file = sendAttachments.mock.calls[0]?.[1]
  const options = file ?? sendMessage.mock.calls[0]?.[1]
  const result = messageItemFromRow({ id: 'c', chat_id: group.id, seq: 3, content_type: file ? 'attachment' : 'text',
    content: file ? attachmentEnvelope('notes.txt', 4, 'text/plain', file.caption) : sendMessage.mock.calls[0]![0],
    sender_user_id: 'me', reply_to_message_id: options?.replyToMessageId, reply_to_content: rows[0]!.content,
    reply_to_sender_user_id: 'ada', annotations: options?.annotations }, 'me')!
  expect(result.unreadable).toBeUndefined()
  expect(result.reply_to_message_id).toBe('a')
  await draw([...rows, result])
  const reply = () => harness.container.querySelector('[data-msg-id="c"]')
  await until('returned citations', () => !!reply()?.querySelector('[data-citation-excerpt]'))
  expect(Array.from(reply()!.querySelectorAll('[data-citation-excerpt]'), node => node.textContent).slice(0, 3))
    .toEqual(['先留五分钟', '每人讲两分钟', '周六下午'].map((words, i) => numbers[i] + ' · ' + words))
  expect(reply()!.textContent).not.toContain('给大家准备')
  expect(reply()!.querySelector('[data-testid="message-reply-quote"]')).toBeNull()
})
