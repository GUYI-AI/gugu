// @vitest-environment jsdom
// Settings has nothing of the retired assistant; its connected apps live in the connections page (ConnectorsSection).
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
vi.mock('../../../../apps/desktop/src/lib/myAssistant', () => ({ myAssistant: { refresh: async () => undefined }, useMyAssistantContact: () => ({ homeDeviceId: (mine.value as { homeDeviceId?: string }).homeDeviceId ?? 'cloud-1', contact: mine.value.contact,
  reading: mine.value.loading ? { state: 'unknown' } : mine.value.error ? { state: 'error', error: new Error(mine.value.error) }
    : { state: 'value', value: { agentId: mine.value.agentId, provisionDeviceId: 'cloud-1' }, stale: false, error: (mine.value as { keptError?: Error }).keptError ?? null } }) }))

vi.mock('../../../../apps/desktop/src/components/assistant/AssistantShellHost', () => ({
  AssistantStatusGroups: ({ assistantName }: { assistantName: string }) => createElement('div', { 'data-testid': 'status-groups' }, assistantName),
  OnboardingSlot: () => createElement('div', { 'data-testid': 'onboarding-slot' }),
}))
// 住电脑的几组是它自己的组件测的;这里只认它按「住哪」被画出来。
vi.mock('../../../../apps/desktop/src/components/assistant/ComputerHomeSettings', () => ({
  ComputerHomeGroups: () => createElement('div', { 'data-testid': 'computer-home-groups' }),
}))
vi.mock('../../../../apps/desktop/src/components/agentsettings/AgentSettingsModal', () => ({
  AgentSettingsModal: ({ initialTab }: { initialTab?: string }) => createElement('div', { 'data-testid': 'agent-settings-modal', 'data-tab': initialTab }),
}))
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
// The cloud computer reading the page is drawn with (the replica's three states; here always read).
const shownCloud = vi.hoisted(() => ({ reading: { state: 'unknown' } as unknown }))
vi.mock('../../../../apps/desktop/src/lib/cloudComputer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../apps/desktop/src/lib/cloudComputer')>()),
  useCloudComputer: () => shownCloud.reading,
  wakeCloudComputer: wake,
}))

const { SettingsPanel } = await import('../../../../apps/desktop/src/components/SettingsPanel')
const { ConnectorsSection } = await import('../../../../apps/desktop/src/components/settings/ConnectorsSection')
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


describe('咕咕的连接应用(画在它 App 的面板上)', () => {
  it('应用列表委托给会话页，不再混入设备授权或三格页签', async () => {
    mine.value = { contact: CONTACT, agentId: 'a1', loading: false, error: null }
    await render(createNode(ConnectorsSection, {}), awake)
    expect(sessionSection.props).toMatchObject({ section: 'connectors', context: { home: { kind: 'cloud',deviceId: 'cloud-1' }, assistantName: '小咕' } })
    const tabs = [...harness.container.querySelectorAll<HTMLElement>('[role="tab"]')]
    // Owner 2026-10-27: apps have one list; device grants live in Settings → Permissions.
    expect(tabs).toHaveLength(0)
    expect(q('this-device')).toBeNull()
    expect(q('other-devices')).toBeNull()
  })

  it('住在自己的电脑时仍读那台电脑的应用账号，不增加分类或叫醒动作', async () => {
    mine.value = { contact: CONTACT, agentId: 'a1', loading: false, error: null, homeDeviceId: 'mac-1' } as never
    await render(createNode(ConnectorsSection, {}), asleep, vi.fn(async () => {}), [
      { device_id: 'mac-1', label: 'MacBook', is_online: true, is_current_device: true },
    ])
    expect(sessionSection.props).toMatchObject({ section: 'connectors', context: { home: { kind: 'computer', deviceId: 'mac-1' }, assistantName: '小咕' } })
    const tabs = [...harness.container.querySelectorAll<HTMLElement>('[role="tab"]')]
    expect(tabs).toHaveLength(0)
    expect(wake).not.toHaveBeenCalled()
  })

  it('serves account application settings while the host sleeps without showing a connection gate', async () => {
    mine.value = { contact: CONTACT,agentId: 'a1',loading: false,error: null }
    await render(createNode(ConnectorsSection,{}),asleep)
    expect(sessionSection.props).toMatchObject({ section: 'connectors',context: { home: { deviceId: 'cloud-1' } } })
    expect(wake).not.toHaveBeenCalled()
    expect(harness.container.textContent).not.toMatch(/正在连接|连不上|重新连接/)
    expect(q('settings-connectors-retry')).toBeNull()
  })
  it('does not prepare a host after a previous wake failure', async () => {
    mine.value = { contact: CONTACT,agentId: 'a1',loading: false,error: null }
    await render(createNode(ConnectorsSection,{}),{ ...asleep, error: new Error('unavailable') } as never)
    expect(sessionSection.props).not.toBeNull()
    expect(wake).not.toHaveBeenCalled()
  })
})


// Owner 11-12「设置里面不应该有咕咕设置吧?」: Settings never draws the assistant's pages, whatever names them (an old link,
// a route that slipped past MainLayout): it shows the account instead. Its pages are in its App (assistantSettingsInApp.test.tsx).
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

  it.each(['legacy', 'owner'] as const)('offers saved prompts in desktop settings in %s mode', async mode => {
    authority.mode = mode
    await render(createNode(SettingsPanel, { initialSection: 'prompts', inline: true }), awake)
    expect(q('settings-nav-connectors')).toBeNull()
    expect(q('settings-nav-prompts')).not.toBeNull()
    expect(sessionSection.props).toEqual({ section: 'prompts' })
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
