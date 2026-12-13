// @vitest-environment jsdom
import { useEffect } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useForwardToChats } from '@/components/chat/forwardToChats'
import type { ChatContextValue } from '@/store/chatContext'
import { createReactHarness, displayIdentity, message, renderWithAppProviders } from '../../../support/testHarness'

type Forward = ReturnType<typeof useForwardToChats>
function ForwardProbe({ capture }: { capture: (forward: Forward) => void }) {
  const forward = useForwardToChats()
  useEffect(() => { capture(forward) }, [capture, forward])
  return null
}

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => { harness = createReactHarness() })
afterEach(() => harness.cleanup())

async function forwardUsing(chat: Partial<ChatContextValue>) {
  let forward: Forward | undefined
  await renderWithAppProviders(harness, <ForwardProbe capture={handler => { forward = handler }} />, { chat })
  return forward!
}

it('packs once before sending, then sends the uploads as one addressed send with the note as their caption', async () => {
  const file = new File(['document'], 'notes.txt', { type: 'text/plain' })
  const pack = Promise.withResolvers<File[]>()
  const readFiles = vi.fn(() => pack.promise)
  const order: string[] = []
  const sendAttachmentsToChat = vi.fn<ChatContextValue['sendAttachmentsToChat']>(async chatId => {
    order.push(`upload:${chatId}`)
    return `receipt:${chatId}`
  })
  const sendMessageToChat = vi.fn<ChatContextValue['sendMessageToChat']>(async chatId => {
    order.push(`note:${chatId}`)
    return undefined
  })
  const forward = await forwardUsing({ sendAttachmentsToChat, sendMessageToChat })
  const done = forward([{ kind: 'files', files: readFiles }], ['first', 'second'], { text: '  Attached  ', toUserIds: ['reader'] },
    chatId => order.push(`sent:${chatId}`))
  expect(readFiles).toHaveBeenCalledTimes(1)
  expect(order).toEqual([])
  pack.resolve([file])
  await done

  expect(sendAttachmentsToChat.mock.calls).toEqual([
    ['first', [file], { toUserIds: ['reader'], caption: 'Attached' }],
    ['second', [file], { toUserIds: ['reader'], caption: 'Attached' }],
  ])
  expect(sendMessageToChat).not.toHaveBeenCalled()
  expect(order).toEqual(['upload:first', 'sent:first', 'upload:second', 'sent:second'])
})

it('keeps the first eligible quoted message as provenance and addresses its non-text companion too', async () => {
  const withdrawn = message({ id: 'removed', content: 'Removed words', retracted_at: '2026-12-01T12:00:00Z' })
  const blank = message({ id: 'blank', content: '   ' })
  const source = message({ id: 'original', sender_user_id: 'sender', content: 'Original words', reply_to_message_id: 'previous', reply_to_content: 'Earlier words', reply_to_sender_user_id: 'reader' })
  const attachment = message({ id: 'attachment', content_type: 'attachment' })
  const forwardMessage = vi.fn<ChatContextValue['forwardMessage']>(async () => {})
  const sendMessageToChat = vi.fn<ChatContextValue['sendMessageToChat']>(async () => undefined)
  const forward = await forwardUsing({
    forwardMessage, sendMessageToChat,
    identitiesById: { sender: displayIdentity('sender', { display_name: 'Known sender' }), reader: displayIdentity('reader', { display_name: 'Known reader' }) },
  })
  const sent = vi.fn()
  await forward([
    { kind: 'text', text: 'Session words', sender: 'Session agent' },
    ...[withdrawn, blank, source, attachment].map(message => ({ kind: 'message' as const, message })),
  ], ['destination'], { text: 'Forwarded note', toUserIds: ['reader'] }, sent)

  expect(forwardMessage).toHaveBeenCalledTimes(2)
  expect(forwardMessage.mock.calls[0]).toEqual([
    expect.objectContaining({ id: 'original', reply_to_message_id: null, reply_to_content: null, reply_to_sender_user_id: null }),
    'destination', { toUserIds: ['reader'] },
  ])
  const body = forwardMessage.mock.calls[0]?.[0]
  expect(body).toHaveProperty('content', expect.stringContaining('Known sender'))
  expect(body).toHaveProperty('content', expect.stringContaining('Session words'))
  expect(body).toHaveProperty('content', expect.stringContaining('Forwarded note'))
  expect(body).not.toHaveProperty('content', expect.stringContaining('Removed words'))
  expect(forwardMessage.mock.calls[1]).toEqual([attachment, 'destination', { toUserIds: ['reader'] }])
  expect(sendMessageToChat).not.toHaveBeenCalled()
  expect(sent).toHaveBeenCalledExactlyOnceWith('destination')
})

it('forwards files as one addressed send: the note once, as the last file\'s caption, its own caption quoted under its speaker', async () => {
  const plain = message({ id: 'plain', sender_user_id: 'sender', content_type: 'attachment', file_item_id: 'item-plain',
    content: '[附件] a.png (image/png)\n[Size] 1\n[Kind] image' })
  const captioned = message({ id: 'captioned', sender_user_id: 'sender', content_type: 'attachment', file_item_id: 'item-captioned',
    content: '[附件] b.png (image/png)\n[Size] 1\n[Kind] image\n[Caption]\nTwo requests came in' })
  const forwardMessage = vi.fn<ChatContextValue['forwardMessage']>(async () => {})
  const sendMessageToChat = vi.fn<ChatContextValue['sendMessageToChat']>(async () => undefined)
  const forward = await forwardUsing({ forwardMessage, sendMessageToChat,
    identitiesById: { sender: displayIdentity('sender', { display_name: 'Known sender' }) } })
  await forward([plain, captioned].map(message => ({ kind: 'message' as const, message })), ['destination'],
    { text: '@Reader please do this', toUserIds: ['reader'] })

  expect(sendMessageToChat).not.toHaveBeenCalled()
  expect(forwardMessage.mock.calls).toEqual([
    [plain, 'destination', { toUserIds: ['reader'] }],
    [captioned, 'destination', { toUserIds: ['reader'], caption: '@Reader please do this\n\n> **Known sender**\n>\n> Two requests came in' }],
  ])
})

it('says the note as the text itself when nothing forwarded can carry it', async () => {
  const card = message({ id: 'card', content_type: 'card', content: '{"type":"task","text":"Ship it"}' })
  const forwardMessage = vi.fn<ChatContextValue['forwardMessage']>(async () => {})
  const sendMessageToChat = vi.fn<ChatContextValue['sendMessageToChat']>(async () => undefined)
  const forward = await forwardUsing({ forwardMessage, sendMessageToChat })
  await forward([{ kind: 'message', message: card }], ['destination'], { text: ' Look ', toUserIds: ['reader'] })

  expect(sendMessageToChat.mock.calls).toEqual([['destination', 'Look', { toUserIds: ['reader'] }]])
  expect(forwardMessage.mock.calls).toEqual([[card, 'destination', { toUserIds: ['reader'] }]])
})
