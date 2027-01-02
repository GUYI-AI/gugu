// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Device } from '@gugu/core/shared/types/chat'
import type { SessionpageSessionSummary } from '@gugu/session-core/session-record/contract'
import { createNode, createReactHarness } from '../../support/testHarness'

const mocks = vi.hoisted(() => ({
  owner: 'owner',
  unified: false,
  waits: vi.fn(),
  toast: vi.fn(),
  showNotification: vi.fn(),
  systemPermissions: ['notifications'] as string[],
  onList: null as null | ((result: { sessions: readonly SessionpageSessionSummary[] }, revision?: number) => void),
  baseline: [] as SessionpageSessionSummary[],
  backgroundWatch: false,
  setBackgroundWatch: vi.fn(async (_watch: object | null) => undefined),
  subscribed: vi.fn(),
  foreground: null as null | (() => void),
}))

// 提醒不该再碰提示条 —— 这个 mock 在这里是**探针**:它被调用一次就说明第二个通道又长回来了。
vi.mock('@/components/toastContext', () => ({ useToast: () => ({ toast: mocks.toast }) }))
vi.mock('@/store/auth', () => ({ useAuth: () => ({ user: mocks.owner ? { id: mocks.owner } : null }) }))
vi.mock('@/platform', () => ({
  platform: {
    get openWaitCard() {
      return mocks.unified ? (owner: string, signal: AbortSignal) => {
        const send = mocks.waits.bind(null, owner)
        signal.addEventListener('abort', () => send([], false, false))
        return send
      } : undefined
    },
    get systemPermissions() { return mocks.systemPermissions },
    capabilities: { get backgroundWatch() { return mocks.backgroundWatch } },
    setBackgroundWatch: (watch: object | null) => mocks.setBackgroundWatch(watch),
    subscribeAppForeground: (callback: () => void) => {
      mocks.foreground = callback
      return () => { if (mocks.foreground === callback) mocks.foreground = null }
    },
    showNotification: (...args: unknown[]) => mocks.showNotification(...args),
  },
}))
// 假宿主:订上那一刻推一份整的(协议 8);`mocks.onList` 再推一份整的(合并时整份就是它)。
vi.mock('../../../apps/desktop/src/components/session-watch/sessionpage-rpc', () => ({
  subscribeSessionsList: async () => { mocks.onList?.({ sessions: mocks.baseline }) },
  unsubscribeSessionsList: async () => undefined,
  onLinkChange: () => () => undefined,
  onAgentIdentity: () => () => undefined,
  subscribeSessionsListEvents: (
    deviceId: string,
    subscriptionId: string,
    onEvent: (event: { subscriptionId: string; full: { projects: []; sessions: readonly SessionpageSessionSummary[] } }) => void,
  ) => {
    mocks.subscribed(deviceId)
    mocks.onList = (result) => onEvent({ subscriptionId, full: { projects: [], sessions: result.sessions } })
    return () => undefined
  },
}))

const { writeDevicePreferences } = await import('../../../apps/desktop/src/lib/devicePreferences')

const { useAgentWatchAlerts, useAgentWatchFocus } = await import('../../../apps/desktop/src/mobile/agent-watch/useAgentWatchAlerts')

const device = { device_id: 'machine-1', is_online: true, capabilities: {} } as unknown as Device
const READINGS: Record<string, SessionpageSessionSummary['status']> = {
  working: { status: 'working', detail: 'running' },
  idle: { status: 'idle', detail: null },
  needs_approval: { status: 'needs_user', detail: 'approval' },
  error: { status: 'error', detail: null },
}
const session = (agentStatus: string): SessionpageSessionSummary => ({
  conversationId: 'conversation-1',
  projectId: 'project-1',
  title: '分析下北京经济',
  harness: 'claude',
  runtime: 'acp',
  agentStatus,
  status: READINGS[agentStatus],
  lastInteractedAt: '2026-09-15T00:00:00.000Z',
  supported: true,
} as SessionpageSessionSummary)

// 壳根上的订阅(AgentWatchRoot 那一份)+ 会话页(挂着时报「正盯着哪条」)。page=false 即人不在「任务」tab。
function WatchingPage({ focus }: { focus: { deviceId: string; sessionId: string } | null }) {
  useAgentWatchFocus(focus)
  return null
}
function Probe({ focus, page = true, devices = [device], rosterRead = true }: {
  focus: { deviceId: string; sessionId: string } | null
  page?: boolean
  devices?: readonly Device[]
  rosterRead?: boolean
}) {
  useAgentWatchAlerts(devices, { rosterRead })
  return page ? createNode(WatchingPage, { focus }) : null
}

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => {
  harness = createReactHarness()
  writeDevicePreferences({ chatSound: true })
  mocks.owner = 'owner'
  mocks.unified = false
  mocks.waits.mockReset()
  mocks.toast.mockReset()
  mocks.showNotification.mockReset().mockResolvedValue({ success: true, displayed: true })
  mocks.systemPermissions = ['notifications']
  mocks.onList = null
  mocks.baseline = [session('working')]
  mocks.backgroundWatch = false
  mocks.setBackgroundWatch.mockClear()
  mocks.subscribed.mockClear()
  mocks.foreground = null
})
afterEach(() => { harness.cleanup() })

function setVisibility(state: 'visible' | 'hidden') {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state)
}

async function mount(focus: { deviceId: string; sessionId: string } | null = null, page = true) {
  await harness.render(createNode(Probe, { focus, page }))
  await act(async () => { await Promise.resolve(); await Promise.resolve() })
}
async function finishTurn() {
  // 回合结束 = idle + 未读(四态合同里没有 completed;未读位只由回合结束那条边写出)。
  await act(async () => { mocks.onList?.({ sessions: [{ ...session('idle'), unseen: true }] }) })
}
async function askApproval() {
  await act(async () => { mocks.onList?.({ sessions: [{ ...session('needs_approval'), unseen: true }] }) })
}
async function mountAndAsk(focus: { deviceId: string; sessionId: string } | null = null) {
  await mount(focus)
  await askApproval()
}

/**
 * product spec:提醒**只有一个通道 —— 系统横幅**,不分 App 在不在前台。
 * owner 2026-09-15:「其实你就统一一下,都用系统横幅不行吗?没必要搞什么 App 内的提示条」。
 * 这组断言钉的就是「只有一个通道」:提示条被调用一次就算回潮。
 */
describe('agent watch alert delivery', () => {
  it.each(['other', 'owner'])('drops queued waits after logout and login as %s', async next => {
    mocks.unified = true
    const gate = Promise.withResolvers<void>()
    mocks.waits.mockReturnValueOnce(gate.promise)
    await mountAndAsk()
    await finishTurn()
    await askApproval()
    mocks.owner = ''
    await mount()
    mocks.owner = next
    await mountAndAsk()
    const before = mocks.waits.mock.calls.map(([id, lines]) => [id, lines.length])
    expect(before).toEqual([['owner', 1], ['owner', 0], [next, 1]])
    await act(async () => { gate.resolve(); await gate.promise })
    expect(mocks.waits).toHaveBeenCalledTimes(3)
  })

  it('updates one Android card per batch and silently removes resolved waits', async () => {
    mocks.unified = true
    const second = (state: string) => ({ ...session(state), conversationId: 'other', title: 'Editor' })
    mocks.baseline.push(second('working'))
    await mount()
    const pending = [session('needs_approval'), second('needs_approval')]
    await act(async () => { mocks.onList?.({ sessions: pending }) })
    expect(mocks.waits).toHaveBeenCalledTimes(1)
    expect(mocks.waits).toHaveBeenCalledWith('owner', [expect.any(String), expect.stringContaining('Editor')], true, false)
    await act(async () => { mocks.onList?.({ sessions: [...pending] }) })
    expect(mocks.waits).toHaveBeenCalledTimes(1)
    await act(async () => { mocks.onList?.({ sessions: [session('idle'), second('needs_approval')] }) })
    expect(mocks.waits).toHaveBeenLastCalledWith('owner', [expect.stringContaining('Editor')], false, false)
    await act(async () => { mocks.onList?.({ sessions: [] }) })
    expect(mocks.waits).toHaveBeenLastCalledWith('owner', [], false, false)
    expect(mocks.showNotification).not.toHaveBeenCalled()
  })

  for (const state of ['visible', 'hidden'] as const) {
    it(`posts a system banner and nothing else while the page is ${state}`, async () => {
      setVisibility(state)
      await mountAndAsk()
      expect(mocks.showNotification).toHaveBeenCalledTimes(1)
      expect(String(mocks.showNotification.mock.calls[0][0].title)).toContain('分析下北京经济')
      expect(mocks.toast).not.toHaveBeenCalled()
    })
  }

  it('follows the existing sound switch without suppressing the banner', async () => {
    setVisibility('hidden')
    writeDevicePreferences({ chatSound: false })
    await mountAndAsk()
    expect(mocks.showNotification).toHaveBeenCalledWith(expect.objectContaining({ silent: true }))
  })

  it('a turn finishing or erroring is a state change and posts nothing (owner 10-30)', async () => {
    setVisibility('hidden')
    await mount()
    await finishTurn()
    await act(async () => { mocks.onList?.({ sessions: [session('error')] }) })
    expect(mocks.showNotification).not.toHaveBeenCalled()
  })

  it('does not grow a second channel when the system banner cannot be posted', async () => {
    setVisibility('visible')
    mocks.showNotification.mockResolvedValue({ success: false, displayed: false, error: 'NOTIFICATIONS_NOT_GRANTED' })
    await mountAndAsk()
    expect(mocks.showNotification).toHaveBeenCalledTimes(1)
    // 没给通知权限就没有提醒 —— 那是「我的 → 权限」那一页要解决的事,❌ 不在这里另开一条路。
    expect(mocks.toast).not.toHaveBeenCalled()
  })

  it('stays quiet for the session the user is already watching', async () => {
    setVisibility('visible')
    await mountAndAsk({ deviceId: 'machine-1', sessionId: 'conversation-1' })
    expect(mocks.showNotification).not.toHaveBeenCalled()
    expect(mocks.toast).not.toHaveBeenCalled()
  })

  // 离开「任务」tab = 会话页卸掉;订阅与常驻通知都不能跟着走。
  it('keeps alerting after the Tasks page goes away, and stops suppressing the session it was watching', async () => {
    setVisibility('visible')
    const watched = { deviceId: 'machine-1', sessionId: 'conversation-1' }
    await mount(watched)
    await harness.render(createNode(Probe, { focus: watched, page: false }))
    await askApproval()
    expect(mocks.showNotification, 'the tasks page is gone, so nobody is watching that session any more').toHaveBeenCalledTimes(1)
  })

  it('holds the background-watch notification across the Tasks page coming and going, and drops it only with the root', async () => {
    mocks.backgroundWatch = true
    await mount(null, false)
    expect(mocks.setBackgroundWatch, 'up before the Tasks page was ever opened').toHaveBeenCalledTimes(1)
    expect(mocks.setBackgroundWatch.mock.calls[0][0]).toMatchObject({ computers: 1 })
    await harness.render(createNode(Probe, { focus: null, page: true }))
    await harness.render(createNode(Probe, { focus: null, page: false }))
    expect(mocks.setBackgroundWatch.mock.calls.some((call) => call[0] === null), 'no tab switch may drop it').toBe(false)
    await harness.render(null)
    expect(mocks.setBackgroundWatch.mock.calls.at(-1)?.[0], 'logging out (root unmount) drops it').toBeNull()
  })

  it('a host marked offline that comes back with a session already waiting alerts once: its last reading is kept', async () => {
    setVisibility('hidden')
    await mount()
    await harness.render(createNode(Probe, { focus: null, devices: [{ ...device, is_online: false } as Device] }))
    mocks.baseline = [{ ...session('needs_approval'), unseen: true }]
    await harness.render(createNode(Probe, { focus: null, devices: [device] }))
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    expect(mocks.showNotification).toHaveBeenCalledTimes(1)
    // The same list again is not news.
    await askApproval()
    expect(mocks.showNotification).toHaveBeenCalledTimes(1)
  })

  it('the last machine removed from the account is forgotten: back with a session already waiting, its list is a first reading', async () => {
    setVisibility('hidden')
    await mount()
    // A device list not read yet is empty too: that forgets nothing.
    await harness.render(createNode(Probe, { focus: null, devices: [], rosterRead: false }))
    await harness.render(createNode(Probe, { focus: null, devices: [], rosterRead: true }))
    mocks.baseline = [{ ...session('needs_approval'), unseen: true }]
    await harness.render(createNode(Probe, { focus: null, devices: [device] }))
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    expect(mocks.showNotification).not.toHaveBeenCalled()
  })

  it('a machine first seen on a cached list whose refresh failed is forgotten once a read list leaves it out', async () => {
    setVisibility('hidden')
    await harness.render(createNode(Probe, { focus: null, devices: [device], rosterRead: false }))
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    await harness.render(createNode(Probe, { focus: null, devices: [], rosterRead: true }))
    mocks.baseline = [{ ...session('needs_approval'), unseen: true }]
    await harness.render(createNode(Probe, { focus: null, devices: [device] }))
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    expect(mocks.showNotification).not.toHaveBeenCalled()
  })

  it('an empty device list not read yet keeps what the machine showed', async () => {
    setVisibility('hidden')
    await mount()
    await harness.render(createNode(Probe, { focus: null, devices: [], rosterRead: false }))
    mocks.baseline = [{ ...session('needs_approval'), unseen: true }]
    await harness.render(createNode(Probe, { focus: null, devices: [device], rosterRead: false }))
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    expect(mocks.showNotification).toHaveBeenCalledTimes(1)
  })

  it('keeps both online subscriptions when heartbeat order changes', async () => {
    const second = { ...device, device_id: 'machine-2' }
    await harness.render(createNode(Probe, { focus: null, devices: [device, second] }))
    expect(mocks.subscribed.mock.calls).toEqual([['machine-1'], ['machine-2']])

    await harness.render(createNode(Probe, { focus: null, devices: [second, device] }))
    expect(mocks.subscribed.mock.calls).toEqual([['machine-1'], ['machine-2']])
  })

  it('reconnects on native foreground and releases that listener when the watch root unmounts', async () => {
    await mount()
    expect(mocks.subscribed.mock.calls).toEqual([['machine-1']])

    await act(async () => { mocks.foreground?.() })
    expect(mocks.subscribed.mock.calls).toEqual([['machine-1'], ['machine-1']])

    await harness.render(null)
    expect(mocks.foreground).toBeNull()
  })
})
