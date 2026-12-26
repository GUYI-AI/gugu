// @vitest-environment jsdom
import { useEffect } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useForwardToChats } from '@/components/chat/forwardToChats'
import type { ChatContextValue } from '@/store/chatContext'
import type { MessageItem } from '@gugu/core/shared/types/chat'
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

it('packs once before sending and follows each upload with its dependent note', async () => {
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

  expect(sendAttachmentsToChat.mock.calls).toEqual([['first', [file]], ['second', [file]]])
  expect(sendMessageToChat.mock.calls).toEqual([
    ['first', 'Attached', { toUserIds: ['reader'], dependsOn: 'receipt:first' }],
    ['second', 'Attached', { toUserIds: ['reader'], dependsOn: 'receipt:second' }],
  ])
  expect(order).toEqual(['upload:first', 'note:first', 'sent:first', 'upload:second', 'note:second', 'sent:second'])
})

it('keeps the first eligible quoted message as provenance and sends its non-text companion separately', async () => {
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
  expect(forwardMessage.mock.calls[1]).toEqual([attachment, 'destination'])
  expect(sendMessageToChat).not.toHaveBeenCalled()
  expect(sent).toHaveBeenCalledExactlyOnceWith('destination')
})

it('quotes a replied voice message by its words and a replied file by its name, never by how they are stored', async () => {
  const forwardMessage = vi.fn<ChatContextValue['forwardMessage']>(async () => undefined)
  const forward = await forwardUsing({ forwardMessage })
  const reply = (id: string, to: string) => ({ kind: 'message' as const, message: message({ id, content: 'Sure', reply_to_message_id: `${id}-source`, reply_to_content: to }) })
  await forward([reply('one', '[附件] voice.m4a (audio/mp4)\n[语音] durationMs=1200\n[转写] Meet at three'), reply('two', '[附件] list.docx (application/msword)\n[Size] 12\n[Kind] file')], ['destination'], { text: '', toUserIds: [] })
  const body = (forwardMessage.mock.calls[0]![0] as MessageItem).content
  expect(body).toContain('Meet at three')
  expect(body).toContain('list.docx')
  expect(body).not.toMatch(/durationMs|\[Size\]|\[Kind\]|\[附件\]/)
})
