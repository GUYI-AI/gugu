import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { createRoot, type Root } from 'react-dom/client'
import { until, waitForEntranceSettled } from '../../../../../../../tests/support/awaitCondition'
import type { Expert, ExpertCatalog } from '@/lib/experts'

const expert = (id: string, name: string): Expert => ({
  id, kind: 'expert', name, profession: 'Interface design', category: 'product_design', description: 'High-fidelity mocks',
  tags: [], quickPrompts: ['Draw this as three screens', 'Set rules for buttons', 'How does this page lay out on a phone'],
  summary: null, avatar: null, teamLeadId: null, teamMemberIds: [], mine: false, marketId: null, installedVersion: null, market: null, localized: {},
})
const EXPERTS = [expert('ui', 'UI designer'), expert('ux', 'User researcher')]
const CATALOG: ExpertCatalog = { experts: EXPERTS, byId: Object.fromEntries(EXPERTS.map((e) => [e.id, e])), usedAt: {} }

// The catalog is a backend read; what is judged here is where its card is drawn.
vi.mock('@/lib/replica', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/replica')>(),
  // The account's experts; the market has none more.
  useReplica: (source: { name: string }) => ({ state: 'value', value: source.name.startsWith('expertCatalog') ? CATALOG : [], stale: false, error: null }),
}))

import { ComposerExpertPicker } from '@renderer/features/sessions/composer-expert-picker'
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider'
import { UiPortalContainerProvider } from '@gugu/session-ui/react/primitives'
import '@/styles/tokens.css'
import '@renderer/index.css'

/**
 * The new-agent expert picker: hovering a row shows its card beside the menu. Where the menu sits near the window's right
 * edge, the card turns to the menu's other side instead of running off the window (owner's beta screenshot, 2026-12-05).
 */

let root: Root | null = null
let container: HTMLDivElement | null = null

const menu = () => document.querySelector<HTMLElement>('[data-testid="composer-expert-menu"]')
const card = () => document.querySelector<HTMLElement>('[data-testid="composer-expert-preview"]')
const row = (name: string) => [...document.querySelectorAll<HTMLElement>('[data-testid="composer-expert-row"]')]
  .find((el) => el.textContent?.includes(name))!

async function openAt(style: string) {
  container = document.createElement('div')
  container.style.cssText = `position:fixed;bottom:24px;${style}`
  document.body.appendChild(container)
  root = createRoot(container)
  // The app's portal layer (embedded.tsx): menus and cards are drawn into it.
  root.render(
    <UiPortalContainerProvider value={document.body}>
      <SessionLocalizationProvider>
        <ComposerExpertPicker choice={null} onPick={() => {}} onOpenMarket={() => {}} />
      </SessionLocalizationProvider>
    </UiPortalContainerProvider>,
  )
  await until('expert trigger mounted', () => document.querySelector('[data-testid="composer-expert-trigger"]') != null)
  await userEvent.click(document.querySelector<HTMLElement>('[data-testid="composer-expert-trigger"]')!)
  await until('expert menu lists rows', () => document.querySelectorAll('[data-testid="composer-expert-row"]').length === 2)
  await waitForEntranceSettled(menu()!)
}

async function hoverCard(name: string): Promise<DOMRect> {
  await userEvent.hover(row(name))
  await until('preview card shown', () => card() != null && card()!.getBoundingClientRect().width > 0)
  await until('preview card settles', () => card()!.getAnimations({ subtree: true }).every((animation) => animation.playState === 'finished'))
  return card()!.getBoundingClientRect()
}

describe('expert picker preview card', () => {
  beforeEach(async () => {
    await page.viewport(1000, 760)
  })

  afterEach(() => {
    root?.unmount()
    container?.remove()
    root = null
    container = null
  })

  it('sits right of the menu when there is room', async () => {
    await openAt('left:24px')
    expect(menu()!.getBoundingClientRect().width).toBe(400)
    const box = await hoverCard('UI designer')
    expect(box.left).toBeGreaterThanOrEqual(menu()!.getBoundingClientRect().right)
    expect(box.right).toBeLessThanOrEqual(window.innerWidth)
  })

  it('turns to the menu\'s left, inside the window, when the right has no room', async () => {
    await openAt('right:120px')
    const box = await hoverCard('UI designer')
    expect(box.right).toBeLessThanOrEqual(window.innerWidth)
    expect(box.left).toBeGreaterThanOrEqual(0)
    expect(box.right).toBeLessThanOrEqual(menu()!.getBoundingClientRect().left)
  })
})
