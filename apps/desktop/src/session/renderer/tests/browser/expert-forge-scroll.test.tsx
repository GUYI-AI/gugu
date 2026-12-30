import { expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { createReactHarness } from '../../../../../../../tests/support/testHarness'
import { ExpertForge } from '@renderer/features/apps/panel/expert-forge'
import { MarketShell } from '@renderer/features/apps/panel/market-rail'
import '@/i18n/registerMainCatalog'
import '@/styles/tokens.css'
import '@renderer/index.css'

vi.mock('@/hooks/useAgentDisplayStatus', async original => ({
  ...await original<object>(),
  useAgentDisplayStatuses: () => ({}),
  useAgentRecentActivity: () => ({}),
}))
vi.mock('@renderer/features/apps/installed/use-skill-library', async original => ({
  ...await original<object>(),
  useSkillLibrary: () => ({ list: { state: 'value', value: Array.from({ length: 30 }, (_, i) => ({
    id: String(i), name: 'Skill ' + i, description: '', enabled: true, source: { kind: 'folder' },
  })) } }),
}))

it('keeps the expert materials and preview in their own scrollports with Back beside search', async () => {
  const harness = createReactHarness()
  const { container } = harness
  const onForge = vi.fn()
  try {
    Object.assign(container.style, { width: '960px', height: '480px', overflowY: 'auto' })
    await harness.render(
      <div className="mk">
        <MarketShell tabs={<span>Experts</span>} search={<input type="search" />}>
          <ExpertForge catalog={{ experts: [], byId: {}, usedAt: {} }} query="" onForge={onForge}
            forging={{ shelf: 'skills', picked: [], goal: 'Review the draft.\n'.repeat(50) }} />
        </MarketShell>
      </div>,
    )
    const part = (id: string) => container.querySelector<HTMLElement>(`[data-testid="expert-forge-${id}"]`)!
    const left = part('materials')
    const right = part('preview')
    for (const pane of [left, right]) {
      expect(pane.scrollHeight).toBeGreaterThan(pane.clientHeight)
      expect(getComputedStyle(pane).overscrollBehaviorY).toBe('contain')
    }
    expect(container.scrollHeight).toBeLessThanOrEqual(container.clientHeight + 1)
    left.scrollTop = 80
    right.scrollTop = right.scrollHeight
    expect(left.scrollTop).toBe(80)
    const back = part('back')
    const search = container.querySelector('input[type="search"]')!
    expect(back.closest('.mk-shell-bar')).toBe(search.closest('.mk-shell-bar'))
    expect(back.getBoundingClientRect().right).toBeLessThanOrEqual(search.getBoundingClientRect().left)
    await userEvent.click(back)
    expect(onForge).toHaveBeenCalledWith(null)
  } finally { harness.cleanup() }
})
