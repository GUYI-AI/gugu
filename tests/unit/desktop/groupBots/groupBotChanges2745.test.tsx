// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useGroupBotList, useMyBots, type MyBotsState } from '@/components/chat/useGroupBots'
import { createReactHarness, renderWithAppProviders } from '../../../support/testHarness'

const server = vi.hoisted(() => ({ disabled: false }))
vi.mock('@gugu/core/cloud/groupBots', async (original) => ({
  ...await original<object>(),
  createGroupBots: () => ({
    list: async () => [{ id: 'bot-1', name: 'Juice', seated: true, disabled: server.disabled }],
    mine: async () => [],
    setDisabled: async (_botId: string, disabled: boolean) => { server.disabled = disabled },
  }),
}))

// A bot sits in several groups: what is changed on the bot itself from one of them is what the others show.
const pages = new Map<string, ReturnType<typeof useGroupBotList>>()
function Page({ chatId }: { chatId: string }) {
  pages.set(chatId, useGroupBotList(chatId))
  return null
}
let mine: MyBotsState
function Mine() {
  mine = useMyBots()
  return null
}

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => { harness = createReactHarness(); server.disabled = false; pages.clear() })
afterEach(() => harness.cleanup())

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })

it('disabling a bot shows it disabled in every group already read', async () => {
  await renderWithAppProviders(harness, <><Page chatId="g1" /><Page chatId="g2" /><Mine /></>)
  await settle()
  expect(pages.get('g2')?.[0]?.disabled).toBe(false)

  await act(async () => { await mine.setDisabled(pages.get('g1')![0]!, true) })
  await settle()

  expect([pages.get('g1')?.[0]?.disabled, pages.get('g2')?.[0]?.disabled]).toEqual([true, true])
})
