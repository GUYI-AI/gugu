// @vitest-environment jsdom
// gugu#5530 A review larger than one message is still one send: the composer queues it whole, the outbox splits it.
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ChatMessageComposer } from '../../../../apps/desktop/src/components/chat/ChatMessageComposer'
import type { ChatMessageComposerProps } from '../../../../apps/desktop/src/components/chat/chatComposerModels'
import { sessionAnnotations } from '../../../../apps/desktop/src/session/renderer/features/sessions/annotations/session-annotations'
import { createReactHarness, renderWithAppProviders } from '../../../support/testHarness'
import { readComposer, writeComposer } from '../../../support/composerEditor'

let harness: ReturnType<typeof createReactHarness>
const comments = () => sessionAnnotations.forConversation({ kind: 'chat', chatId: 'chat' })
const input = () => harness.container.querySelector<HTMLElement>('[data-testid="chat-composer"]')!
beforeEach(() => { harness = createReactHarness() })
afterEach(() => { comments().clear(); harness.cleanup() })

async function send() {
  await act(async () => { harness.container.querySelector<HTMLButtonElement>('[data-slot="composer-bar"] button[aria-label="发送消息"]')!.click() })
}
// Each comment is about 40 KB as stored: three are more than one message holds.
function review(count: number, words = 'x'.repeat(20_000)) {
  for (let i = 0; i < count; i++) comments().add({ kind: 'file', file: { name: 'draft.html', target: 'gugu-file://0b6f6c1e-58a4-4a39-9a37-3f1f4c7a2d10' }, places: [], text: `part ${i + 1}`, annotation: `${i + 1} ${words}` })
}

it('queues a review that one message cannot hold as one send with every comment', async () => {
  const onSend = vi.fn<ChatMessageComposerProps['onSend']>(async () => undefined)
  await renderWithAppProviders(harness, <ChatMessageComposer chatId="chat" onSend={onSend} />)
  await act(async () => { review(3); writeComposer(input(), 'review') })
  await send()
  expect(onSend.mock.calls.map(([content, options]) => [content, options?.annotations?.map(row => row.number)])).toEqual([['review', [1, 2, 3]]])
  expect(comments().items).toEqual([])
})

it('queues a review with files as one send of the files, every comment with them', async () => {
  const onSend = vi.fn<ChatMessageComposerProps['onSend']>(async () => undefined)
  const onSendAttachments = vi.fn<NonNullable<ChatMessageComposerProps['onSendAttachments']>>(async () => 'file-2')
  await renderWithAppProviders(harness, <ChatMessageComposer chatId="chat" onSend={onSend} onSendAttachments={onSendAttachments} />)
  await act(async () => {
    review(2)
    for (const name of ['a.png', 'b.png']) comments().add({ kind: 'browser', browserId: 'page', url: 'https://example.org/', selector: '#a', targetPath: 'main', filePath: 'docs/a.html',
      rect: { x: 0, y: 0, width: 10, height: 10 }, viewport: { width: 800, height: 600, scrollX: 0, scrollY: 0 }, text: 'A', annotation: 'look', screenshot: new File(['image'], name) })
  })
  await send()
  expect(onSend).not.toHaveBeenCalled()
  expect(onSendAttachments).toHaveBeenCalledOnce()
  expect(onSendAttachments.mock.calls[0]![1]?.annotations?.map(row => row.number)).toEqual([1, 2, 3, 4])
  expect(comments().items).toEqual([])
})

it('refuses a comment longer than a message holds with a notice and keeps the whole draft', async () => {
  const onSend = vi.fn<ChatMessageComposerProps['onSend']>(async () => undefined)
  const toast = vi.fn()
  await renderWithAppProviders(harness, <ChatMessageComposer chatId="chat" onSend={onSend} />, { toast })
  await act(async () => { review(2, 'y'.repeat(33_000)); writeComposer(input(), 'review') })
  await send()
  expect(onSend).not.toHaveBeenCalled()
  expect(toast).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('第 1 条评论太长'), 'error')
  expect(readComposer(input())).toBe('review')
  expect(comments().items.map(item => item.number)).toEqual([1, 2])
})
