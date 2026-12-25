// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Device, DeviceSessionSummary } from '@gugu/core/shared/types/chat'
import type {
  SessionpageSessionsListResult,
  SessionpageSessionSummary,
} from '@gugu/session-core/session-record/contract'
import { ProjectsPage } from '../../../apps/desktop/src/mobile/agent-watch/ProjectsPage'
import {
  retainDeviceSessions,
  updateDeviceSessions,
} from '../../../apps/desktop/src/session/renderer/lib/remote-sessions/session-directory'
import { createReactHarness } from '../../support/testHarness'
import { viewStateCache } from '../../../apps/desktop/src/session/renderer/lib/stores/view-state-cache'
import { readInterface, writeInterface } from '../../../apps/desktop/src/lib/workspace/workspace'

const rpc = vi.hoisted(() => ({
  list: { projects: [], sessions: [] } as SessionpageSessionsListResult,
  updateSession: vi.fn(),
  cancelPhoneSessionTurn: vi.fn(),
}))
/** 设备 store 的读数(「项目」页自己读它,不再由路由交一台机器进来)。 */
const store = vi.hoisted(() => ({ devices: [] as Device[], phones: [] as Device[] }))
vi.mock('../../../apps/desktop/src/store/devicesContext', () => ({
  useDevicesStore: () => ({ devices: store.devices, phones: store.phones, loading: false, error: null }),
}))

vi.mock('../../../apps/desktop/src/components/session-watch/sessionpage-rpc', () => ({
  listSessions: vi.fn(async () => rpc.list),
  subscribeSessionsList: vi.fn(async () => ({})),
  unsubscribeSessionsList: vi.fn(async () => ({})),
  subscribeSessionsListEvents: vi.fn(() => () => undefined),
  onLinkChange: vi.fn(() => () => undefined),
  deleteSession: vi.fn(),
  updateSession: rpc.updateSession,
  cancelPhoneSessionTurn: rpc.cancelPhoneSessionTurn,
}))
/** 通讯录里自己的 agent(显示名只有 identity.users 那一份,手机上就在这里)。 */
const contacts = vi.hoisted(() => ({ list: [{ id: 'agent-1', display_name: 'Codex 3' }, { id: 'agent-7', display_name: 'Claude 7' }] }))
vi.mock('../../../apps/desktop/src/store/contactsContext', () => ({ useContactsStore: () => ({ contacts: contacts.list }) }))
const phoneNetwork = vi.hoisted(() => ({ online: true }))
// The second line of a failed page is drawn by the phone shell only.
const shell = vi.hoisted(() => ({ phone: false }))
vi.mock('../../../apps/desktop/src/hooks/useMobileShell', async original => ({ ...await original<typeof import('../../../apps/desktop/src/hooks/useMobileShell')>(), useMobileShell: () => shell.phone }))
vi.mock('../../../apps/desktop/src/hooks/useNetworkOnline', () => ({ useNetworkOnline: () => phoneNetwork.online }))
vi.mock('@renderer/lib/remote-sessions/session-list-cache', () => ({
  readCachedSessionList: vi.fn(async () => null),
  writeCachedSessionList: vi.fn(),
}))

const summary = (
  sessionId: string,
  minute: number,
  extra: Partial<SessionpageSessionSummary> = {},
): SessionpageSessionSummary => ({
  conversationId: sessionId,
  projectId: 'p1',
  title: `title-${sessionId}`,
  harness: 'codex',
  runtime: 'acp',
  agentStatus: null,
  lastInteractedAt: `2026-09-27T10:${String(minute).padStart(2, '0')}:00.000Z`,
  supported: true,
  ...extra,
})

const device = (overrides: Partial<Device> = {}): Device => ({
  device_id: 'device-1',
  label: 'Mac',
  hostname: 'mac',
  platform: 'darwin',
  status: 'online',
  last_seen_at: '2026-09-27T10:00:00.000Z',
  is_online: true,
  capabilities: { terminals: [], runtimes: [] },
  ...overrides,
})

const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => {
  harness = createReactHarness()
  localStorage.clear(); viewStateCache.forget('view:'); viewStateCache.forget('workspace:'); viewStateCache.forgetMemory('workspace:')
  rpc.updateSession.mockReset()
  rpc.cancelPhoneSessionTurn.mockReset().mockResolvedValue({ cancelled: true })
  store.devices = []
  store.phones = []
})
afterEach(() => {
  harness.cleanup()
  retainDeviceSessions([])
  delete (HTMLElement.prototype as Partial<HTMLElement>).getAnimations
})

const pinnedSection = () => harness.container.querySelector('[data-testid="agent-watch-pinned-section"]')
const projectSection = () => harness.container.querySelector('[data-testid="agent-watch-session-group"]')
const row = (root: Element | null, id: string) => root?.querySelector(`[data-session-id="${id}"]`) ?? null
const scrollMemo = () => ({ current: 0 })
const noop = () => undefined

/** 把「项目」页挂在这些机器上(设备 store 的读数 + 目录那一格由壳根的同步写,各测自己写)。 */
async function renderPage(devices: Device[], props: Partial<React.ComponentProps<typeof ProjectsPage>> = {}) {
  store.devices = devices
  await harness.render(<ProjectsPage onOpenSession={noop} scrollMemo={scrollMemo()} {...props} />)
  await flush()
}

/** 目录那一格由壳根的同步写(这里替它写,也替机器推列表)。 */
function online(deviceId: string, sessions: SessionpageSessionSummary[]) {
  updateDeviceSessions(deviceId, {
    projects: [{ id: 'p1', name: 'Repo', path: '/repo' }],
    sessions,
    cached: false,
    loading: false,
    error: null,
  })
}

async function renderOnline(sessions: SessionpageSessionSummary[]) {
  rpc.list = { projects: [{ id: 'p1', name: 'Repo', path: '/repo' }], sessions }
  online('device-1', sessions)
  await renderPage([device()])
}

describe('ProjectsPage — 置顶分区与父子树(对齐桌面侧栏)', () => {
  it('置顶的会话在顶部「置顶」分区,不在项目分区', async () => {
    await renderOnline([summary('pinned', 1, { isPinned: true }), summary('plain', 2)])
    expect(row(pinnedSection(), 'pinned')).not.toBeNull()
    expect(row(projectSection(), 'pinned')).toBeNull()
    expect(row(projectSection(), 'plain')).not.toBeNull()
  })

  it('一个任务一个名字:行只写会话的 title,通讯录里那份 agent 名 ❌ 当第二个名字摆上去', async () => {
    await renderOnline([summary('named', 1, { agent: { userId: 'agent-1' } }), summary('bare', 2, { agent: null })])
    expect(row(projectSection(), 'named')?.textContent).not.toContain('Codex 3')
  })

  it('owner 10-09 第二行只留 harness 与时间:不写状态词(图标就是它),名字在标题行说过不重复', async () => {
    await renderOnline([
      summary('named', 1, { agentStatus: 'working', agent: { userId: 'agent-1' } }),
      summary('bare', 2, { agentStatus: 'working', agent: null }),
    ])
    const parts = (id: string) => [...(row(projectSection(), id)?.querySelectorAll('.gg-aw-item-part') ?? [])].map((el) => el.textContent)
    expect(parts('named')).toHaveLength(2)
    expect(parts('named')[0]).toBe('Codex')
    expect(parts('bare')).toHaveLength(2)
    expect(parts('bare')[0]).toBe('Codex')
  })

  it('draws no pinned section while nothing is pinned', async () => {
    await renderOnline([summary('plain', 2)])
    expect(pinnedSection()).toBeNull()
    expect(row(projectSection(), 'plain')).not.toBeNull()
  })

  it('子会话默认展开、缩进一层;点父行的开关收起', async () => {
    await renderOnline([summary('parent', 1), summary('child', 2, { parentConversationId: 'parent' })])
    const child = row(projectSection(), 'child')
    expect(child?.closest('.gg-aw-item-wrap')?.getAttribute('data-depth')).toBe('1')
    const toggle = harness.container.querySelector<HTMLButtonElement>('[data-testid="agent-watch-session-children-toggle"]')
    expect(toggle?.getAttribute('aria-expanded')).toBe('true')
    await act(async () => toggle!.click())
    expect(row(projectSection(), 'child')).toBeNull()
    expect(row(projectSection(), 'parent')).not.toBeNull()
  })

  it('在手机上置顶,这一行当场移进「置顶」分区', async () => {
    await renderOnline([summary('target', 1), summary('other', 2)])
    // 宿主那一侧:置顶写进库、发 sessionChanged{isPinned},列表订阅随之推整份(service.ts changesSessionList)。
    rpc.updateSession.mockImplementation(async () => {
      online('device-1', rpc.list.sessions.map((s) => (s.conversationId === 'target' ? { ...s, isPinned: true } : s)))
      return { title: 'title-target', isPinned: true, archived: false }
    })
    const menu = row(projectSection(), 'target')!
      .closest('.gg-aw-item-wrap')!
      .querySelector<HTMLButtonElement>('[data-testid="agent-watch-session-menu"]')!
    await act(async () => menu.click())
    expect(document.querySelector('[role="menu"]'), 'owner 10-26:贴着 ⋯ 弹菜单,❌ 底部抽屉').not.toBeNull()
    await act(async () => document.querySelector<HTMLElement>('[data-testid="agent-watch-session-pin"]')!.click())
    expect(document.querySelector('[data-testid="agent-watch-session-pin"]'), '点了就收').toBeNull()
    await flush()
    expect(rpc.updateSession).toHaveBeenCalledWith('device-1', { conversationId: 'target', pinned: true })
    expect(row(pinnedSection(), 'target')).not.toBeNull()
    expect(row(projectSection(), 'target')).toBeNull()
  })

  it('机器离线读心跳摘要:带 isPinned 的进「置顶」分区,老宿主不带这个键就不画置顶', async () => {
    const digest = (extra: Partial<DeviceSessionSummary>): DeviceSessionSummary[] => [{
      conversationId: 'offline-1',
      projectId: 'p1',
      projectName: 'Repo',
      title: 'offline',
      harness: 'codex',
      agentStatus: null,
      lastInteractedAt: '2026-09-27T10:00:00.000Z',
      supported: true,
      ...extra,
    }]
    const offline = (session_digest: DeviceSessionSummary[]) =>
      device({ is_online: false, status: 'offline', session_digest })

    const pinnedDevice = offline(digest({ isPinned: true }))
    await renderPage([pinnedDevice])
    expect(row(pinnedSection(), 'offline-1')).not.toBeNull()

    const plainDevice = offline(digest({}))
    await renderPage([plainDevice])
    expect(pinnedSection()).toBeNull()
    expect(row(projectSection(), 'offline-1')).not.toBeNull()
  })

  // owner 2026-10-09:进 Chole 看得到 125,看不到它下面在 ThinkPad 上的子会话。
  it('跨机器:别的机器上的子会话挂在父会话下,行上 ❌ 机器名(owner 10-28);点开交出它所在的机器', async () => {
    const chole = device({ device_id: 'chole', label: 'Chole' })
    const thinkpad = device({ device_id: 'thinkpad', label: 'ThinkPad' })
    online('chole', [summary('125', 1)])
    online('thinkpad', [summary('lane', 2, { parentConversationId: '125', agent: { userId: 'agent-7' } })])
    const opened: Array<[string, string]> = []
    await renderPage([chole, thinkpad], { onOpenSession: (deviceId, s) => { opened.push([deviceId, s.conversationId]) } })
    const child = row(projectSection(), 'lane')
    expect(child?.closest('.gg-aw-item-wrap')?.getAttribute('data-depth')).toBe('1')
    expect(child?.querySelector('.gg-aw-item-meta')?.textContent).not.toContain('ThinkPad')
    await act(async () => (child as HTMLButtonElement).click())
    expect(opened).toEqual([['thinkpad', 'lane']])

    // 阴控:ThinkPad 自己的分区(它上面有自己的项目)不再把它当散的根 —— 整页只有这一行。
    expect(harness.container.querySelectorAll('[data-session-id="lane"]')).toHaveLength(1)
  })

  it('跨机器:子会话那台机器离线 —— 读它的心跳摘要,行在、打不开;父会话照常打得开', async () => {
    const chole = device({ device_id: 'chole', label: 'Chole' })
    const thinkpad = device({
      device_id: 'thinkpad',
      label: 'ThinkPad',
      is_online: false,
      status: 'offline',
      session_digest: [{
        conversationId: 'lane',
        projectId: 't',
        projectName: 'T',
        title: 'lane',
        harness: 'claude',
        agentStatus: null,
        lastInteractedAt: '2026-09-27T10:02:00.000Z',
        supported: true,
        parentConversationId: '125',
      }],
    })
    online('chole', [summary('125', 1)])
    await renderPage([chole, thinkpad])
    expect((row(projectSection(), 'lane') as HTMLButtonElement | null)?.disabled).toBe(true)
    expect(row(projectSection(), 'lane')?.closest('.gg-aw-item-wrap')?.querySelector('[data-testid="agent-watch-session-menu"]')).toBeNull()
    expect((row(projectSection(), '125') as HTMLButtonElement | null)?.disabled).toBe(false)
  })
})

// #7199 owner 10-16:手机底栏「项目」= 所有机器上的项目一页;机器是分区页头上的属性。
describe('ProjectsPage — 所有机器一页', () => {
  it('页头带统一的返回键,点它走推它那一层给的返回(与系统返回同一个动作)', async () => {
    const onBack = vi.fn()
    await renderPage([device()], { onBack })
    const back = harness.container.querySelector<HTMLButtonElement>('[data-testid="agent-watch-projects"] [data-phone-page-back]')
    expect(back).not.toBeNull()
    await act(async () => back!.click())
    expect(onBack).toHaveBeenCalledOnce()
  })

  const repo = { id: 'p1', name: 'Repo', path: '/repo' }
  const mac = device({ device_id: 'mac', label: 'Mac' })
  const thinkpad = device({ device_id: 'thinkpad', label: 'ThinkPad' })

  const write = (deviceId: string, sessions: SessionpageSessionSummary[], projects = [repo]) =>
    updateDeviceSessions(deviceId, { projects, sessions, cached: false, loading: false, error: null })
  const groups = () => [...harness.container.querySelectorAll('[data-testid="agent-watch-session-group"]')]
  // The section's name, without the machine's connection state that the same heading carries (owner 11-08).
  const heading = (el: Element) => {
    const toggle = el.querySelector('[data-testid="agent-watch-session-group-toggle"]')?.cloneNode(true) as Element | undefined
    toggle?.querySelector('[data-testid="agent-watch-machine-state"]')?.remove()
    toggle?.querySelector('.gg-aw-group-count')?.remove()
    return toggle?.textContent
  }
  const machineState = (root: ParentNode) => root.querySelector('[data-testid="agent-watch-machine-state"]')
  const metaOf = (id: string) => harness.container.querySelector(`[data-session-id="${id}"]`)?.querySelector('.gg-aw-item-meta')?.textContent ?? ''

  it('手机与电脑会话都打开任务时间线，手机不需要私聊绑定', async () => {
    const phone = device({ device_id: 'phone', label: 'Android', capabilities: { host_kind: 'phone', host_runtime_capability: 1, terminals: [], runtimes: [{ id: 'pi', available: true }] } as unknown as Device['capabilities'] })
    write('mac', [summary('desktop-task', 1)])
    write('phone', [summary('phone-task', 2, { harness: 'pi', agentStatus: 'working', supported: true, agent: { userId: 'phone-agent' } })])
    const onOpenSession = vi.fn()
    await renderPage([phone, mac], { onOpenSession })
    expect(harness.container.querySelector('[data-testid="agent-watch-sessions-error"]')).toBeNull()
    const phoneRow = harness.container.querySelector<HTMLButtonElement>('[data-session-id="phone-task"]')!
    expect(phoneRow.disabled).toBe(false)
    expect(phoneRow.dataset.supported).toBe('true')
    expect(metaOf('phone-task')).toMatch(/手机智能体|Phone Agent/)
    expect(metaOf('phone-task').toLowerCase()).not.toContain('pi')
    expect(metaOf('desktop-task')).toContain('Codex')
    // A directory's working flag cannot replace this identified agent's unobserved presence.
    expect(phoneRow.querySelector('img[data-face="agent"]')?.getAttribute('alt')).toMatch(/确认中|Checking/)
    await act(async () => phoneRow.click())
    expect(onOpenSession).toHaveBeenCalledWith('phone', expect.objectContaining({ conversationId: 'phone-task' }))
    expect(harness.container.querySelector('[data-session-id="desktop-task"]')).not.toBeNull()
  })

  it.each(['not-started', 'harness-unsupported'] as const)('手机 %s 状态仍隐藏引擎名,电脑上的 Pi 类型保留', async (recordState) => {
    const phone = device({ device_id: 'phone', capabilities: { host_kind: 'phone', host_runtime_capability: 1, terminals: [], runtimes: ['pi'] } as Device['capabilities'] })
    write('phone', [summary('phone-task', 2, { harness: 'pi', supported: false, recordState })])
    write('mac', [summary('desktop-pi', 1, { harness: 'pi', supported: true })])
    await renderPage([phone, mac])
    expect(metaOf('phone-task')).toMatch(/手机智能体|Phone Agent/)
    expect(metaOf('phone-task').toLowerCase()).not.toContain('pi')
    expect([...harness.container.querySelectorAll('[data-session-id="desktop-pi"] .gg-aw-item-part')].map((part) => part.textContent)).toContain('pi')
  })

  it('账号只有手机宿主时，空态不谎报账号没有机器', async () => {
    const phone = device({ device_id: 'phone', label: 'Android', capabilities: { host_kind: 'phone', host_runtime_capability: 1, terminals: [], runtimes: [{ id: 'pi', available: true }] } as unknown as Device['capabilities'] })
    write('phone', [])
    await renderPage([phone])
    const hint = harness.container.querySelector('[data-testid="agent-watch-projects-empty"]')?.lastElementChild?.textContent
    expect(hint).toBeTruthy()
    expect(hint).not.toMatch(/还没有机器|no machines/i)
    expect(harness.container.querySelector('[data-testid="agent-watch-sessions-error"]')).toBeNull()
  })

  it('停止后的手机会话仍能打开历史任务页，旧摘要不能显示还在运行', async () => {
    const stoppedPhone = device({ device_id: 'phone', label: 'Android', is_online: false, status: 'offline', capabilities: { host_kind: 'phone', host_runtime_capability: 0, terminals: [], runtimes: [] } as Device['capabilities'] })
    write('phone', [summary('phone-task', 2, { harness: 'pi', agentStatus: 'working', supported: true, agent: { userId: 'phone-agent' } })])
    store.phones = [stoppedPhone]
    const onOpenSession = vi.fn()
    await renderPage([], { onOpenSession })
    const phoneRow = harness.container.querySelector<HTMLButtonElement>('[data-session-id="phone-task"]')!
    expect(phoneRow.disabled).toBe(false)
    expect(phoneRow.querySelector('img[data-face="agent"]')?.getAttribute('alt')).not.toMatch(/运行中|Working/)
    expect(phoneRow.closest('.gg-aw-item-wrap')?.querySelector('[data-testid="agent-watch-session-menu"]')).toBeNull()
    await act(async () => phoneRow.click())
    expect(onOpenSession).toHaveBeenCalledWith('phone', expect.objectContaining({ conversationId: 'phone-task' }))
  })

  it('旧手机摘要既不支持也不带记录状态时不能假开时间线', async () => {
    const phone = device({ device_id: 'phone', capabilities: { host_kind: 'phone', host_runtime_capability: 1, terminals: [], runtimes: ['pi'] } as Device['capabilities'] })
    write('phone', [summary('phone-task', 2, { supported: false, agent: { userId: 'phone-agent' } })])
    const onOpenSession = vi.fn()
    await renderPage([phone], { onOpenSession })
    const phoneRow = harness.container.querySelector<HTMLButtonElement>('[data-session-id="phone-task"]')!
    expect(phoneRow.disabled).toBe(true)
    await act(async () => phoneRow.click())
    expect(onOpenSession).not.toHaveBeenCalled()
  })

  it('手机行菜单只提供真实可用的停止任务,不暴露未实现的置顶/改名/归档', async () => {
    const phone = device({ device_id: 'phone', capabilities: { host_kind: 'phone', host_runtime_capability: 1, terminals: [], runtimes: ['pi'] } as Device['capabilities'] })
    write('phone', [summary('phone-task', 2, { agentStatus: 'working', supported: false, chatId: 'phone-dm', agent: { userId: 'phone-agent' } })])
    await renderPage([phone])
    const menu = harness.container.querySelector<HTMLButtonElement>('[data-testid="agent-watch-session-menu"]')!
    await act(async () => menu.click())
    expect(document.querySelector('[data-testid="agent-watch-session-pin"]')).toBeNull()
    expect(document.querySelector('[data-testid="agent-watch-session-rename"]')).toBeNull()
    expect(document.querySelector('[data-testid="agent-watch-session-archive"]')).toBeNull()
    await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="agent-watch-session-stop"]')!.click())
    expect(rpc.cancelPhoneSessionTurn).toHaveBeenCalledWith('phone', 'phone-task')
    expect(rpc.updateSession).not.toHaveBeenCalled()
  })

  it('只有本机项目时页头不追加设备型号', async () => {
    const phone = device({ device_id: 'phone', label: 'sdk_gphone64_arm64', capabilities: { host_kind: 'phone', host_runtime_capability: 1, terminals: [], runtimes: ['pi'] } as Device['capabilities'] })
    write('phone', [summary('phone-task', 2)], [{ id: 'p1', name: '手机任务', path: '/phone' }])
    await renderPage([phone])
    expect(heading(groups()[0]!)).toBe('手机任务')
    expect(heading(groups()[0]!)).not.toContain('sdk_gphone64_arm64')
  })

  it('每台机器的每个项目一格,页头只写项目(owner 10-28 ❌ 机器);两台机器上同名的项目各是一格,同名时带路径区分(与桌面同一个判据)', async () => {
    write('mac', [summary('m1', 1)])
    write('thinkpad', [summary('t1', 2)], [{ ...repo, path: '/srv/repo' }])
    await renderPage([mac, thinkpad])
    expect(groups().map(heading)).toEqual(['Repo /srv/repo', 'Repo /repo'])
    expect(row(groups()[0], 't1')).not.toBeNull()
    expect(row(groups()[1], 'm1')).not.toBeNull()
    // 阴控:没有会话的机器不画空分区。
    await act(async () => write('thinkpad', []))
    expect(groups().map(heading)).toEqual(['Repo'])
  })

  it('页头是「文件夹」、右上只有一颗 +,点它交给上层去选机器', async () => {
    write('mac', [summary('m1', 1)])
    const onCreate = vi.fn()
    await renderPage([mac], { onCreate })
    expect(['文件夹', 'Folders']).toContain(harness.container.querySelector('.gg-pane-title')?.textContent)
    const actions = harness.container.querySelectorAll('.gg-pane-actions button')
    expect(actions).toHaveLength(1)
    await act(async () => (actions[0] as HTMLButtonElement).click())
    expect(onCreate).toHaveBeenCalledTimes(1)
    expect(harness.container.querySelector('[data-testid="agent-watch-projects"] .gg-pane-header button')).toBe(actions[0])
  })

  it('离线的机器:「设备离线」在它名下分区的页头上(❌ 页头下另起一行),别的分区没有;收起的分区不画', async () => {
    const offline = device({
      device_id: 'thinkpad',
      label: 'ThinkPad',
      is_online: false,
      status: 'offline',
      session_digest: [{
        conversationId: 'off-1', projectId: 'p1', projectName: 'Repo', title: 'off', harness: 'codex',
        agentStatus: null, lastInteractedAt: '2026-09-27T10:09:00.000Z', supported: true,
      }],
    })
    write('mac', [summary('m1', 1)])
    await renderPage([mac, offline])
    const [offlineGroup, macGroup] = groups()
    expect(heading(offlineGroup)).toBe('Repo')
    const toggle = offlineGroup.querySelector('[data-testid="agent-watch-session-group-toggle"]')!
    expect(toggle.querySelector('.gg-aw-group-count')?.textContent).toBe('1')
    expect(machineState(toggle)?.getAttribute('data-state')).toBe('device_offline')
    expect(machineState(toggle)?.textContent).toBe('')
    expect(harness.container.querySelector('[data-testid="machine-connection-notice"]')?.textContent).toContain('ThinkPad')
    expect(machineState(macGroup)).toBeNull()
    // Keep the status dot without repeating the machine copy in the heading.
    expect(harness.container.querySelectorAll('[data-testid="agent-watch-machine-state"]')).toHaveLength(1)
    expect(harness.container.textContent).not.toContain('未连接')
    await act(async () => (toggle as HTMLElement).click())
    expect(machineState(groups()[0])).toBeNull()
    expect(groups()[0]?.querySelector('.gg-aw-group-count')?.textContent).toBe('1')
  })

  describe('在线却此刻读不到那台机器:保留摘要并集中说明', () => {
    const unreachable = '此刻连不上「ThinkPad」。'
    const reported = device({
      device_id: 'thinkpad',
      label: 'ThinkPad',
      session_digest: [{
        conversationId: 'dig-1', projectId: 'p1', projectName: 'Repo', title: 'reported', harness: 'codex',
        agentStatus: null, lastInteractedAt: '2026-09-27T10:09:00.000Z', supported: true,
      }],
    })
    const notice = () => harness.container.querySelector('[data-testid="machine-connection-notice"]')
    const note = (root: ParentNode) => root.querySelector('[data-testid="agent-watch-machine-state"]')
    const red = () => harness.container.querySelector('[data-testid="agent-watch-sessions-error"]')

    it('冷开、从没读到过:照摘要列出、点得开;分区页头说「连接中」,❌ 红框、❌「正在读取」', async () => {
      updateDeviceSessions('thinkpad', { loading: false, error: unreachable })
      await renderPage([reported])
      const dug = harness.container.querySelector<HTMLButtonElement>('[data-session-id="dig-1"]')
      expect(dug).not.toBeNull()
      expect(dug!.disabled).toBe(false)
      expect(red()).toBeNull()
      expect(notice()?.textContent).toMatch(/暂时连不上|Cannot reach/)
      expect(notice()?.textContent).toMatch(/上次的内容|last available content/)
      expect(note(groups()[0])?.getAttribute('data-state')).toBe('connecting')
      expect(harness.container.querySelector('[data-testid="agent-watch-projects-refreshing"]')).toBeNull()
    })

    it('读到过之后连不上(回前台重订失败):读到的那份留着,同样只在页头说「连接中」', async () => {
      write('thinkpad', [summary('live-1', 1)])
      updateDeviceSessions('thinkpad', { loading: false, error: unreachable })
      await renderPage([reported])
      expect(row(groups()[0], 'live-1')).not.toBeNull()
      expect(red()).toBeNull()
      expect(notice()?.textContent).toMatch(/暂时连不上|Cannot reach/)
      expect(notice()?.textContent).toMatch(/上次的内容|last available content/)
      expect(note(groups()[0])?.getAttribute('data-state')).toBe('connecting')
    })

    it('一行都拿不出来时显示单一结果页，不露底层错误', async () => {
      updateDeviceSessions('thinkpad', { loading: false, error: unreachable })
      await renderPage([device({ device_id: 'thinkpad', label: 'ThinkPad' })])
      const result = harness.container.querySelector('[data-testid="machine-connection-empty"]')
      expect(result).not.toBeNull()
      expect(result?.querySelectorAll('button')).toHaveLength(1)
      expect(result?.textContent).not.toContain(unreachable)
      expect(notice()).toBeNull()
      expect(red()).toBeNull()
    })
  })

  it('手机自己没网、有上次的内容:横条说手机没连上网,❌ 点电脑的名', async () => {
    phoneNetwork.online = false
    try {
      write('thinkpad', [summary('live-1', 1)])
      updateDeviceSessions('thinkpad', { loading: false, error: '此刻连不上「ThinkPad」。' })
      await renderPage([device({ device_id: 'thinkpad', label: 'ThinkPad' })])
      const banner = harness.container.querySelector('[data-testid="machine-connection-notice"]')
      expect(banner?.textContent).toMatch(/手机没连上网。.*上次的内容|This phone is not connected.*last available content/)
      expect(banner?.textContent).not.toContain('ThinkPad')
    } finally { phoneNetwork.online = true }
  })

  it('电脑都关着、又没读到过:页面直接说谁离线、怎么办,❌ 说读取失败', async () => {
    shell.phone = true
    await renderPage([device({ device_id: 'thinkpad', label: 'ThinkPad', is_online: false, status: 'offline' })])
    shell.phone = false
    const result = harness.container.querySelector('[data-testid="machine-connection-empty"]')
    expect(result?.textContent).toMatch(/ThinkPad离线.*这台电脑开机联网后再试|ThinkPad is offline.*Turn this computer on/)
    expect(result?.textContent).not.toMatch(/读取智能体失败|Could not load/)
  })

  it('手机自己没网:❌ 怪电脑,结果页第二行说手机没连上网', async () => {
    phoneNetwork.online = false
    shell.phone = true
    try {
      for (const is_online of [true, false]) {
        updateDeviceSessions('thinkpad', { loading: false, error: '此刻连不上「ThinkPad」。' })
        await renderPage([device({ device_id: 'thinkpad', label: 'ThinkPad', is_online })])
        const result = harness.container.querySelector('[data-testid="machine-connection-empty"]')
        expect(result?.textContent).toMatch(/手机没连上网|This phone is not connected/)
        expect(result?.textContent).not.toContain('ThinkPad')
      }
    } finally { phoneNetwork.online = true; shell.phone = false }
  })

  it('一台机器都没有 / 机器上还没有会话:各说各的空态,不画空分区', async () => {
    await renderPage([])
    expect(harness.container.querySelector('[data-testid="agent-watch-projects-empty"]')).not.toBeNull()
    expect(groups()).toHaveLength(0)
    const noMachines = harness.container.querySelector('[data-testid="agent-watch-projects-empty"]')?.textContent
    await act(async () => write('mac', []))
    await renderPage([mac])
    const noSessions = harness.container.querySelector('[data-testid="agent-watch-projects-empty"]')?.textContent
    expect(noSessions).toBeTruthy()
    expect(noSessions).not.toBe(noMachines)
  })

  it('点名定位保留收起的分区和展开显示偏好,滚到所属分区', async () => {
    writeInterface('gugu.agent-watch.collapsed.projects', ['device-1|p1'])
    writeInterface('gugu.agent-watch.more.projects', ['another-project'])
    const scrollIntoView = vi.fn()
    const original = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = scrollIntoView
    try {
      rpc.list = { projects: [repo], sessions: [summary('wanted', 1)] }
      online('device-1', rpc.list.sessions)
      await renderPage([device()])
      expect(row(harness.container, 'wanted'), '阳控:收起的分区不画行').toBeNull()
      await renderPage([device()], { reveal: { deviceId: 'device-1', sessionId: 'wanted' } })
      await flush()
      expect(row(harness.container, 'wanted')).toBeNull()
      expect(projectSection()?.getAttribute('data-collapsed')).toBe('true')
      expect(readInterface('gugu.agent-watch.collapsed.projects')).toEqual(['device-1|p1'])
      expect(readInterface('gugu.agent-watch.more.projects')).toEqual(['another-project'])
      expect(scrollIntoView).toHaveBeenCalled()
      expect(scrollIntoView.mock.contexts.at(-1)).toBe(projectSection())
    } finally {
      Element.prototype.scrollIntoView = original
    }
  })

  it('定位子会话保留祖先折叠,定位文件夹也不改写偏好', async () => {
    const folded = JSON.stringify(['parent'])
    const more = JSON.stringify(['another-project'])
    writeInterface('gugu.agent-watch.collapsed.projects', JSON.parse(folded))
    writeInterface('gugu.agent-watch.more.projects', JSON.parse(more))
    const scrollIntoView = vi.fn()
    const original = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = scrollIntoView
    try {
      rpc.list = { projects: [repo], sessions: [summary('parent', 1), summary('wanted', 2, { parentConversationId: 'parent' })] }
      online('device-1', rpc.list.sessions)
      await renderPage([device()], { reveal: { deviceId: 'device-1', sessionId: 'wanted' } })
      expect(row(harness.container, 'wanted')).toBeNull()
      expect(row(harness.container, 'parent')).not.toBeNull()
      expect(scrollIntoView.mock.contexts.at(-1)).toBe(row(harness.container, 'parent'))
      await renderPage([device()], { reveal: { deviceId: 'device-1', folder: '/repo' } })
      expect(projectSection()?.getAttribute('data-collapsed')).toBe('false')
      expect(JSON.stringify(readInterface('gugu.agent-watch.collapsed.projects'))).toBe(folded)
      expect(JSON.stringify(readInterface('gugu.agent-watch.more.projects'))).toBe(more)
    } finally { Element.prototype.scrollIntoView = original }
  })

  // 月魁 12-16 (work msg:83bfcc18):从「设备与文件夹」点一个还没有智能体的文件夹,页上有它的分区并滚到这里;别的入口不画。
  it('点名一个没有会话的文件夹:画它的空分区(名字 + 暂无智能体)并滚到这里,整页别无分区时也不说「暂无文件夹」', async () => {
    const scrollIntoView = vi.fn()
    const original = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = scrollIntoView
    try {
      rpc.list = { projects: [repo], sessions: [] }
      online('device-1', [])
      await renderPage([device()], { reveal: { deviceId: 'device-1', folder: '/srv/work/empty-dir' } })
      await flush()
      const empty = harness.container.querySelector('[data-empty-folder="true"]')
      expect(empty?.getAttribute('data-testid')).toBe('agent-watch-session-group')
      expect(empty?.querySelector('[data-slot="section-label"]')?.textContent).toBe('empty-dir0')
      expect(empty?.querySelector('.gg-aw-folder-empty')?.textContent).toMatch(/暂无智能体|No agents/)
      expect(harness.container.querySelector('[data-testid="agent-watch-projects-empty"]')).toBeNull()
      expect(scrollIntoView.mock.contexts.at(-1)).toBe(empty)
    } finally { Element.prototype.scrollIntoView = original }
  })

  it('不是点名进来的「文件夹」页不画空文件夹分区', async () => {
    rpc.list = { projects: [repo], sessions: [] }
    online('device-1', [])
    await renderPage([device()])
    expect(harness.container.querySelector('[data-empty-folder="true"]')).toBeNull()
    expect(harness.container.querySelector('[data-testid="agent-watch-projects-empty"]')).not.toBeNull()
  })

  it('定位收在展开显示里的会话不打开列表,手动展开仍能保存并恢复', async () => {
    const more = JSON.stringify(['another-project'])
    writeInterface('gugu.agent-watch.more.projects', JSON.parse(more))
    rpc.list = { projects: [repo], sessions: Array.from({ length: 7 }, (_, index) => summary(`idle-${index}`, index + 1)) }
    online('device-1', rpc.list.sessions)
    await renderPage([device()], { reveal: { deviceId: 'device-1', sessionId: 'idle-0' } })
    expect(row(harness.container, 'idle-0')).toBeNull()
    const toggle = harness.container.querySelector<HTMLButtonElement>('[data-testid="agent-watch-session-more"]')!
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(JSON.stringify(readInterface('gugu.agent-watch.more.projects'))).toBe(more)
    await act(async () => toggle.click())
    expect(row(harness.container, 'idle-0')).not.toBeNull()
    const saved = JSON.stringify(readInterface('gugu.agent-watch.more.projects'))
    expect(saved && JSON.parse(saved)).toEqual(['another-project', 'device-1|p1'])
    harness.cleanup()
    harness = createReactHarness()
    await renderPage([device()], { reveal: { deviceId: 'device-1', folder: '/repo' } })
    expect(row(harness.container, 'idle-0')).not.toBeNull()
    expect(JSON.stringify(readInterface('gugu.agent-watch.more.projects'))).toBe(saved)
  })
})
