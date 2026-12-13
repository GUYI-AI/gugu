// @vitest-environment jsdom
// A review larger than one message: the message carries the first comments, messages of their own carry the rest.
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
// Each comment is about 40 KB as stored: one per message.
function review(count: number, words = 'x'.repeat(20_000)) {
  for (let i = 0; i < count; i++) comments().add({ kind: 'file', file: { name: 'draft.html', target: 'gugu-file://0b6f6c1e-58a4-4a39-9a37-3f1f4c7a2d10' }, places: [], text: `part ${i + 1}`, annotation: `${i + 1} ${words}` })
}
/** What the outbox took: each accepted send's words and its comments' numbers. */
function outbox(failOnCall: number) {
  const accepted: [string, number[]][] = []
  const onSend = vi.fn<ChatMessageComposerProps['onSend']>(async (content, options) => {
    if (onSend.mock.calls.length === failOnCall) throw new Error('disk full')
    accepted.push([content, options?.annotations?.map(row => row.number) ?? []])
  })
  return { accepted, onSend }
}

it('sends a review that one message cannot hold as messages that follow each other, each comment once', async () => {
  const { accepted, onSend } = outbox(0)
  await renderWithAppProviders(harness, <ChatMessageComposer chatId="chat" onSend={onSend} />)
  await act(async () => { review(3); writeComposer(input(), 'review') })
  await send()
  expect(accepted).toEqual([['review', [1]], ['', [2]], ['', [3]]])
  const ids = onSend.mock.calls.map(([, options]) => options?.clientMessageId)
  expect(onSend.mock.calls.map(([, options]) => options?.dependsOn)).toEqual([undefined, ids[0], ids[1]])
  expect(comments().items).toEqual([])
})

it('after a later batch is not taken, Send goes on from that batch: nothing already queued is sent again', async () => {
  const { accepted, onSend } = outbox(3)
  await renderWithAppProviders(harness, <ChatMessageComposer chatId="chat" onSend={onSend} />)
  await act(async () => { review(4); writeComposer(input(), 'review') })
  await send()
  // The words and comments 1-2 are queued; 3 and 4 stay in the draft with their numbers.
  expect(readComposer(input())).toBe('')
  expect(comments().items.map(item => item.number)).toEqual([3, 4])
  await send()
  expect(accepted).toEqual([['review', [1]], ['', [2]], ['', [3]], ['', [4]]])
  expect(comments().items).toEqual([])
})

it('the comments left after a failed batch go with what the person types next, once', async () => {
  const { accepted, onSend } = outbox(2)
  await renderWithAppProviders(harness, <ChatMessageComposer chatId="chat" onSend={onSend} />)
  await act(async () => { review(2); writeComposer(input(), 'review') })
  await send()
  await act(async () => { writeComposer(input(), 'and this') })
  await send()
  expect(accepted).toEqual([['review', [1]], ['and this', [2]]])
})

it('the comments after a send with files are queued behind the file that carries the words, before the files commit', async () => {
  const { onSend } = outbox(0)
  const onSendAttachments = vi.fn<NonNullable<ChatMessageComposerProps['onSendAttachments']>>(async (_files, options) => {
    expect(onSend).not.toHaveBeenCalled()
    await options?.follow?.('file-2')
    return 'file-2'
  })
  await renderWithAppProviders(harness, <ChatMessageComposer chatId="chat" onSend={onSend} onSendAttachments={onSendAttachments} />)
  await act(async () => {
    review(2)
    for (const name of ['a.png', 'b.png']) comments().add({ kind: 'browser', browserId: 'page', url: 'https://example.org/', selector: '#a', targetPath: 'main', filePath: 'docs/a.html',
      rect: { x: 0, y: 0, width: 10, height: 10 }, viewport: { width: 800, height: 600, scrollX: 0, scrollY: 0 }, text: 'A', annotation: 'look', screenshot: new File(['image'], name) })
  })
  await send()
  expect(onSendAttachments).toHaveBeenCalledOnce()
  expect(onSendAttachments.mock.calls[0]![1]?.annotations?.map(row => row.number)).toEqual([1])
  expect(onSend.mock.calls.map(([, options]) => [options?.annotations?.map(row => row.number), options?.dependsOn]))
    .toEqual([[[2, 3, 4], 'file-2']])
  expect(comments().items).toEqual([])
})

it('refuses a comment longer than a message holds with a notice and keeps the whole draft', async () => {
  const { onSend } = outbox(0)
  const toast = vi.fn()
  await renderWithAppProviders(harness, <ChatMessageComposer chatId="chat" onSend={onSend} />, { toast })
  await act(async () => { review(2, 'y'.repeat(33_000)); writeComposer(input(), 'review') })
  await send()
  expect(onSend).not.toHaveBeenCalled()
  expect(toast).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('第 1 条评论太长'), 'error')
  expect(readComposer(input())).toBe('review')
  expect(comments().items.map(item => item.number)).toEqual([1, 2])
})
