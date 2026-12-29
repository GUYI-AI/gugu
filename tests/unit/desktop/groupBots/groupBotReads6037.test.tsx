// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useGroupBot } from '@/components/chat/useGroupBots'
import { createReactHarness, renderWithAppProviders } from '../../../support/testHarness'
import type { ChatContextValue } from '@/store/chatContext'

const list = vi.hoisted(() => vi.fn(async (_chatId: string) => [{ id: 'bot-1', name: 'Juice', seated: true }]))
vi.mock('@gugu/core/cloud/groupBots', async (original) => ({
  ...await original<object>(),
  createGroupBots: () => ({ list, mine: async () => [] }),
}))

// #6037 Every sender's name drawn asks for its group's bots (the 「机器人」 badge): a conversation scrolled up, or a new
// message in, mounts one name at a time. The list is read once per group, and a DM has none to read.
const chats = [
  { id: 'g1', kind: 'group' }, { id: 't1', kind: 'topic', source_chat_id: 'g1' }, { id: 'd1', kind: 'dm' },
] as unknown as ChatContextValue['chats']

function Name({ chatId, userId }: { chatId: string; userId: string }) {
  return <span>{useGroupBot(chatId, userId) ? 'bot' : userId}</span>
}

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => { harness = createReactHarness(); list.mockClear() })
afterEach(() => harness.cleanup())

/** `count` names of one chat mounted one after another, each after the reads before it are answered. */
async function mountNames(chatId: string, count: number) {
  for (let shown = 1; shown <= count; shown++) {
    const names = Array.from({ length: shown }, (_, index) => <Name key={index} chatId={chatId} userId={`member-${index}`} />)
    await renderWithAppProviders(harness, <>{names}</>, { chat: { chats } })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  }
}

it.each([
  ['a group', 'g1', 1],
  ['a topic, which reads its group', 't1', 1],
  ['a DM', 'd1', 0],
])('twenty names of %s (%s), mounted one at a time, read the bot list %i time(s)', async (_where, chatId, reads) => {
  await mountNames(chatId, 20)
  expect(list).toHaveBeenCalledTimes(reads)
  if (reads) expect(list).toHaveBeenCalledWith('g1')
})
