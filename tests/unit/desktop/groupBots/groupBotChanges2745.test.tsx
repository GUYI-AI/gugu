// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useGroupBots, type GroupBotsState } from '@/components/chat/useGroupBots'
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
const pages = new Map<string, GroupBotsState>()
function Page({ chatId }: { chatId: string }) {
  pages.set(chatId, useGroupBots(chatId))
  return null
}

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => { harness = createReactHarness(); server.disabled = false; pages.clear() })
afterEach(() => harness.cleanup())

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })

it('disabling a bot from one group shows it disabled in another group already read', async () => {
  await renderWithAppProviders(harness, <><Page chatId="g1" /><Page chatId="g2" /></>)
  await settle()
  expect(pages.get('g2')!.bots?.[0]?.disabled).toBe(false)

  await act(async () => { await pages.get('g1')!.setDisabled(pages.get('g1')!.bots![0]!, true) })
  await settle()

  expect(pages.get('g2')!.bots?.[0]?.disabled).toBe(true)
})
