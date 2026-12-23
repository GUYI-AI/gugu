// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createReactHarness, device, clickElement } from '../../../support/testHarness'
import type { Device } from '@gugu/core/shared/types/chat'
import { translateSessionMessage } from '../../../../apps/desktop/src/session/renderer/localization/locale-store'
import { act } from 'react'
import { ToastContext } from '@/components/toastContext'
import type { SshUpgradeEvent } from '../../../../apps/desktop/shared/ssh-link'

const state = vi.hoisted(() => ({ devices: [] as Device[], ssh: false, calls: [] as unknown[][], busyAgents: 0 as number | undefined, refused: false, restartError: false, onUpgrade: null as ((event: SshUpgradeEvent) => void) | null, problem: 'waitingIdle', onPrompt: null as ((event: { deviceId: string; prompt: unknown }) => void) | null }))
vi.mock('@/lib/deviceRpc', () => ({ callDeviceRpc: async (...args: unknown[]) => {
  state.calls.push(args)
  if (state.restartError && args[1] !== 'server.versionMatch.activity') throw new Error('Restart connection closed')
  return { result: args[1] === 'server.versionMatch.activity' ? { busyAgents: state.busyAgents } : { requested: !state.refused } }
} }))
// The recovery panel's add-server form and reconnect bridge are not under test here.
vi.mock('@/components/settings/AddServerPanel', () => ({ AddServerPanel: () => null }))
vi.mock('@/lib/sessionpageNewSessionBridge', () => ({ reconnectDevice: () => true }))
vi.mock('@/store/devicesContext', () => ({ useDevicesStore: () => ({ devices: state.devices }) }))
const problems = vi.hoisted(() => ({ byProblem: new Map<string, Map<string, string>>(), none: new Map() }))
const problemsNow = vi.hoisted(() => () => {
  if (!state.ssh) return problems.none
  if (!problems.byProblem.has(state.problem)) problems.byProblem.set(state.problem, new Map([['remote', state.problem]]))
  return problems.byProblem.get(state.problem)!
})
vi.mock('@/lib/sshLinkChannel', () => ({
  isSshMachine: () => state.ssh,
  // The channel's link problems store (read with useSelect): one map per state, a stable reference.
  sshLinkProblems: { get: () => problemsNow(), subscribe: () => () => {} },
  sshUpgrades: { get: () => problems.none, subscribe: () => () => {} },
  subscribeSshSignInPrompts: (listener: (event: { deviceId: string; prompt: unknown }) => void) => {
    state.onPrompt = listener
    return () => { state.onPrompt = null }
  },
  subscribeSshUpgradeEvents: (listener: (event: SshUpgradeEvent) => void) => {
    state.onUpgrade = listener
    return () => { state.onUpgrade = null }
  },
  answerSshSignInPrompt: vi.fn(), requestSshServerUpgrade: vi.fn(), signInSshMachine: vi.fn(), sshReinstallCommand: vi.fn(),
}))
import { SshLinkSignIn } from '@/components/SshLinkSignIn'
import { reportedSshUpdate } from '@/lib/sshLinkOnline'
import { showSshStatusInPlace } from '@/lib/sshLinkNotice'
import { persistentNotices } from '@/lib/notices'
import { NoticeHost } from '@/components/NoticeHost'
import { UI_EVENTS } from '@/lib/uiEvents'
import { answerSshSignInPrompt, requestSshServerUpgrade, signInSshMachine } from '@/lib/sshLinkChannel'
import { DeviceRecoveryPanel } from '@/components/settings/DeviceRecoveryPanel'

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => { state.problem = 'waitingIdle'; state.ssh = false; state.devices = []; state.calls = []; state.busyAgents = 0; state.refused = false; state.restartError = false; harness = createReactHarness() })
afterEach(() => harness.cleanup())
const target = '0.3.1-beta.990003.1'
function server(scope: 'account' | 'supervisor' | undefined, capability: boolean): Device {
  return device('remote', [], { label: 'Remote', capabilities: {
    host_kind: 'server', terminals: [], runtimes: [], remote_protocol: 15,
    server_confirmed_restart: capability ? true : undefined, server_update: { state: 'ready', version: target, scope },
  } })
}

it.each(['account', 'supervisor', undefined] as const)('uses the same confirmation message for a restartable %s target', async scope => {
  state.devices = [server(scope, true)]
  await harness.render(<><NoticeHost /><SshLinkSignIn /></>)
  expect(document.querySelector('[data-testid=ssh-link-update-ask]')?.textContent).toContain(
    translateSessionMessage('remoteHost.notice.updateReady', { device: 'Remote', version: target }),
  )
  expect(document.body.textContent).not.toContain('空闲')
})

it.each([['supervisor', false]] as const)('keeps the existing message without a confirmable scope/capability', async (scope, capability) => {
  state.devices = [server(scope, capability)]
  await harness.render(<><NoticeHost /><SshLinkSignIn /></>)
  expect(document.body.textContent).toContain('空闲')
  expect(document.body.textContent).not.toContain(target)
})

it('leaves the existing SSH upgrader waiting branch unchanged', async () => {
  state.ssh = true
  state.devices = [server('account', true)]
  await harness.render(<><NoticeHost /><SshLinkSignIn /></>)
  expect(document.body.textContent).toContain('空闲')
  expect(document.body.textContent).not.toContain(target)
})

it('reports an expired observer neutrally with the actual host version', async () => {
  const toast = vi.fn()
  state.devices = [server(undefined, true)]
  await harness.render(<ToastContext.Provider value={{ toast }}><><NoticeHost /><SshLinkSignIn /></></ToastContext.Provider>)
  await act(async () => { state.onUpgrade?.({ deviceId: 'remote', phase: 'unconfirmed', request: 42, reportedVersion: '1.0.0' }) })
  expect(toast).toHaveBeenCalledWith(expect.stringContaining('1.0.0'), 'info')
  expect(toast.mock.calls[0]?.[0]).not.toMatch(/失败|成功|failed|succeeded/)
})

it('does not offer a restart for an offline tunnel device with a stale ready heartbeat', async () => {
  state.devices = [{ ...server(undefined, true), is_online: false, status: 'offline' }]
  await harness.render(<><NoticeHost /><SshLinkSignIn /></>)
  expect(document.querySelector('[data-testid=ssh-link-update-now]')).toBeNull()
  expect(document.querySelector('[data-testid=ssh-link-update-confirm-now]')).toBeNull()
  expect(state.calls).toEqual([])
})

it('uses a fresh zero count in the tunnel confirmation rather than the heartbeat count', async () => {
  const host = server(undefined, true)
  host.capabilities.server_update!.busy_agents = 99
  state.devices = [host]
  await harness.render(<><NoticeHost /><SshLinkSignIn /></>)
  await clickElement(document.querySelector<HTMLElement>('[data-testid=ssh-link-update-now]')!)
  const text = document.querySelector('[data-testid=ssh-link-update-confirm]')!.textContent!
  expect(text).toContain('0 个正在运行的智能体')
  expect(text).not.toContain('devices.update.updateNowConfirmCount')
  expect(text).not.toContain('99')
  expect(state.calls).toEqual([['remote', 'server.versionMatch.activity', {}, { timeoutMs: 15000 }]])
})

it('closes the confirmation when its tunnel goes offline and asks afresh after it returns', async () => {
  const host = server(undefined, true)
  state.devices = [host]
  await harness.render(<><NoticeHost /><SshLinkSignIn /></>)
  await clickElement(document.querySelector<HTMLElement>('[data-testid=ssh-link-update-now]')!)
  expect(document.querySelector('[data-testid=ssh-link-update-confirm]')).not.toBeNull()
  state.devices = [{ ...host, is_online: false, status: 'offline' }]
  await harness.render(<><NoticeHost /><SshLinkSignIn /></>)
  state.devices = [host]
  await harness.render(<><NoticeHost /><SshLinkSignIn /></>)
  expect(document.querySelector('[data-testid=ssh-link-update-confirm]')).toBeNull()
  await clickElement(document.querySelector<HTMLElement>('[data-testid=ssh-link-update-now]')!)
  expect(state.calls.filter(call => call[1] === 'server.versionMatch.activity')).toHaveLength(2)
})

async function confirmRestart() {
  await clickElement(document.querySelector<HTMLElement>('[data-testid=ssh-link-update-now]')!)
  await clickElement(document.querySelector<HTMLElement>('[data-testid=ssh-link-update-confirm-now]')!)
}

it('reports a refused tunnel restart and keeps its action available', async () => {
  state.devices = [server(undefined, true)]; state.refused = true
  const toast = vi.fn()
  await harness.render(<ToastContext.Provider value={{ toast }}><><NoticeHost /><SshLinkSignIn /></></ToastContext.Provider>)
  await confirmRestart()
  expect(toast).toHaveBeenCalledWith(expect.any(String), 'error', undefined)
  expect(document.querySelector('[data-testid=ssh-link-update-now]')).not.toBeNull()
})

it('reports a tunnel restart RPC error and keeps its action available', async () => {
  state.devices = [server(undefined, true)]; state.restartError = true
  const toast = vi.fn()
  await harness.render(<ToastContext.Provider value={{ toast }}><><NoticeHost /><SshLinkSignIn /></></ToastContext.Provider>)
  await confirmRestart()
  expect(toast).toHaveBeenCalledWith(expect.any(String), 'error', 'Restart connection closed')
  expect(document.querySelector('[data-testid=ssh-link-update-now]')).not.toBeNull()
})

it.each(['account', 'supervisor', undefined] as const)('sends the displayed %s target as an explicit confirmed restart', async scope => {
  state.devices = [server(scope, true)]
  await harness.render(<><NoticeHost /><SshLinkSignIn /></>)
  await confirmRestart()
  expect(state.calls).toEqual([['remote', 'server.versionMatch.activity', {}, { timeoutMs: 15000 }], ['remote', 'server.versionMatch.restartConfirmed', { version: target, confirmed: true }, { timeoutMs: 15000 }]])
})

it('uses the existing legacy confirmation verb for an older account host', async () => {
  state.devices = [server(undefined, false)]
  await harness.render(<><NoticeHost /><SshLinkSignIn /></>)
  await confirmRestart()
  expect(state.calls).toEqual([['remote', 'server.versionMatch.activity', {}, { timeoutMs: 15000 }], ['remote', 'server.versionMatch.retry', {}, { timeoutMs: 15000 }]])
})

it('preserves the idle retry for a supervisor without confirmation capability', async () => {
  state.devices = [server('supervisor', false)]
  await harness.render(<><NoticeHost /><SshLinkSignIn /></>)
  await confirmRestart()
  expect(state.calls).toEqual([['remote', 'server.versionMatch.activity', {}, { timeoutMs: 15000 }], ['remote', 'server.versionMatch.retryWhenIdle', {}, { timeoutMs: 15000 }]])
})

it('keeps the SSH upgrader as the confirmation route for an SSH waiting prompt', async () => {
  state.ssh = true
  state.devices = [server('account', true)]
  await harness.render(<><NoticeHost /><SshLinkSignIn /></>)
  await confirmRestart()
  expect(requestSshServerUpgrade).toHaveBeenCalledWith('remote', { force: true, now: true })
  expect(state.calls).toEqual([['remote', 'server.versionMatch.activity', {}, { timeoutMs: 15000 }]])
})

it('a background link that needs sign-in shows nothing; a sign-in started elsewhere still asks here', async () => {
  state.ssh = true
  state.problem = 'signInRequired'
  state.devices = [device('remote', [], { label: 'Remote' })]
  await harness.render(<><NoticeHost /><SshLinkSignIn /></>)
  expect(document.querySelector('[data-testid=ssh-link-sign-in]')).toBeNull()
  await act(async () => {
    state.onPrompt?.({ deviceId: 'remote', prompt: { id: 'p1', kind: 'password', message: 'alice@box password:', subject: 'alice@box' } })
  })
  expect(document.querySelector('[data-testid=ssh-link-sign-in] input[type=password]')).not.toBeNull()
  expect(document.body.textContent).toContain('Remote')
})

it('keeps the visible device condition in the inbox and still surfaces an interactive SSH question', async () => {
  state.ssh = true
  state.problem = 'notRunning'
  state.devices = [device('remote', [], { label: 'Remote' })]
  const release = showSshStatusInPlace('remote', 'notRunning')
  try {
    await harness.render(<><NoticeHost /><SshLinkSignIn /></>)
    expect(document.querySelector('[data-notice-key]')).toBeNull()
    expect(persistentNotices.read().filter(notice => notice.shownInline).map(n => n.key)).toContain('ssh-link:remote')
    await act(async () => state.onPrompt?.({ deviceId: 'remote', prompt: { id: 'p1', kind: 'password', message: 'Password:', subject: 'remote' } }))
    expect(document.querySelector('[data-testid=ssh-link-sign-in] input[type=password]')).not.toBeNull()
    await act(async () => state.onPrompt?.({ deviceId: 'remote', prompt: null }))
    expect(document.querySelector('[data-notice-key]')).toBeNull()
    await act(async () => release())
    expect(document.querySelector('[data-notice-key]')?.getAttribute('data-notice-key')).toBe('ssh-link:remote')
  } finally { release() }
})

it('defers one machine to the bell and immediately shows the other', async () => {
  const first = server(undefined, true)
  const second = { ...first, device_id: 'remote-b', label: 'Second server' }
  state.devices = [first, second]
  await harness.render(<><NoticeHost /><SshLinkSignIn /></>)
  const original = document.querySelector('[data-notice-key]')!.getAttribute('data-notice-key')
  expect(persistentNotices.read().filter(item => !item.deferred)).toHaveLength(2)
  await clickElement(document.querySelector<HTMLElement>('[data-notice-close]')!)
  const next = document.querySelector('[data-notice-key]')!.getAttribute('data-notice-key')
  expect(next).not.toBe(original)
  expect(persistentNotices.read().map(item => [item.key, item.deferred])).toEqual(expect.arrayContaining([[original, true], [next, false]]))
})

it('shows reported update progress for a pending mismatch and keeps real transport errors', () => {
  const host = server(undefined, true)
  expect(reportedSshUpdate(host, 'confirmationRequired')).toBe('waitingIdle')
  host.capabilities.server_update!.state = 'downloading'
  expect(reportedSshUpdate(host, 'outdated')).toBe('updating')
  expect(reportedSshUpdate(host, 'hostKeyChanged')).toBe('hostKeyChanged')
  host.capabilities.server_update!.state = 'failed'
  expect(reportedSshUpdate(host, 'outdated')).toBe('updateFailed')
  host.capabilities.server_update = undefined
  host.capabilities.remote_protocol = 21
  host.capabilities.server_update_outcome = { kind: 'switched', request: 1 }
  expect(reportedSshUpdate(host, 'confirmationRequired')).toBeNull()
  // This device still accepts SSH retries, but its last cloud update has gone stale.
  host.status = 'offline'
  expect(host.is_online).toBe(true)
  expect(reportedSshUpdate(host, 'confirmationRequired')).toBe('confirmationRequired')
})

it('lets the visible recovery panel answer the pending SSH question and returns it to the deck when the panel closes', async () => {
  state.ssh = true
  state.problem = 'signInRequired'
  state.devices = [device('remote', [], { label: 'Remote' })]
  const panel = document.createElement('div')
  document.body.appendChild(panel)
  const close = showSshStatusInPlace('remote', null, panel)
  try {
    await harness.render(<><NoticeHost /><SshLinkSignIn /></>)
    await act(async () => state.onPrompt?.({ deviceId: 'remote', prompt: { id: 'pw', kind: 'password', message: 'Password:', subject: 'remote' } }))
    expect(panel.querySelector('input[type=password]')).not.toBeNull()
    expect(document.querySelector('[data-testid=notice-deck]')).toBeNull()
    await clickElement(panel.querySelector<HTMLButtonElement>('[data-testid=ssh-prompt-cancel]')!)
    expect(answerSshSignInPrompt).toHaveBeenCalledWith({ deviceId: 'remote', promptId: 'pw', value: null })
    await act(async () => state.onPrompt?.({ deviceId: 'remote', prompt: { id: 'pw2', kind: 'password', message: 'Password:', subject: 'remote' } }))
    await act(async () => close())
    expect(panel.querySelector('input')).toBeNull()
    const deck = document.querySelector('[data-testid=notice-deck]')!
    expect(deck.querySelector('input[type=password]')).not.toBeNull()
    await clickElement(deck.querySelector<HTMLButtonElement>('[data-testid=ssh-prompt-cancel]')!)
    expect(answerSshSignInPrompt).toHaveBeenCalledWith({ deviceId: 'remote', promptId: 'pw2', value: null })
  } finally { close(); panel.remove() }
})

it('the recovery panel drops its busy button while an SSH question waits for the person', async () => {
  state.ssh = true
  state.problem = 'signInRequired'
  state.devices = [device('remote', [], { label: 'Remote' })]
  vi.mocked(signInSshMachine).mockReturnValue(new Promise(() => {}))
  await harness.render(<><NoticeHost /><SshLinkSignIn /><DeviceRecoveryPanel deviceId="remote" name="Remote" state="signInRequired" inSession onDone={() => {}} /></>)
  const primary = () => document.querySelector<HTMLButtonElement>('[data-testid=device-recovery-primary]')
  await clickElement(primary()!)
  await act(async () => state.onPrompt?.({ deviceId: 'remote', prompt: { id: 'pw', kind: 'password', message: 'Password:', subject: 'remote' } }))
  expect(document.querySelector('input[type=password]')).not.toBeNull()
  expect(primary()).toBeNull()
  await act(async () => state.onPrompt?.({ deviceId: 'remote', prompt: null }))
  expect(primary()).not.toBeNull()
})

it('✕ on a pending sign-in prompt only reads it; opened again from the bell, the prompt and its own Cancel are back', async () => {
  state.ssh = true
  state.problem = 'signInRequired'
  state.devices = [device('remote', [], { label: 'Remote' })]
  vi.mocked(answerSshSignInPrompt).mockClear()
  await harness.render(<><NoticeHost /><SshLinkSignIn /></>)
  await act(async () => state.onPrompt?.({ deviceId: 'remote', prompt: { id: 'pw', kind: 'password', message: 'Password:', subject: 'remote' } }))
  const deck = () => document.querySelector('[data-testid=notice-deck]')
  expect(deck()?.querySelector('input[type=password]')).not.toBeNull()
  const key = deck()!.querySelector('[data-notice-key]')!.getAttribute('data-notice-key')!
  await clickElement(deck()!.querySelector<HTMLElement>('[data-notice-close]')!)
  expect(answerSshSignInPrompt, 'closing reads it; it does not answer the prompt').not.toHaveBeenCalled()
  expect(persistentNotices.read().find(item => item.key === key)).toMatchObject({ deferred: true, read: true })
  // The bell row of a card without an action puts the card back in front (NeedsYouHost: persistentNotices.reopen).
  await act(async () => persistentNotices.reopen(key))
  expect(deck()?.querySelector('input[type=password]')).not.toBeNull()
  await clickElement(deck()!.querySelector<HTMLButtonElement>('[data-testid=ssh-prompt-cancel]')!)
  expect(answerSshSignInPrompt).toHaveBeenCalledWith({ deviceId: 'remote', promptId: 'pw', value: null })
})

it('opens the affected device from a changed identity notice for the shared fingerprint review', async () => {
  state.ssh = true
  state.problem = 'hostKeyChanged'
  state.devices = [device('remote', [], { label: 'Remote' })]
  await harness.render(<><NoticeHost /><SshLinkSignIn /></>)
  const opened = vi.fn()
  window.addEventListener(UI_EVENTS.openSettings, opened)
  try {
    await clickElement(document.querySelector<HTMLButtonElement>('[data-testid=ssh-link-sign-in] button')!)
    expect(opened.mock.calls[0]?.[0].detail).toEqual({ section: 'devices', deviceId: 'remote' })
  } finally { window.removeEventListener(UI_EVENTS.openSettings, opened) }
})
