// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { ExtPanel } from '../../../../apps/desktop/src/components/agentsettings/AgentSharePane'
import { i18n } from '../../../../apps/desktop/src/i18n'
import { clickElement, contactWithProfile, createNode, createReactHarness, renderWithAppProviders } from '../../../support/testHarness'

vi.mock('qrcode', () => ({ toDataURL: async () => 'data:image/png;base64,cG5n', default: { toDataURL: async () => 'data:image/png;base64,cG5n' } }))

const locales = [
  ['zh-CN', '关闭公开失败', '开启公开失败', '网络连接失败，请检查网络后重试'],
  ['en-US', 'Could not turn off public sharing', 'Could not make the agent public', 'Could not connect. Check your network and try again.'],
] as const

let harness: ReturnType<typeof createReactHarness> | undefined
afterEach(() => { harness?.cleanup(); harness = undefined })

async function expectFailure(locale: string, isPublic: boolean, error: Error, message: string) {
  await i18n.changeLanguage(locale)
  const agent = contactWithProfile({ id: 'share-fixture', type: 'agent', agent_public: isPublic, gugu_number: 5551234 })
  const setAgentPublic = vi.fn().mockRejectedValue(error)
  harness = createReactHarness()
  await renderWithAppProviders(harness, createNode(ExtPanel, { agent }), { contacts: { contacts: [agent], setAgentPublic } })
  const { container } = harness
  const action = container.querySelector<HTMLButtonElement>(isPublic ? '[data-testid="agent-share-disable"]' : 'button')
  const link = () => container.querySelector('[data-testid="agent-share-link"]')?.textContent ?? null
  const currentLink = link()
  expect(currentLink !== null).toBe(isPublic)
  expect(action).not.toBeNull()
  await clickElement(action!)
  expect(setAgentPublic).toHaveBeenCalledExactlyOnceWith(agent.id, !isPublic)
  expect(link()).toBe(currentLink)
  expect(action?.disabled).toBe(false)
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(message)
}

it.each(locales)('%s uses the turn-off message when stopping public sharing fails', async (locale, close) => {
  await expectFailure(locale, true, new Error('synthetic provider refusal'), close)
})

it.each(locales)('%s still uses the turn-on message when enabling fails', async (locale, _close, open) => {
  await expectFailure(locale, false, new Error('synthetic provider refusal'), open)
})

it.each(locales)('%s keeps the existing network error ahead of the turn-off fallback', async (locale, _close, _open, network) => {
  await expectFailure(locale, true, new TypeError('Failed to fetch'), network)
})
