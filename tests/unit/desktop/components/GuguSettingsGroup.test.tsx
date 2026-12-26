// @vitest-environment jsdom
// Settings has nothing of the retired assistant; connected apps live in the connector market.
import { act, createElement, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createNode, createReactHarness, renderWithAppProviders } from '../../../support/testHarness'

type Mine = { contact: { id: string; display_name: string; avatar: string | null } | null; agentId: string | null; loading: boolean; error: string | null }
const authority = vi.hoisted(() => ({ mode: 'legacy' as 'legacy' | 'owner' }))
vi.mock('@/lib/connectionBridge',() => ({ useConnectionAuthority: () => ({ route: { mode: authority.mode,epoch: '0',phase: 'stable',acceptingNewOperations: true } }) }))
const mine = vi.hoisted(() => ({ value: { contact: null, agentId: null, loading: false, error: null } as Mine }))
// 这台宿主有没有本机运行时(桌面 = 有;手机 / 网页 = 没有):会议提醒读的是桌面主进程的日历,手机壳里没有那一层。
const runtime = vi.hoisted(() => ({ agentRuntime: true, sessionHost: true }))
vi.mock('../../../../apps/desktop/src/platform', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../apps/desktop/src/platform')>()
  return {
    ...actual,
    platform: new Proxy(actual.platform, {
      get: (target, key) => (key === 'capabilities' ? { ...target.capabilities, ...runtime, mobileApps: true } : Reflect.get(target, key)),
    }),
  }
})
// Account routes read the signed-in test user's settings row. An empty row is the fixture, not a live PostgREST read.
vi.mock('@gugu/core/cloud/userSettings', async original => ({ ...await original<object>(), readUserSettingsConfig: async () => ({}) }))
vi.mock('../../../../apps/desktop/src/lib/retiredAssistant', async (importOriginal) => ({ ...(await importOriginal<object>()), retiredAssistant: { refresh: async () => undefined } }))
const invoke = vi.hoisted(() => vi.fn(async () => ({ ok: true })))
vi.mock('../../../../apps/desktop/src/session/renderer/lib/ipc', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../apps/desktop/src/session/renderer/lib/ipc')>()),
  invokeOnMachine: invoke,
}))

const sessionSection = vi.hoisted(() => ({ props: null as unknown }))
vi.mock('../../../../apps/desktop/src/components/sessionpage/SessionSettingsSection', () => ({
  SessionSettingsSection: (props: unknown) => {
    sessionSection.props = props
    return createElement('div', { 'data-testid': 'session-section' })
  },
}))
const wake = vi.hoisted(() => vi.fn(async () => {}))
// Whether the market has the cloud computer tab is the billing server's answer: none here.
vi.mock('../../../../apps/desktop/src/lib/billing/myCloudComputer', async (importOriginal) => ({
  ...(await importOriginal<object>()), useCloudComputersTab: () => false,
}))
// The cloud computer reading the page is drawn with (the replica's three states; here always read).
const shownCloud = vi.hoisted(() => ({ reading: { state: 'unknown' } as unknown }))
vi.mock('../../../../apps/desktop/src/lib/cloudComputer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../apps/desktop/src/lib/cloudComputer')>()),
  useCloudComputer: () => shownCloud.reading,
  wakeCloudComputer: wake,
}))

const { SettingsPanel } = await import('../../../../apps/desktop/src/components/SettingsPanel')
const { DevicesContext } = await import('../../../../apps/desktop/src/store/devicesContext')

const CONTACT = { id: 'a1', display_name: '小咕', avatar: null }
const cloudValue = (value: unknown) => ({ state: 'value', value, stale: false, error: null })
const awake = cloudValue({ available: true, snapshot: { state: 'awake', deviceId: 'cloud-1', error: null, since: null } })
const asleep = cloudValue({ available: true, snapshot: { state: 'asleep', deviceId: 'cloud-1', error: null, since: null } })

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => { harness = createReactHarness() })
afterEach(() => {
  harness.cleanup()
  mine.value = { contact: null, agentId: null, loading: false, error: null }
  sessionSection.props = null
  wake.mockClear()
  invoke.mockClear()
  runtime.agentRuntime = true
  runtime.sessionHost = true
  authority.mode = 'legacy'
})

async function render(node: ReactNode, cloud: typeof awake | typeof asleep, updateAgentProfile = vi.fn(async () => {}), devices: unknown[] = []) {
  shownCloud.reading = cloud
  const value = {
    devices, loading: false, error: null, refresh: async () => {}, rename: async () => {}, remove: async () => {},
    listBoundAgents: async () => [],
  }
  await renderWithAppProviders(harness, createElement(DevicesContext.Provider, { value: value as never }, node), {
    auth: { id: 'u1', email: 'u@e.com', nickname: 'U' },
    contacts: { updateAgentProfile } as never,
  })
  return updateAgentProfile
}
const q = (testId: string) => harness.container.querySelector<HTMLElement>(`[data-testid="${testId}"]`)


describe('Settings has nothing of the assistant', () => {
  it.each([
    ['assistant', false], ['channels', false],
    ['assistant', true],
  ] as const)('a %s route draws the account, not the assistant (mobile=%s; connections kept in its home)', async (section, mobile) => {
    mine.value = { contact: CONTACT, agentId: 'a1', loading: false, error: null }
    await render(createNode(SettingsPanel, { initialSection: section, inline: true, mobile, pane: 'detail' }), awake)
    expect(harness.container.querySelector('[data-settings-section="account"]')).not.toBeNull()
    expect(q('settings-assistant')).toBeNull()
    expect(q('settings-connectors')).toBeNull()
    expect(q('settings-nav-assistant')).toBeNull()
    if (mobile) expect(q('settings-nav-connectors')).toBeNull()
  })

  // The person's prompts are 「我的提示词」 on the Apps page's skills Installed page (owner msg:bdfed5e1), not a Settings page.
  it.each(['legacy', 'owner'] as const)('desktop settings has no prompts page in %s mode', async mode => {
    authority.mode = mode
    await render(createNode(SettingsPanel, { inline: true }), awake)
    expect(q('settings-nav-sessions')).not.toBeNull()
    expect(q('settings-nav-connectors')).toBeNull()
    expect(q('settings-nav-prompts')).toBeNull()
  })
})

describe('the person\'s own connected apps on the phone', () => {
  it('lists Marketplace after Devices and accepts existing connector routes', async () => {
    authority.mode = 'owner'
    await render(createNode(SettingsPanel, { inline: true, mobile: true, pane: 'nav' }), awake)
    const row = q('settings-nav-apps')!
    expect(row.textContent).toContain('市场')
    const group = row.closest('[role="group"]')
    expect(group?.getAttribute('data-group')).toBe('work')
    const rows = [...group!.querySelectorAll('[data-testid^="settings-nav-"]')]
    expect(rows[rows.indexOf(row) - 1]).toBe(q('settings-nav-devices'))
    expect([...harness.container.querySelectorAll('.gg-settings-nav-caption')].map((el) => el.textContent)).not.toContain('咕咕')
    expect(q('settings-nav-connectors')).toBeNull()
    expect(q('settings-nav-assistant')).toBeNull()
    expect(harness.container.textContent).not.toMatch(/资料/)
    for (const section of ['connectors', 'channels'] as const) {
      harness.cleanup(); harness = createReactHarness(); sessionSection.props = null
      await render(createNode(SettingsPanel, { initialSection: section, inline: true, mobile: true, pane: 'detail' }), awake)
      // Settings loads the Marketplace lazily; await that import before checking its route.
      await act(async () => { await vi.dynamicImportSettled() })
      await vi.waitFor(() => expect(q('phone-market')?.querySelector('[role="tabpanel"][aria-label="连接器"]')).toBeTruthy())
      expect(sessionSection.props).toMatchObject({ section: 'connectors', context: { connectionRoute: { mode: 'owner' } } })
    }
  })
})
