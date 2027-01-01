// @vitest-environment jsdom
// 界面减法 #51: the far-left rail is gone; my avatar at the foot of the sidebar (a MeSlot the session page leaves) opens my
// menu, which holds the rail's places: 联系人, 市场, the dock's Apps, 设置.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetInstallationCapabilitiesForTest } from '@gugu/core/cloud/optionalServices'
import { UI_EVENTS } from '../../../../apps/desktop/src/lib/uiEvents'
import { MeHost, SpaceMark } from '../../../../apps/desktop/src/components/me/MeMenu'
import { ME_SLOT_PREFIX } from '../../../../apps/desktop/src/components/me/MeSlot'
import { AUTOMATION_TEST_IDS } from '../../../../apps/desktop/src/lib/automationDom'
import { installShellSlots, readShellSlots } from '../../../../apps/desktop/src/lib/shellSlots'
import { link } from '../../../../apps/desktop/src/lib/connection/link'
import { act } from 'react'
import type { ManagedMenu } from '../../../../apps/desktop/edition-api/contract/renderer'
import { clickElement, createNode, createReactHarness, renderWithAppProviders } from '../../../support/testHarness'

const dock = vi.hoisted(() => ({ apps: [] as { extensionId: string; name: string; kind: string; iconDataUrl: null }[] }))
vi.mock('../../../../apps/desktop/src/session/renderer/features/apps/installed-apps', async original => ({
  ...await original<object>(),
  useInstalledApps: () => ({ state: 'value', value: { dockedApps: dock.apps, manifestFor: () => null, isEnabled: () => false, quit: [], allTabContributions: [] } }),
}))
// What an edition serving an organization account hands the menu; null, as the community edition answers, for every other test.
const organization = vi.hoisted(() => ({ menu: null as null | ManagedMenu }))
vi.mock('@gugu/edition/renderer', async original => {
  const { edition } = await original<typeof import('@gugu/edition/renderer')>()
  return { edition: { ...edition, me: { ...edition.me, useMenu: () => organization.menu } } }
})
beforeEach(() => { dock.apps = []; organization.menu = null })

installShellSlots()
const auth = { id: 'u1', email: 'u@e.com', nickname: 'Yang' }
const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const slot = document.createElement('div')
document.body.append(slot)

async function renderMe(props: { pendingContactsCount?: number; rail?: boolean } = {}) {
  const onTabChange = vi.fn()
  const harness = createReactHarness()
  await renderWithAppProviders(harness, createNode(MeHost, { onTabChange, pendingContactsCount: props.pendingContactsCount ?? 0 }), { auth })
  await act(async () => readShellSlots()!.setSlot(`${ME_SLOT_PREFIX}test`, slot, props.rail ? 'rail' : 'open'))
  return { harness, onTabChange }
}

afterEach(async () => {
  await act(async () => readShellSlots()!.setSlot(`${ME_SLOT_PREFIX}test`, null))
})

it('draws each account from its own picture and follows the theme without borrowing the shown account’s brand', async () => {
  const harness = createReactHarness()
  const previous = document.documentElement.dataset.theme
  const account = { accountId: 'other', email: null, signedOut: false }
  const person = { ...account, kind: 'personal', name: null }
  const organization = { ...account, kind: 'organization', name: 'Design Studio' }
  const render = (space: object) => harness.render(createNode(SpaceMark, { space }))
  const image = () => harness.container.querySelector('img')
  try {
    document.documentElement.dataset.theme = 'light'
    await render({ ...person, avatarUrl: 'https://example.test/storage/v1/object/public/avatars/other.png' })
    expect(image()?.src).toBe('https://example.test/storage/v1/object/public/avatars/other.png')
    await render(person)
    expect(harness.container.querySelector('[data-face="human"]')).not.toBeNull()
    await render({ ...organization, logo: 'light.png', logoDark: 'dark.png' })
    expect(image()?.getAttribute('src')).toBe('light.png')
    await act(async () => { document.documentElement.dataset.theme = 'dark' })
    expect(image()?.getAttribute('src')).toBe('dark.png')
    await render({ ...organization, logo: 'only.png' })
    expect(image()?.getAttribute('src')).toBe('only.png')
    await render(organization)
    expect(image()).toBeNull()
    expect(harness.container.textContent).toBe('D')
    await render({ ...organization, name: null, email: 'work@example.test' })
    expect(harness.container.textContent).toBe('W')
  } finally {
    harness.cleanup()
    if (previous === undefined) delete document.documentElement.dataset.theme
    else document.documentElement.dataset.theme = previous
  }
})

describe('my menu at the foot of the sidebar', () => {
  it('is drawn into the slot: my avatar and, open, my name; on the rail the avatar only', async () => {
    const { harness } = await renderMe()
    try {
      const trigger = slot.querySelector<HTMLElement>('[data-testid="me-menu-trigger"]')!
      expect(trigger.textContent).toContain('Yang')
    } finally {
      harness.cleanup()
    }
    const rail = await renderMe({ rail: true })
    try {
      expect(slot.querySelector('[data-testid="me-menu-trigger"]')!.textContent).not.toContain('Yang')
    } finally {
      rail.harness.cleanup()
    }
  })

  it('holds the rail\'s places: 联系人 and 设置 open their tabs and close the menu', async () => {
    const { harness, onTabChange } = await renderMe()
    try {
      await clickElement(slot.querySelector<HTMLElement>('[data-testid="me-menu-trigger"]')!)
      expect(byTestId('me-menu')).not.toBeNull()
      expect(byTestId(AUTOMATION_TEST_IDS.sidebarAppsNav)).not.toBeNull()
      await clickElement(byTestId(AUTOMATION_TEST_IDS.sidebarContactsNav)!)
      expect(onTabChange).toHaveBeenCalledWith('contacts')
      await clickElement(slot.querySelector<HTMLElement>('[data-testid="me-menu-trigger"]')!)
      await clickElement(byTestId(AUTOMATION_TEST_IDS.sidebarSettingsNav)!)
      expect(onTabChange).toHaveBeenCalledWith('settings')
    } finally {
      harness.cleanup()
    }
  })

  it('the feedback row opens feedback once and leaves settings closed', async () => {
    const opened = vi.fn()
    window.addEventListener(UI_EVENTS.sessionpageOpenFeedback, opened)
    const { harness, onTabChange } = await renderMe()
    try {
      await clickElement(slot.querySelector<HTMLElement>('[data-testid="me-menu-trigger"]')!)
      const feedback = byTestId('me-feedback')!
      expect(feedback.tagName).toBe('BUTTON')
      expect(feedback.querySelector('svg')).not.toBeNull()
      expect(feedback.parentElement!.closest('button'), 'no button inside a button').toBeNull()
      expect(feedback.getAttribute('aria-label')).toBe('问题反馈')
      await clickElement(feedback)
      expect(opened).toHaveBeenCalledTimes(1)
      expect(onTabChange).not.toHaveBeenCalled()
    } finally {
      harness.cleanup(); window.removeEventListener(UI_EVENTS.sessionpageOpenFeedback, opened)
    }
  })

  it('keeps settings without a feedback row when the installation lacks feedback', async () => {
    resetInstallationCapabilitiesForTest({ release: 'community', capabilities: new Set() })
    const { harness } = await renderMe()
    try {
      await clickElement(slot.querySelector<HTMLElement>('[data-testid="me-menu-trigger"]')!)
      expect(byTestId(AUTOMATION_TEST_IDS.sidebarSettingsNav)).not.toBeNull()
      expect(byTestId('me-feedback')).toBeNull()
    } finally {
      harness.cleanup()
    }
  })

  // shuxue 12-18: the dock's App icons stand alone, with no 应用 title or fold line above them.
  it('draws the dock\'s Apps as icons alone, with no title line above them', async () => {
    dock.apps = [{ extensionId: 'app.one', name: 'One', kind: 'one', iconDataUrl: null }, { extensionId: 'app.two', name: 'Two', kind: 'two', iconDataUrl: null }]
    const { harness } = await renderMe()
    try {
      await clickElement(slot.querySelector<HTMLElement>('[data-testid="me-menu-trigger"]')!)
      const docked = byTestId(AUTOMATION_TEST_IDS.sidebarDock)!
      expect([...docked.querySelectorAll<HTMLElement>('[data-dock-app]')].map(item => item.dataset.dockApp)).toEqual(['app.one', 'app.two'])
      expect(docked.querySelector('[aria-expanded]'), 'no fold line').toBeNull()
      expect(docked.textContent, 'no title').not.toContain('应用')
    } finally {
      harness.cleanup()
    }
  })

  it.each([[false, '未连接'], [true, '']] as const)('the link down is said at my name (on the rail %s: the dot alone), and goes once it is up', async (rail, word) => {
    const { harness } = await renderMe({ rail })
    const said = () => slot.querySelector('[role="status"][data-testid="link-down"]')
    try {
      expect(said()).toBeNull()
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      await act(async () => link.os(false))
      await act(async () => { vi.advanceTimersByTime(1_900) })
      expect(said()).toBeNull() // @@@shown-down
      await act(async () => { vi.advanceTimersByTime(100) })
      expect(said()?.textContent).toBe(word)
      await act(async () => link.os(true))
      expect(said()).toBeNull()
    } finally {
      vi.useRealTimers()
      harness.cleanup()
    }
  })

  it('a contact request puts a dot on my avatar and on 联系人', async () => {
    const { harness } = await renderMe({ pendingContactsCount: 2 })
    try {
      expect(slot.querySelector('[data-testid="me-menu-trigger"] .gg-sidebar-badge')).not.toBeNull()
      await clickElement(slot.querySelector<HTMLElement>('[data-testid="me-menu-trigger"]')!)
      expect(byTestId(AUTOMATION_TEST_IDS.sidebarContactsNav)!.querySelector('.gg-sidebar-badge')).not.toBeNull()
    } finally {
      harness.cleanup()
    }
  })
})

describe('剩余积分 in my menu', () => {
  it('shows what can be spent (plan period plus wallet, less holds), not the wallet alone', async () => {
    const { menuCredits } = await import('../../../../apps/desktop/src/components/me/menuCredits')
    const { formatCredits } = await import('../../../../apps/desktop/src/lib/billing')
    const power = { spendable: 3014.25 } as never
    expect(menuCredits({ state: 'value', balance: 14.25, power } as never)).toBe(formatCredits(3014.25))
    expect(menuCredits({ state: 'value', balance: 14.25, power: null } as never)).toBe(formatCredits(14.25))
    expect(menuCredits({ state: 'value', balance: null, power: null } as never)).toBeNull()
    expect(menuCredits({ state: 'unknown', balance: null, power: null } as never)).toBeUndefined()
  })

  it('is low on the one low-balance line, over what is shown: under 1, and not at 0 or unread', async () => {
    const { menuCreditsLow } = await import('../../../../apps/desktop/src/components/me/menuCredits')
    const low = (balance: number | null, spendable?: number) => menuCreditsLow({ state: 'value', balance, power: spendable === undefined ? null : { spendable } } as never)
    expect([low(0.4), low(0.14, 345), low(345, 0.14), low(1), low(0), low(null)]).toEqual([true, false, true, false, false, false])
  })
})


describe('the personal edition\'s menu', () => {
  it('offers no team entry to a personal account', async () => {
    const { harness } = await renderMe()
    try {
      await clickElement(slot.querySelector<HTMLElement>('[data-testid="me-menu-trigger"]')!)
      expect([...document.querySelectorAll('.gg-me-row')].some(row => row.textContent === '团队')).toBe(false)
    } finally { harness.cleanup() }
  })
})

describe('an organization account', () => {
  it('says its month against its cap under its credits, and an unreadable balance in a word with the whole sentence to a screen reader', async () => {
    organization.menu = { label: '组织积分', balance: null, note: '本月 12 / 50', openUsage: vi.fn(), entry: { label: '组织', open: vi.fn() } }
    const { harness } = await renderMe()
    try {
      await clickElement(slot.querySelector<HTMLElement>('[data-testid="me-menu-trigger"]')!)
      const usage = byTestId('sidebar-usage')!
      expect(usage.querySelector('[role="status"] [aria-hidden]')!.textContent).toBe('没读到')
      expect(usage.querySelector('[role="status"] .sr-only')!.textContent).toBe('无法读取用量，请重试。')
      expect(usage.nextElementSibling!.textContent).toBe('本月 12 / 50')
    } finally { harness.cleanup() }
  })

  const open = vi.fn()
  const managed = (): ManagedMenu => ({ label: '组织积分', balance: '1,236', note: null, openUsage: vi.fn(), entry: { label: '组织', open } })
  const row = () => [...document.querySelectorAll<HTMLElement>('.gg-me-row')].find(row => row.textContent === '组织')

  it.each([false, true])('has its organization as an icon at the foot, not in my menu (on the rail %s)', async (rail) => {
    organization.menu = managed()
    open.mockClear()
    const { harness } = await renderMe({ rail })
    try {
      const entry = slot.querySelector<HTMLElement>('[data-testid="sidebar-organization"]')!
      expect(entry.getAttribute('aria-label')).toBe('组织')
      expect(entry.textContent).toBe('')
      await clickElement(entry)
      expect(open).toHaveBeenCalledTimes(1)
      await clickElement(slot.querySelector<HTMLElement>('[data-testid="me-menu-trigger"]')!)
      expect(byTestId('me-menu')).not.toBeNull()
      expect(row()).toBeUndefined()
    } finally { harness.cleanup() }
  })
})
