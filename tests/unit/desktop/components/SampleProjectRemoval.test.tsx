// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
// Destructive actions ask first (lib/confirmDanger); here the person confirms.
const confirmDangerMock = vi.hoisted(() => vi.fn(async (_args: unknown) => true))
vi.mock('@/lib/confirmDanger', () => ({ confirmDanger: confirmDangerMock, confirmConversationAction: vi.fn(async () => true) }))
import { act } from 'react'
import { clickElement, createNode, createReactHarness, fireContextMenu, waitForCondition } from '../../../support/testHarness'

const io = vi.hoisted(() => ({ rows: new Map<string, Record<string, unknown>>(), failWrite: false, toast: vi.fn() }))
vi.mock('@/lib/supabase', async () => {
  const { versionedSettingsClient } = await import('../../../support/versionedSettingsTestDouble')
  return { identityDb: versionedSettingsClient(io) }
})
vi.mock('@/lib/shellIdentity', async (original) => ({ ...(await original<object>()), useShellIdentity: () => ({ ownerId: 'u', ownerName: 'Ana', ownerAvatar: null }) }))
vi.mock('@renderer/lib/stores/app-state', () => ({
  appState: { navigation: { currentViewId: 'home' } }, sidebarStore: { sidebarProjects: [{ id: 'actual-project' }] },
}))
// Modules app-state's construction loads read the singleton through app-state-ref: route it to the stand-in above.
vi.mock('@renderer/lib/stores/app-state-ref', async () => {
  const actual = await import('@renderer/lib/stores/app-state')
  return { appState: actual.appState, sidebarStore: actual.sidebarStore, bindAppState: () => {} }
})
vi.mock('@renderer/app/screen-layout', () => ({ screenLayout: { focusedBlockId: null, blocks: new Map() } }))
vi.mock('@renderer/app/screen-layout-actions', () => ({ isScreenView: () => false, showOnScreen: vi.fn(), showBesideOnScreen: vi.fn() }))
vi.mock('@renderer/localization/use-session-messages', () => ({ useSessionMessages: () => ({ translate: (key: string) => key, locale: 'en-US' }) }))
vi.mock('@renderer/lib/hooks/use-toast', () => ({ toast: io.toast }))

const { SampleProjectSidebar } = await import('@/session/renderer/features/sidebar/sample-project-row')
beforeEach(() => {
  io.rows.clear(); io.failWrite = false; io.toast.mockReset()
  io.rows.set('u/user', { user_id: 'u', scope: 'user', config: { sampleProject: { version: 1, dismissed: false }, keep: 'preference' }, updated_at: '2026-11-07T00:00:00.000Z' })
})

// #2548 the sample's sidebar row is the one list's conversation row for it (OneListSampleRow).
const ROW = '[data-sample-project-row]'

async function removeFromRow(harness: ReturnType<typeof createReactHarness>) {
  await harness.render(createNode(SampleProjectSidebar))
  await waitForCondition(() => !!harness.container.querySelector(ROW), 'sample row shown')
  await fireContextMenu(harness.container.querySelector<HTMLElement>(ROW)!)
  const item = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((element) => element.textContent === 'projects.sample.remove')
  await waitForCondition(() => !!item(), 'sample removal action shown')
  await clickElement(item()!)
}

describe('removing the sample from its actual sidebar row', () => {
  it('anchors the menu to the source row instead of the pointer over its name', async () => {
    const harness = createReactHarness()
    try {
      await harness.render(createNode(SampleProjectSidebar))
      await waitForCondition(() => !!harness.container.querySelector(ROW), 'sample row shown')
      const row = harness.container.querySelector<HTMLElement>(ROW)!
      const bounds = new DOMRect(100, 120, 240, 36)
      // The menu's anchor is the row's wrapper (SampleProjectRowMenu), the outermost element drawn.
      vi.spyOn(harness.container.firstElementChild!, 'getBoundingClientRect').mockReturnValue(bounds)
      await act(async () => { row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 160, clientY: 130 })) })
      const positioner = () => document.querySelector<HTMLElement>('.gg-menu-positioner')
      await waitForCondition(() => !!positioner(), 'removal menu positioned')
      await waitForCondition(() => {
        const popup = positioner()!
        return popup.style.getPropertyValue('--anchor-width') === `${bounds.width}px`
          && popup.style.getPropertyValue('--anchor-height') === `${bounds.height}px`
      }, 'removal menu uses the row bounds')
    } finally { harness.cleanup() }
  })

  it('exposes the usual row menu and removes the row after its account save succeeds', async () => {
    const harness = createReactHarness()
    try {
      await removeFromRow(harness)
      await waitForCondition(() => !harness.container.querySelector(ROW), 'sample row removed')
      expect(io.rows.get('u/user')?.config).toEqual({ sampleProject: { version: 1, dismissed: true }, keep: 'preference' })
      expect(io.toast).not.toHaveBeenCalled()
    } finally { harness.cleanup() }
  })

  it('keeps the row and reports the failed save instead of pretending removal succeeded', async () => {
    io.failWrite = true
    const harness = createReactHarness()
    try {
      await removeFromRow(harness)
      expect(harness.container.querySelector(ROW)).not.toBeNull()
      expect(io.rows.get('u/user')?.config).toMatchObject({ sampleProject: { dismissed: false } })
      expect(io.toast).toHaveBeenCalledWith(expect.objectContaining({ tier: 'error', title: 'projects.sample.removeFailed' }))
    } finally { harness.cleanup() }
  })
})
