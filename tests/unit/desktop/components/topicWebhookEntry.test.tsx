// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ChatItem, GroupChatSettings } from '@gugu/core/shared/types/chat'
import { TopicWebhookEntry } from '../../../../apps/desktop/src/components/chat/TopicWebhooks'
import { freshLink } from '../../../support/freshLink'
import { createReactHarness, renderWithAppProviders, waitForCondition } from '../../../support/testHarness'

const stubs = vi.hoisted(() => ({ list: vi.fn(async (_chatId: string): Promise<unknown[]> => []) }))
vi.mock('../../../../apps/desktop/src/lib/groups/groupWebhooks', async (original) => ({
  ...await original<object>(), currentGroupWebhooks: async () => ({ list: stubs.list }),
}))

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => { freshLink(); stubs.list.mockClear(); harness = createReactHarness() })
afterEach(() => { harness.cleanup() })

const row = () => harness.container.querySelector('[data-testid="topic-settings-webhooks"]')
const draw = (chatId: string, sourceKind: ChatItem['kind'] = 'group', canManage = true) => renderWithAppProviders(harness,
  <TopicWebhookEntry chatId={chatId} source={{ kind: sourceKind } as ChatItem} settings={{ can_manage: canManage } as GroupChatSettings} phone={false} onOpen={() => {}} />)
it('has the row at once, without waiting for the list', async () => {
  stubs.list.mockImplementationOnce(() => new Promise(() => {}))
  await draw('topic-slow')
  expect(row()).not.toBeNull()
})

it('keeps the row when the server refuses the read, as the group’s does', async () => {
  stubs.list.mockImplementationOnce(async () => { throw Object.assign(new Error('group_manager_required'), { code: '42501' }) })
  await draw('topic-refused')
  await waitForCondition(() => stubs.list.mock.calls.length > 0, 'the topic’s list is read')
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(row()).not.toBeNull()
})

it('neither shows nor reads for someone who cannot manage the source group, or a topic of a private chat', async () => {
  await draw('topic-member', 'group', false)
  expect(row()).toBeNull()
  await draw('topic-of-dm', 'dm')
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(row()).toBeNull()
  expect(stubs.list).not.toHaveBeenCalled()
})
