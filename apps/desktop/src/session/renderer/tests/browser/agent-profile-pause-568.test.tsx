import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { AgentSettingsModal } from '@/components/agentsettings/AgentSettingsModal'
import { contactWithProfile, createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import { i18n } from '@/i18n'
import '@/i18n/registerAgentsCatalog'
import '@/styles/tokens.css'
// Modules here read the store through app-state-ref, which app-state binds when it loads; this test loaded app-state
// only through remote-hosts-store, so load it here as before.
import '@renderer/lib/stores/app-state'

vi.mock('@/hooks/useAgentDisplayStatus', () => import('../../../../../../../tests/support/agentDisplayStatusTestDouble'))
vi.mock('@/lib/agentScheduledTasks', () => ({ agentScheduledTaskService: { list: async () => [] } }))
let h: ReturnType<typeof createReactHarness>
beforeEach(() => { h = createReactHarness() })
afterEach(() => h.cleanup())
for (const [width, height] of [[1100, 800], [390, 620], [390, 844]]) it(`keeps only save pinned and separates pause from delete (${width}x${height})`, async () => {
  const mobile = width < 600
  await page.viewport(width, height)
  await i18n.changeLanguage('zh-CN')
  await renderWithAppProviders(h, <AgentSettingsModal agent={contactWithProfile({ id: 'a1', type: 'agent', owner_user_id: 'u1' })} />, { auth: { id: 'u1' } })
  await until('the profile sheet entrance settles', () => document.getAnimations().filter(animation => animation.effect?.getTiming().iterations !== Infinity).every(animation => animation.playState === 'finished'))
  if (mobile) {
    await page.getByRole('button', { name: '资料', exact: true }).click()
    await expect.element(page.getByTestId('agent-profile-content')).toBeVisible()
  }
  await until('the profile tab transition settles', () => document.getAnimations().filter(animation => animation.effect?.getTiming().iterations !== Infinity).every(animation => animation.playState === 'finished'))
  const modal = document.querySelector('[data-testid="agent-settings-modal"]')!.getBoundingClientRect()
  const actions = document.querySelector<HTMLElement>('[data-testid="agent-profile-actions"]')!
  const content = document.querySelector<HTMLElement>('[data-testid="agent-profile-content"]')!
  const save = document.querySelector('.gg-as-profile-save')!.getBoundingClientRect()
  const pause = content.querySelector<HTMLButtonElement>('[role="switch"]')!
  const pauseRow = content.querySelector<HTMLElement>('[data-testid="agent-profile-pause"]')!
  // The owner's switches end with the failure auto-reply row; delete stands apart below the last of them.
  const lastRow = content.querySelector<HTMLElement>('[data-testid="agent-profile-failure-auto-reply"]')!
  const remove = content.querySelector<HTMLElement>('.gg-as-profile-danger')!
  expect(save.bottom).toBeLessThan(modal.bottom)
  expect(actions.getBoundingClientRect().bottom).toBeLessThanOrEqual(modal.bottom)
  const body = content.closest<HTMLElement>('.gg-as-body')!
  const bodyContentBottom = body.getBoundingClientRect().bottom - parseFloat(getComputedStyle(body).paddingBottom)
  expect(save.bottom).toBeCloseTo(bodyContentBottom, 0)
  expect(actions.querySelectorAll('button')).toHaveLength(1)
  expect(actions.querySelector('.gg-as-profile-danger')).toBeNull()
  expect(actions.querySelector('[role="switch"]')).toBeNull()
  expect(pause.disabled).toBe(false)
  expect(pause.dataset.slot).toBe('switch')
  expect(getComputedStyle(pause).opacity).toBe('1')
  const before = actions.getBoundingClientRect().toJSON()
  content.scrollTop = content.scrollHeight
  if (height === 620) expect(content.scrollTop).toBeGreaterThan(0)
  expect(actions.getBoundingClientRect().toJSON()).toEqual(before)
  const pauseBox = pauseRow.getBoundingClientRect()
  const removeBox = remove.getBoundingClientRect()
  expect(removeBox.top - lastRow.getBoundingClientRect().bottom).toBeCloseTo(16, 0)
  expect(removeBox.left).toBeCloseTo(pauseBox.left, 0)
  expect(removeBox.width).toBeCloseTo(pauseBox.width, 0)
  expect(removeBox.bottom).toBeLessThanOrEqual(content.getBoundingClientRect().bottom)
  const bio = content.querySelector('textarea')!.getBoundingClientRect()
  expect(bio.height).toBe(84)
})
