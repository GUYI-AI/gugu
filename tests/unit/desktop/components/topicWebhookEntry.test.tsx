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
  <TopicWebhookEntry chatId={chatId} source={{ kind: sourceKind } as ChatItem} settings={{ can_manage: canManage } as GroupChatSettings} onOpen={() => {}} />)
const asked = () => waitForCondition(() => stubs.list.mock.calls.length > 0, 'the topic’s list is read')

it('has no row until the server answers for the topic', async () => {
  let answer!: (hooks: unknown[]) => void
  stubs.list.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
  await draw('topic-slow')
  await asked()
  expect(row()).toBeNull()
  answer([])
  await waitForCondition(() => row() !== null, 'the row')
})

it('has no row on a server that refuses a topic as a destination', async () => {
  stubs.list.mockImplementationOnce(async () => { throw Object.assign(new Error('group_manager_required'), { code: '42501' }) })
  await draw('topic-old-server')
  await asked()
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(row()).toBeNull()
})

it('keeps the row when the read fails for another reason, as the group’s does', async () => {
  stubs.list.mockImplementationOnce(async () => { throw new Error('statement timeout') })
  await draw('topic-failed')
  await waitForCondition(() => row() !== null, 'the row')
})

it('neither shows nor reads for someone who cannot manage the source group, or a topic of a private chat', async () => {
  await draw('topic-member', 'group', false)
  expect(row()).toBeNull()
  await draw('topic-of-dm', 'dm')
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(row()).toBeNull()
  expect(stubs.list).not.toHaveBeenCalled()
})
