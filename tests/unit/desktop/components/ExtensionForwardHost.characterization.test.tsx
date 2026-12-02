// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { attachmentEnvelope } from '@gugu/core/shared/ui/attachmentModels'
import type { MessageArrival } from '@gugu/core/shared/ui/notificationModels'
import { ExtensionForwardHost } from '@/components/extensionBundle/ExtensionForwardHost'
import { announceMessageArrivals } from '@/lib/messageArrivals'
import { createReactHarness, message, renderWithAppProviders } from '../../../support/testHarness'

const { getMessageById, refresh, updateUnasked } = vi.hoisted(() => ({
  getMessageById: vi.fn(),
  refresh: vi.fn(async (_chatId: string) => undefined),
  updateUnasked: vi.fn(async (_package: { messageId: string }) => false),
}))
vi.mock('@/components/appSlot/appsHere', () => ({ appsHere: {} }))
vi.mock('@/components/appSlot/updateUnasked', () => ({ updateUnasked }))
vi.mock('@/components/extensionBundle/packageReplicas', () => ({ sharedAppPackages: { refresh } }))
vi.mock('@/lib/chat', async (original) => {
  const actual = await original<typeof import('@/lib/chat')>()
  return { ...actual, chatService: { ...actual.chatService, getMessageById } }
})

function arrival(id: string, fields: Partial<MessageArrival> = {}): MessageArrival {
  return {
    id, chat_id: id, seq: 1, sender_user_id: null, created_at: '2026-01-01T00:00:00.000Z',
    content_type: 'attachment', client_message_id: null, preview: 'board.guguext', send_group_id: null,
    send_group_size: null, thread: false, calls: false,
    ...fields,
  }
}

it('reads only extension arrivals for the account and updates only packages with bytes', async () => {
  const harness = createReactHarness()
  const content = attachmentEnvelope('board.guguext', 100, 'application/octet-stream')
  getMessageById.mockImplementation(async (id: string) => {
    if (id === 'absent') return null
    return message({
      id, chat_id: id, content_type: 'attachment', content,
      ...(id === 'available' ? { file_item_id: 'board-package', file_version: 2 } : {}),
    })
  })
  try {
    await renderWithAppProviders(harness, <ExtensionForwardHost />, { auth: { id: 'reader' } })
    announceMessageArrivals('other', [arrival('other-account')])
    announceMessageArrivals('reader', [
      arrival('plain', { content_type: 'text' }),
      arrival('other-file', { preview: 'notes.txt' }),
      arrival('absent'),
      arrival('gone'),
      arrival('available'),
    ])

    await vi.waitFor(() => expect(refresh.mock.calls).toEqual([['gone'], ['available']]))
    expect(getMessageById.mock.calls).toEqual([['absent', 'reader'], ['gone', 'reader'], ['available', 'reader']])
    expect(updateUnasked).toHaveBeenCalledExactlyOnceWith({ messageId: 'available' })
  } finally {
    harness.cleanup()
  }
  announceMessageArrivals('reader', [arrival('unmounted')])
  expect(getMessageById).toHaveBeenCalledTimes(3)
})
