import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { AgentSharePane } from '@/components/agentsettings/AgentSharePane'
import { contactWithProfile, createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import { i18n } from '@/i18n'
import '@/i18n/registerAgentsCatalog'
import '@/i18n/registerContactsCatalog'
import '@/i18n/registerMessagingCatalog'
import '@/styles/tokens.css'

let h: ReturnType<typeof createReactHarness>
beforeEach(() => { h = createReactHarness() })
afterEach(() => { h.cleanup(); vi.restoreAllMocks() })
for (const mobile of [false, true]) it(`shares the agent's contact short link once publishing minted its number (mobile=${mobile})`, async () => {
  await page.viewport(mobile ? 390 : 1100, mobile ? 844 : 800)
  await i18n.changeLanguage('zh-CN')
  const agent = contactWithProfile({ id: 'a1', type: 'agent', owner_user_id: 'u1' })
  const setAgentPublic = vi.fn(async () => {})
  h.container.style.cssText = 'padding:24px;max-width:720px;margin:auto'
  await renderWithAppProviders(h, <AgentSharePane agent={agent} />, { auth: { id: 'u1' }, contacts: { contacts: [agent], setAgentPublic } })
  // Forwarding to contacts opens the one share sheet the contacts card opens (ShareAgentModal), not a list of its own.
  await page.getByRole('button', { name: '选择好友', exact: true }).click()
  await until('the share sheet opened', () => !!document.querySelector('[data-testid="share-agent-picker"]'))
  await page.getByRole('button', { name: '关闭', exact: true }).click()
  await until('the share sheet closed', () => !document.querySelector('[data-testid="share-agent-picker"]'))
  await page.getByRole('button', { name: '对外分享', exact: true }).click()
  expect(h.container.querySelector('[data-testid="agent-share-link"]')).toBeNull()
  expect(h.container.querySelector('.gg-as-share-act-ext')!.querySelectorAll('button')).toHaveLength(1)
  await page.getByRole('button', { name: '开启对外分享', exact: true }).click()
  expect(setAgentPublic).toHaveBeenCalledWith('a1', true)
  // The store puts the minted identity back into contacts; the panel reads the number from there.
  const minted = { ...agent, agent_public: true, gugu_number: 5551234 }
  await renderWithAppProviders(h, <AgentSharePane agent={minted} />, { auth: { id: 'u1' }, contacts: { contacts: [minted], setAgentPublic } })
  await page.getByRole('button', { name: '对外分享', exact: true }).click()
  await until('published link is shown', () => !!h.container.querySelector('[data-testid="agent-share-link"]'))
  expect(h.container.querySelector('[data-testid="agent-share-link"]')!.textContent).toBe('https://gugu.nextmind.space/j/?5551234')
  const copy = h.container.querySelector('[data-testid="agent-share-link"] + button')!
  expect(getComputedStyle(copy).backgroundColor).toBe('rgba(0, 0, 0, 0)')
  // The same switch turns sharing off again (the contacts card's 「设为非公开」 action), and failures are shown.
  setAgentPublic.mockRejectedValueOnce(new Error('set_agent_public denied'))
  await page.getByRole('button', { name: '关闭对外分享', exact: true }).click()
  expect(setAgentPublic).toHaveBeenLastCalledWith('a1', false)
  await until('the failure is shown', () => h.container.querySelector('[role="alert"]')?.textContent === 'set_agent_public denied')
  // Once the store holds the agent as private again, the panel offers to turn it on and no longer shows the link.
  const closed = { ...minted, agent_public: false }
  await renderWithAppProviders(h, <AgentSharePane agent={closed} />, { auth: { id: 'u1' }, contacts: { contacts: [closed], setAgentPublic } })
  await page.getByRole('button', { name: '对外分享', exact: true }).click()
  await until('the panel offers to enable again', () => !h.container.querySelector('[data-testid="agent-share-link"]'))
  expect(page.getByRole('button', { name: '开启对外分享', exact: true }).element()).toBeTruthy()
})
