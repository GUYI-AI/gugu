// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { attachmentEnvelope } from '@gugu/core/shared/ui/attachmentModels'
import { ExtensionForwardHost } from '@/components/extensionBundle/ExtensionForwardHost'
import type { AccountRevisionListener } from '@/lib/accountRevisionCoordinator'
import type { ChatContextValue } from '@/store/chatContext'
import { createReactHarness, renderWithAppProviders } from '../../../support/testHarness'

const { refresh, updateUnasked } = vi.hoisted(() => ({
  refresh: vi.fn(async (_chatId: string) => undefined),
  updateUnasked: vi.fn(async (_package: { messageId: string }) => false),
}))
vi.mock('@/components/appSlot/appsHere', () => ({ appsHere: {} }))
vi.mock('@/components/appSlot/updateUnasked', () => ({ updateUnasked }))
vi.mock('@/components/extensionBundle/packageReplicas', () => ({ sharedAppPackages: { refresh } }))

const event = 'message_created'
function revision(chatId: string, id: string, message: Record<string, unknown> | null) {
  return { revision: id, event, payload: { chat_id: chatId, entity_id: id, message: message && { id, ...message } } }
}

it('refreshes extension attachment lists and updates only packages with bytes', async () => {
  const harness = createReactHarness()
  const listeners = new Set<AccountRevisionListener>()
  const subscribeAccountRevision: ChatContextValue['subscribeAccountRevision'] = (events, listener) => {
    if (events === event) listeners.add(listener)
    return () => { listeners.delete(listener) }
  }
  try {
    await renderWithAppProviders(harness, <ExtensionForwardHost />, { chat: { subscribeAccountRevision } })
    expect(listeners.size).toBe(1)
    const content = attachmentEnvelope('board.guguext', 100, 'application/octet-stream')
    for (const listener of listeners) {
      await listener([
        revision('plain', '1', { content_type: 'text', content }),
        revision('old', '2', null),
        revision('other-file', '3', { content_type: 'attachment', content: attachmentEnvelope('notes.txt', 10, 'text/plain') }),
        revision('malformed', '4', { content_type: 'attachment', content: { fileName: 'board.guguext' } }),
        revision('gone', '5', { content_type: 'attachment', content }),
        revision('available', '6', { content_type: 'attachment', content, file_item_id: 'board-package', file_version: 2 }),
      ])
    }
    expect(refresh.mock.calls).toEqual([['gone'], ['available']])
    expect(updateUnasked).toHaveBeenCalledExactlyOnceWith({ messageId: '6' })
  } finally {
    harness.cleanup()
  }
  expect(listeners.size).toBe(0)
})
