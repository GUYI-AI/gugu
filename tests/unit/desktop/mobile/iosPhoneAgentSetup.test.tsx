// @vitest-environment jsdom
import { act, createElement, useSyncExternalStore, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setLocalePreference } from '../../../../apps/desktop/src/i18n'
import type { IOSOwnerPublicationState } from '../../../../apps/desktop/src/mobile/ios-runtime/iosOwnerPublication'
import type { IOSHostRuntimeSnapshot } from '../../../../apps/desktop/src/mobile/ios-host/iosHostRuntimeStore'
import { clickElement, createNode, createReactHarness, deferred } from '../../../support/testHarness'

const native = vi.hoisted(() => ({
  owner: 'owner-a', available: true, publication: null as IOSOwnerPublicationState | null,
  snapshot: null as IOSHostRuntimeSnapshot | null, listeners: new Set<() => void>(),
  retry: vi.fn(), stop: vi.fn(), retryOwner: vi.fn(), androidInstallation: vi.fn(), androidHost: vi.fn(),
  copy: vi.fn(), agentsOffered: true, retirement: null as null | { endsOn: Date; stopped: boolean },
}))
vi.mock('../../../../apps/desktop/src/lib/devices/phoneAgentsOffered', () => ({
  usePhoneAgentsOffered: () => native.agentsOffered, usePhoneAgentRetirement: () => native.retirement,
  usePhoneAgentsCreatable: () => native.agentsOffered && !native.retirement,
}))
vi.mock('@capacitor/core', async original => ({
  ...await original<typeof import('@capacitor/core')>(),
  Capacitor: { getPlatform: () => 'ios', isNativePlatform: () => true, isPluginAvailable: () => true },
}))
vi.mock('../../../../apps/desktop/src/platform', () => ({ platform: {
  kind: 'capacitor', systemPermissions: ['notifications'], capabilities: { get phoneAgentHost() { return native.available }, phoneDevice: false },
  writeClipboardText: native.copy,
} }))
// The first-run notification page comes ahead of this guide and has its own tests (phoneNotificationSetup.test.tsx).
vi.mock('../../../../apps/desktop/src/mobile/local-agent/notificationStep', async original => ({
  ...await original<typeof import('../../../../apps/desktop/src/mobile/local-agent/notificationStep')>(), notificationSetupDone: () => true,
}))
vi.mock('../../../../apps/desktop/src/store/auth', () => ({ useAuth: () => ({ user: { id: native.owner } }) }))
vi.mock('../../../../apps/desktop/src/mobile/ios-runtime/startIOSOwnerPublication', () => ({
  getIOSOwnerPublicationSnapshot: () => native.publication,
  subscribeIOSOwnerPublication: (changed: () => void) => { native.listeners.add(changed); return () => native.listeners.delete(changed) },
  retryIOSOwnerPublication: native.retryOwner,
}))
vi.mock('../../../../apps/desktop/src/mobile/ios-host/iosHostRuntime', () => ({
  iosHostRuntime: { getSnapshot: () => native.snapshot, retry: native.retry, stopHost: native.stop },
  useIOSHostRuntimeSnapshot: () => useSyncExternalStore(
    (changed: () => void) => { native.listeners.add(changed); return () => native.listeners.delete(changed) }, () => native.snapshot),
}))
vi.mock('../../../../apps/desktop/src/mobile/phone-device/phoneInstallation', async () => {
  // On iOS the host binding names the installation: the Android installation read must never run.
  const { replica } = await import('../../../../apps/desktop/src/lib/replica')
  return { readPhoneInstallation: native.androidInstallation, phoneInstallation: replica({ name: 'phoneInstallation', scope: 'account', read: (owner: string) => native.androidInstallation(owner) }) }
})
vi.mock('../../../../apps/desktop/src/mobile/phone-device/phoneDeviceRuntime', () => ({
  usePhoneDevice: native.androidHost, stopPhoneAgentHost: native.androidHost, restartPhoneAgentHost: native.androidHost,
  enablePhoneAgentHost: native.androidHost,
}))
vi.mock('../../../../apps/desktop/src/components/ui/Sheet', () => ({
  Sheet: ({ children, testId }: { children: ReactNode; testId?: string }) => createElement('section', { role: 'dialog', 'data-testid': testId }, children),
}))
import { PhoneAgentSetupGate } from '../../../../apps/desktop/src/mobile/local-agent/PhoneAgentSetupGate'
import { PhoneHostSetupEntry } from '../../../../apps/desktop/src/components/session-watch/PhoneHostSetupEntry'
import { PhoneAgentHostControl } from '../../../../apps/desktop/src/mobile/local-agent/PhoneAgentHostControl'
import { IOSPhoneAgentHostControl } from '../../../../apps/desktop/src/mobile/local-agent/IOSPhoneAgentHostControl'
import { verifiedPhoneHostBinding } from '../../../../apps/desktop/src/mobile/local-agent/usePhoneHostIdentity'
import { readPhoneAgentSetup, savePhoneAgentSetup } from '../../../../apps/desktop/src/mobile/local-agent/PhoneAgentSetupState'
import { IOSAgentError, iosHostFailure } from '../../../../apps/desktop/src/mobile/ios-host/iosAgentClient'

const binding = (ownerId = native.owner, installationId = 'install-a') => ({ ownerId, installationId, deviceId: `phone-${installationId}-${ownerId}` })
function ready(installationId = 'install-a') {
  const identity = binding(native.owner, installationId)
  native.publication = { status: 'ready', binding: identity, error: null }
  native.snapshot = { phase: 'configured', binding: identity, host: { ...identity, status: 'ready', ready: true, taskTimeline: true,
    sessions: [], project: null, lastHeartbeatAt: 1, error: null, errorCode: null }, settings: { status: 'unknown', meta: null, error: null }, error: null }
}
let h: ReturnType<typeof createReactHarness>
let ownerSequence = 0
const element = (id: string) => h.container.querySelector<HTMLElement>(`[data-testid="${id}"]`)!
const publish = async () => act(async () => native.listeners.forEach(changed => changed()))
const product = () => createNode(PhoneAgentSetupGate, { ownerId: native.owner, children: createNode(PhoneHostSetupEntry) })
beforeEach(() => {
  vi.clearAllMocks(); localStorage.clear(); native.owner = `owner-${++ownerSequence}`; native.available = true; native.agentsOffered = true; native.retirement = null; native.listeners.clear()
  ready(); native.retry.mockResolvedValue(undefined); native.stop.mockResolvedValue(undefined)
  native.androidInstallation.mockRejectedValue(new Error('Android installation must not run on iOS'))
  native.androidHost.mockImplementation(() => { throw new Error('Android host must not run on iOS') })
  h = createReactHarness()
})
afterEach(() => h.cleanup())

describe('iOS reuses the phone setup and host controls', () => {
  it('offers no phone agent in the guide or the entry where the installation has no official models', async () => {
    native.agentsOffered = false
    await h.render(product())
    expect(element('phone-setup-open-permissions')).not.toBeNull()
    expect(element('phone-setup-enable-host')).toBeNull()
    expect(element('agent-watch-setup-phone')).toBeNull()
  })
  it('guides nobody to a phone agent once they are retiring, and keeps the switch of the one that runs', async () => {
    native.retirement = { endsOn: new Date(2027, 0, 30), stopped: false }
    await h.render(product())
    expect(element('phone-agent-setup-form')).toBeNull()
    expect(element('agent-watch-setup-phone')).toBeNull()
    await h.render(createNode(PhoneAgentHostControl, { ownerId: native.owner }))
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    expect(element('phone-agent-retirement')).not.toBeNull()
    expect(element('phone-agent-host-settings')).not.toBeNull()
  })
  it('opens, completes and reopens the existing guide without Android calls or permission grants', async () => {
    await h.render(product())
    expect(element('phone-agent-setup-form')).not.toBeNull()
    expect(element('phone-setup-open-permissions')).not.toBeNull()
    expect(element('phone-permissions-list')).toBeNull()
    await clickElement(element('phone-agent-setup-finish'))
    expect(readPhoneAgentSetup(native.owner, 'install-a').completed).toBe(true)
    await clickElement(element('agent-watch-setup-phone'))
    expect(element('phone-agent-setup-form')).not.toBeNull()
    expect(native.androidInstallation).not.toHaveBeenCalled(); expect(native.androidHost).not.toHaveBeenCalled()
    expect(native.retry).not.toHaveBeenCalled(); expect(native.stop).not.toHaveBeenCalled()
  })
  it('binds progress and host controls to the current installation and owner', async () => {
    await h.render(product()); await clickElement(element('phone-agent-setup-finish'))
    ready('install-b'); await publish()
    expect(element('phone-agent-setup-form')).not.toBeNull()
    expect(readPhoneAgentSetup(native.owner, 'install-b').completed).toBe(false)
    native.owner = 'owner-b'; await h.render(product())
    expect(element('phone-setup-enable-host')).toBeNull()
    expect(verifiedPhoneHostBinding(native.owner, native.publication!)).toBeNull()
    native.publication = { status: 'retiring', binding: null, error: null }; await publish()
    expect(element('phone-setup-enable-host')).toBeNull()
  })
  it('uses existing iOS runtime stop/retry with English copy and no Android settings', async () => {
    setLocalePreference('en-US')
    await h.render(createNode(IOSPhoneAgentHostControl, { ownerId: native.owner, setup: true }))
    expect(h.container.textContent).toContain('Ready for agents')
    expect(h.container.textContent).not.toMatch(/[\u3400-\u9fff]/)
    await clickElement(element('phone-setup-enable-host')); expect(native.stop).toHaveBeenCalledOnce()
    native.snapshot = { ...native.snapshot!, phase: 'stopped', host: null }; await publish()
    await clickElement(element('phone-setup-enable-host')); expect(native.retry).toHaveBeenCalledOnce()
    expect(native.androidHost).not.toHaveBeenCalled()
  })
  it('does not show a previous installation action failure after binding changes', async () => {
    setLocalePreference('en-US'); const pending = deferred<void>(); native.stop.mockReturnValueOnce(pending.promise)
    await h.render(createNode(IOSPhoneAgentHostControl, { ownerId: native.owner, setup: true }))
    await clickElement(element('phone-setup-enable-host'))
    ready('install-b'); await publish()
    await act(async () => pending.reject(new Error('old installation failure')))
    expect(h.container.querySelector('[role="alert"]')).toBeNull()
    expect(h.container.textContent).toContain('Ready for agents')
  })
  it('reopens a completed installation when the explicit request arrives before verification', async () => {
    savePhoneAgentSetup(native.owner, 'install-a', { step: 'tools', dismissed: true, completed: true })
    native.publication = { status: 'publishing', binding: null, error: null }
    await h.render(product()); await clickElement(element('agent-watch-setup-phone'))
    expect(element('phone-agent-setup-form')).toBeNull()
    ready(); await publish()
    expect(element('phone-agent-setup-form')).not.toBeNull()
  })
  it('honors Later while identity is pending and permits an explicit reopen afterwards', async () => {
    setLocalePreference('en-US')
    native.publication = { status: 'publishing', binding: null, error: null }
    await h.render(product()); await clickElement(element('agent-watch-setup-phone'))
    const later = [...h.container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Use Gugu first')!
    await clickElement(later)
    ready(); await publish()
    expect(element('phone-agent-setup-form')).toBeNull()
    expect(readPhoneAgentSetup(native.owner, 'install-a').dismissed).toBe(true)
    await clickElement(element('agent-watch-setup-phone'))
    expect(element('phone-agent-setup-form')).not.toBeNull()
  })
  it('shows an identity failure instead of claiming verification is still running', async () => {
    setLocalePreference('en-US')
    native.publication = { status: 'failed', binding: null, error: { code: 'auth_check_failed', message: 'native diagnostic' } }
    await h.render(createNode(IOSPhoneAgentHostControl, { ownerId: native.owner, setup: true }))
    expect(h.container.querySelector('[role="alert"]')?.textContent).toContain('native diagnostic (auth_check_failed)')
    expect((element('phone-setup-enable-host') as HTMLButtonElement).disabled).toBe(true)
    await clickElement(element('phone-setup-enable-host'))
    expect(native.retry).not.toHaveBeenCalled()
  })
  it.each([true, false])('shows and copies a native failed-state reason in setup=%s', async setup => {
    setLocalePreference('en-US')
    native.snapshot = { ...native.snapshot!, host: { ...native.snapshot!.host!, status: 'failed', ready: false,
      error: 'Phone runtime could not load.', errorCode: 'runtime_load_failed' } }
    await h.render(createNode(IOSPhoneAgentHostControl, { ownerId: native.owner, setup }))
    const alert = h.container.querySelector<HTMLElement>('[role="alert"]')!
    expect(alert.textContent).toContain('Phone runtime could not load. (runtime_load_failed)')
    await clickElement(alert.querySelector<HTMLButtonElement>('button')!)
    expect(native.copy).toHaveBeenCalledWith('Phone runtime could not load. (runtime_load_failed)')
  })
  it('shows the runtime rejection and replaces it after a successful retry', async () => {
    setLocalePreference('en-US')
    native.snapshot = { ...native.snapshot!, phase: 'failed', host: null, error: new IOSAgentError('cloud_http_error', 'Cloud HTTP status 503') }
    await h.render(createNode(IOSPhoneAgentHostControl, { ownerId: native.owner, setup: true }))
    expect(h.container.querySelector('[role="alert"]')?.textContent).toContain('Cloud HTTP status 503 (cloud_http_error)')
    await clickElement(element('phone-setup-enable-host'))
    ready(); await publish()
    expect(h.container.querySelector('[role="alert"]')).toBeNull()
  })
  it('retains a coded bridge rejection while keeping uncoded exceptions generic', () => {
    expect(iosHostFailure({ code: 'runtime_load_failed', message: 'ReferenceError: Missing runtime export' })).toMatchObject({
      code: 'runtime_load_failed', message: 'ReferenceError: Missing runtime export',
    })
    expect(iosHostFailure(new Error('arbitrary private input')).message).not.toContain('arbitrary private input')
    expect(iosHostFailure({ code: 'cloud_http_error', message: 'request failed token=synthetic-private-value' }).message).not.toContain('synthetic-private-value')
  })
  it('keeps a completed installation quiet and hides the entry when the native host is unavailable', async () => {
    savePhoneAgentSetup(native.owner, 'install-a', { step: 'tools', dismissed: true, completed: true })
    await h.render(product()); expect(element('phone-agent-setup-form')).toBeNull()
    native.available = false; await h.render(product()); expect(element('agent-watch-setup-phone')).toBeNull()
  })
})
