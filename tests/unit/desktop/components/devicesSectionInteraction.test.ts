// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { notifyManager as readModelNotify } from '@tanstack/react-query'
import { followRendererSession, queryClient } from '../../../../apps/desktop/src/lib/replica'
import { deviceRecoveryTarget, openDeviceRecovery } from '@/lib/deviceActionsIntent'
import { UI_EVENTS } from '@/lib/uiEvents'
import { DevicesSection } from '@/components/settings/DevicesSection'
import { applyUpgradeEvent, confirmSshServerVersion, signInSshMachine } from '@/lib/sshLinkChannel'
import type { SshLinkOpenResult } from '../../../../apps/desktop/shared/ssh-link'
import { Sheet } from '@/components/ui/Sheet'
import { DevicesContext, type DevicesContextValue } from '@/store/devicesContext'
import type { Device } from '@gugu/core/shared/types/chat'
import { SERVER_SSH_MACHINES_CHANNELS, type ServerUninstallStartResponse, type ServerUninstallState } from '../../../../apps/desktop/shared/server-ssh-machines'
const retryMatch = vi.hoisted(() => vi.fn(async (_deviceId: string) => true))
const restartNow = vi.hoisted(() => vi.fn(async (_deviceId: string, _version: string, _confirmedRpc: boolean) => ({ requested: true })))
vi.mock('@/lib/billing/purchase', () => ({ useAccountCanPurchase: () => true }))
vi.mock('@/lib/serverVersionRetry', () => ({ retryServerVersionMatch: retryMatch, restartServerVersionNow: restartNow, readServerVersionSwitchBusyAgents: async () => undefined }))
const archiveBoundAgent = vi.hoisted(() => vi.fn())
const hostSessions = vi.hoisted(() => ({
  getSessions: vi.fn(),
  archiveSession: vi.fn(),
}))
vi.mock('@/lib/archiveOwnedAgent', async (original) => ({
  ...await original<typeof import('@/lib/archiveOwnedAgent')>(),
  archiveServerBoundAgent: archiveBoundAgent,
}))
vi.mock('@renderer/lib/ipc', async (original) => {
  const actual = await original<typeof import('@renderer/lib/ipc')>()
  return { ...actual, rpcOn: (id: string | null | undefined) => id === 'srv' ? { sessions: hostSessions } : actual.rpcOn(id) }
})
function device(overrides: Partial<Device> = {}): Device {
  return {
    device_id: 'remote',
    label: 'Remote Mac',
    hostname: 'remote.local',
    platform: 'mac',
    status: 'online',
    last_seen_at: '2026-07-02T00:00:00.000Z',
    is_online: true,
    is_current_device: false,
    capabilities: { terminals: [], runtimes: [], host_runtime_capability: 0 },
    ...overrides,
  }
}
function store(overrides: Partial<DevicesContextValue> = {}): DevicesContextValue {
  return {
    devices: [device()],
    loading: false,
    error: null,
    refresh: vi.fn(async () => {}),
    rename: vi.fn(async () => {}),
    remove: vi.fn(async () => {}),
    listBoundAgents: vi.fn(async () => []),
    ...overrides,
  }
}
async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}
function buttonByText(root: ParentNode, text: string): HTMLButtonElement {
  const button = Array.from(root.querySelectorAll('button')).find((candidate) => candidate.textContent?.trim() === text)
  if (!button) throw new Error(`button not found: ${text}`)
  return button as HTMLButtonElement
}
async function expandDevice(deviceRow: ParentNode): Promise<void> {
  const summary = deviceRow.querySelector<HTMLButtonElement>('[data-testid="settings-device-summary"]')!
  if (summary.getAttribute('aria-expanded') === 'false') await act(async () => { summary.click() })
}
async function openMenu(row = 0, scope: ParentNode = container): Promise<void> {
  const deviceRow = scope.querySelectorAll<HTMLElement>('[data-testid="settings-device-row"]')[row]!
  await expandDevice(deviceRow)
  const trigger = deviceRow.querySelector<HTMLElement>('[data-testid="settings-device-menu-button"]')!
  await act(async () => {
    trigger.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    trigger.click()
  })
  await flush()
}
async function openMenuItem(testId: string, row = 0): Promise<void> {
  await openMenu(row)
  const item = document.body.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
  if (!item) throw new Error(`menu item not found: ${testId}`)
  await act(async () => {
    item.click()
  })
  await flush()
}
let container: HTMLDivElement
let root: Root
beforeEach(() => { readModelNotify.setScheduler((callback) => { callback() }); queryClient.clear(); followRendererSession('SIGNED_IN', 'user-1');
  restartNow.mockClear()
  retryMatch.mockClear()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.restoreAllMocks()
})
describe('DevicesSection interaction', () => {
  it('opens local permissions inside the device and returns keyboard focus there', async () => {
    const value = store({ devices: [device({ is_current_device: true })] })
    await act(async () => { root.render(createElement(DevicesContext.Provider, { value }, createElement(DevicesSection))) })
    const entry = () => container.querySelector<HTMLButtonElement>('[data-testid="settings-device-actions-entry"]')
    expect(entry()).toBeNull()
    await expandDevice(container)
    expect(container.querySelector('.gg-device-expanded')?.contains(entry())).toBe(true)
    await act(async () => { entry()!.click() })
    const back = container.querySelector<HTMLButtonElement>('[data-testid="settings-device-actions-back"]')!
    await act(async () => { back.click() })
    expect(document.activeElement).toBe(entry())
    await act(async () => { entry()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    expect(entry()).toBeNull()
    expect(document.activeElement).toBe(container.querySelector('[data-testid="settings-device-summary"]'))
  })

  it('opens recovery for the requested endpoint when a different configuration is currently shown', async () => {
    const value = store({ devices: [
      device({ device_id: 'online-peer', machine_id: 'shared' }),
      device({ device_id: 'missing-link', machine_id: 'shared', is_online: false, status: 'offline' }),
    ] })
    await act(async () => { root.render(createElement(DevicesContext.Provider, { value }, createElement(DevicesSection))) })
    expect(container.querySelector('[data-device-id="online-peer"]')).not.toBeNull()
    const receive = vi.fn((event: Event) => deviceRecoveryTarget.set((event as CustomEvent).detail.deviceId))
    window.addEventListener(UI_EVENTS.openSettings, receive, { once: true })
    await act(async () => openDeviceRecovery('missing-link'))
    expect(receive.mock.calls[0]?.[0]).toHaveProperty('detail', { section: 'devices', deviceId: 'missing-link' })
    const disclosure = container.querySelector('[data-device-id="missing-link"] [data-testid="settings-device-summary"]')
    expect(document.activeElement).toBe(disclosure)
    expect(disclosure?.getAttribute('aria-expanded')).toBe('true')
    expect(deviceRecoveryTarget.get()).toBeNull()
  })

  it.each(['action', 'search'])('clears a repeated SSH host key refusal and preserves focus after retry from %s', async focus => {
    const deviceId = 'rotated-host-' + focus
    const refused: SshLinkOpenResult = { ok: false, reason: 'hostKeyChanged', hostKey: { host: 'box', fingerprint: 'SHA256:newKey', location: '/test/known_hosts:17' } }
    const verifiedIdentity = vi.fn(async (_id: string, _fingerprint?: string) => true)
    const pending = Promise.withResolvers<SshLinkOpenResult>()
    const signIn = vi.fn().mockResolvedValueOnce(refused).mockReturnValueOnce(pending.promise).mockResolvedValueOnce({ ok: true })
    const electron = window as unknown as { electronAPI?: unknown }
    electron.electronAPI = {
      eventOn: () => () => undefined,
      invoke: (channel: string, id: string, fingerprint?: string) => {
        if (channel === 'server-ssh-machines:describe') return Promise.resolve([{ deviceId, display: 'user@box' }])
        if (channel === 'ssh-link:sign-in') return signIn(id)
        if (channel === 'ssh-link:verify-identity') return verifiedIdentity(id, fingerprint)
        return Promise.resolve(null)
      },
    }
    try {
      await signInSshMachine(deviceId)
      const value = store({ devices: [device({ device_id: deviceId, is_online: false })] })
      await act(async () => { root.render(createElement(DevicesContext.Provider, { value }, createElement(DevicesSection))) })
      await flush()
      const summary = container.querySelector<HTMLElement>('[data-testid="settings-device-summary"]')!
      const action = () => container.querySelector<HTMLButtonElement>('[data-testid="device-recovery-primary"]')!
      expect(summary.textContent).toContain('待核对指纹')
      expect(action()).toBeNull()
      await act(async () => { summary.click() })
      await act(async () => { action().click() })
      expect(action().disabled).toBe(true)
      await act(async () => { pending.resolve(refused) })
      expect(container.querySelector('.gg-recovery-fingerprint')?.textContent).toContain('SHA256:newKey')
      expect(container.querySelector('.gg-device-facts')?.textContent).toContain('/test/known_hosts:17')
      expect(action().disabled).toBe(true)
      await act(async () => { container.querySelector<HTMLInputElement>('input[type=checkbox]')!.click() })
      const search = container.querySelector<HTMLInputElement>('[data-testid="settings-devices-search"]')!
      await act(async () => {
        const primary = action()
        primary.focus()
        primary.click()
        if (focus === 'search') search.focus()
      })
      expect(summary.textContent).toContain('在线')
      expect(summary.textContent).not.toContain('上次在线')
      expect(document.activeElement).toBe(focus === 'search' ? search : summary)
      if (focus === 'action') {
        expect(summary.getAttribute('aria-expanded')).toBe('true')
        await act(async () => { summary.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
        expect(summary.getAttribute('aria-expanded')).toBe('false')
        expect(document.activeElement).toBe(summary)
      }
      expect(verifiedIdentity.mock.calls).toEqual([[deviceId, refused.hostKey?.fingerprint]])
      expect(signIn.mock.calls).toEqual([[deviceId], [deviceId], [deviceId]])
    } finally {
      delete electron.electronAPI
    }
  })

  it.each(['outcome', 'version'])('shows Restarting from the host’s report, offline included, until its %s arrives', async completion => {
    const capabilities: Device['capabilities'] = { terminals: [], runtimes: [], host_kind: 'server',
      app_version: '0.3.0', server_confirmed_restart: true,
      server_update: { state: 'switching', version: '0.3.1' }, server_update_outcome: { kind: 'waiting', request: 42 } }
    const render = async (patch: Partial<Device> = {}) => {
      const value = store({ devices: [device({ device_id: 'srv', last_seen_at: new Date().toISOString(), capabilities, ...patch })] })
      await act(async () => { root.render(createElement(DevicesContext.Provider, { value }, createElement(DevicesSection))) })
      await flush()
    }
    await render()
    await expandDevice(container)
    expect(container.querySelector('[data-testid="settings-device-restarting"]')).not.toBeNull()
    await render({ is_online: false, status: 'offline' })
    expect(container.querySelector('[data-testid="settings-device-restarting"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="settings-device-update-now"]')).toBeNull()
    await render({ capabilities: completion === 'version'
      ? { ...capabilities, app_version: '0.3.1' }
      : { ...capabilities, server_update_outcome: { kind: 'switched', request: 42 } } })
    expect(container.querySelector('[data-testid="settings-device-restarting"]')).toBeNull()
    expect(restartNow).not.toHaveBeenCalled()
  })

  it('closes the versions list with its visible Cancel without removing a version', async () => {
    const value = store({ devices: [device({ device_id: 'old', machine_id: 'same-mac', is_online: false }),
      device({ device_id: 'active', machine_id: 'same-mac', tier: 'beta' })] })
    await act(async () => { root.render(createElement(DevicesContext.Provider, { value }, createElement(DevicesSection))) })
    await openMenuItem('settings-device-remove-versions')
    const dialog = document.body.querySelector('[data-testid="settings-device-versions-dialog"]')!
    const cancel = buttonByText(dialog, '取消')
    expect(cancel.hidden).toBe(false)
    expect(cancel.tabIndex).toBe(0)
    await act(async () => { cancel.click() })
    expect(document.body.querySelector('[data-testid="settings-device-versions-dialog"]')).toBeNull()
    expect(value.remove).not.toHaveBeenCalled()
  })

  it('Escape cancels a device rename and returns to the expanded row inside Settings', async () => {
    const value = store({ devices: [device({ is_current_device: true })] })
    const closeSettings = vi.fn()
    await act(async () => { root.render(createElement(DevicesContext.Provider, { value },
      createElement(Sheet, { onClose: closeSettings, children: createElement(DevicesSection) }))) })
    await openMenu(0, document.body)
    await act(async () => { document.body.querySelector<HTMLElement>('[data-testid="settings-device-rename-button"]')!.click() })
    const input = document.body.querySelector<HTMLInputElement>('[data-testid="device-rename-input"]')!
    expect(document.activeElement).toBe(input)
    await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
    expect(input.isConnected).toBe(false)
    expect(value.rename).not.toHaveBeenCalled()
    expect(closeSettings).not.toHaveBeenCalled()
    const summary = document.body.querySelector('[data-testid="settings-device-summary"]')
    expect(summary?.getAttribute('aria-expanded')).toBe('true')
    expect(document.activeElement).toBe(summary)
  })

  it('Escape closes only the versions list above the settings sheet without removing a version', async () => {
    const value = store({ devices: [device({ device_id: 'old', machine_id: 'same-mac', is_online: false }),
      device({ device_id: 'active', machine_id: 'same-mac', tier: 'beta' })] })
    const closeSettings = vi.fn()
    await act(async () => { root.render(createElement(DevicesContext.Provider, { value },
      createElement(Sheet, { onClose: closeSettings, testId: 'settings-parent', children: createElement(DevicesSection) }))) })
    await openMenu(0, document.body)
    await act(async () => { document.body.querySelector<HTMLElement>('[data-testid="settings-device-remove-versions"]')!.click() })
    await flush()
    const dialog = document.body.querySelector('[data-testid="settings-device-versions-dialog"]')!
    await act(async () => { dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
    expect(document.body.querySelector('[data-testid="settings-device-versions-dialog"]')).toBeNull()
    expect(document.body.querySelector('[data-testid="settings-parent"]')).not.toBeNull()
    expect(closeSettings).not.toHaveBeenCalled()
    expect(value.remove).not.toHaveBeenCalled()
  })

  it('clicking the versions sheet backdrop closes only that sheet above Settings', async () => {
    const value = store({ devices: [device({ device_id: 'old', machine_id: 'same-mac', is_online: false }),
      device({ device_id: 'active', machine_id: 'same-mac', tier: 'beta' })] })
    const closeSettings = vi.fn()
    await act(async () => { root.render(createElement(DevicesContext.Provider, { value },
      createElement(Sheet, { onClose: closeSettings, testId: 'settings-parent', children: createElement(DevicesSection) }))) })
    await openMenu(0, document.body)
    await act(async () => { document.body.querySelector<HTMLElement>('[data-testid="settings-device-remove-versions"]')!.click() })
    await flush()
    const dialog = document.body.querySelector('[data-testid="settings-device-versions-dialog"]')!
    const backdrop = dialog.closest('.gg-sheet-viewport')!.previousElementSibling as HTMLElement | null
    expect(backdrop?.matches('.gg-sheet-backdrop')).toBe(true)
    expect(dialog.hasAttribute('data-nested')).toBe(true)
    expect(backdrop?.matches(':has(+ .gg-sheet-viewport > .gg-sheet-content[data-nested])')).toBe(true)
    await act(async () => {
      backdrop!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
      backdrop!.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }))
      backdrop!.click()
    })
    expect(document.body.querySelector('[data-testid="settings-device-versions-dialog"]')).toBeNull()
    expect(document.body.querySelector('[data-testid="settings-parent"]')).not.toBeNull()
    expect(closeSettings).not.toHaveBeenCalled()
    expect(value.remove).not.toHaveBeenCalled()
  })

  it('groups physical machines but retains both tier configurations in details', async () => {
    const value = store({ devices: [device({ device_id: 'old', machine_id: 'same-mac', tier: 'acceptance-tasks431', is_online: false }),
      device({ device_id: 'active', machine_id: 'same-mac', tier: 'beta' })] })
    await act(async () => { root.render(createElement(DevicesContext.Provider, { value }, createElement(DevicesSection))) })
    expect(container.querySelectorAll('[data-testid="settings-device-row"]')).toHaveLength(1)
    await expandDevice(container)
    expect(container.querySelector('[data-testid="settings-device-version-count"]')?.textContent).toBe('2 个版本')
    await act(async () => { container.querySelector<HTMLElement>('[data-testid="settings-device-open-actions"]')!.click() })
    const configurations = container.querySelector('[data-testid="device-machine-configurations"]')!
    expect(configurations.textContent).toContain('咕咕 Beta')
    expect(configurations.textContent).toContain('acceptance-tasks431')
    expect(configurations.querySelectorAll('.gg-settings-row[data-testid^="device-configuration-"]')).toHaveLength(2)
    expect(value.remove).not.toHaveBeenCalled()
    expect(value.rename).not.toHaveBeenCalled()
    const removeOld = configurations.querySelector<HTMLButtonElement>('[data-testid="device-configuration-remove-old"]')!
    expect(removeOld.textContent).toBe('移除这个版本')
    expect(configurations.textContent).not.toContain('移除这台机器')
    await act(async () => { removeOld.click() })
    await flush()
    expect(value.listBoundAgents).toHaveBeenCalledWith('old')
    const dialog = document.body.querySelector('[data-testid="settings-device-remove-dialog"]')!
    expect(dialog.textContent).toContain('移除「Remote Mac」的「acceptance-tasks431」？')
    expect(dialog.textContent).toContain('这个版本下次打开时会重新出现')
    expect(dialog.textContent).not.toContain('移除这台机器')
    expect(buttonByText(dialog, '移除这个版本')).not.toBeNull()
    expect(value.remove).not.toHaveBeenCalled()
  })

  it('a machine with two versions: ⋯ → remove opens the version list, each version but this one removed on its own, back to the list', async () => {
    const value = store({ devices: [device({ device_id: 'old', machine_id: 'same-mac', tier: 'acceptance-tasks431', is_online: false }),
      device({ device_id: 'me', machine_id: 'same-mac', tier: 'beta', is_current_device: true })] })
    await act(async () => { root.render(createElement(DevicesContext.Provider, { value }, createElement(DevicesSection))) })
    await openMenu()
    expect(document.body.querySelector('[data-testid="settings-device-remove-button"]'), 'not the whole machine').toBeNull()
    await act(async () => { document.body.querySelector<HTMLElement>('[data-testid="settings-device-remove-versions"]')!.click() })
    await flush()
    const versions = () => document.body.querySelector('[data-testid="settings-device-versions-dialog"]')
    expect(versions()!.textContent).toContain('移除「Remote Mac」的版本')
    expect(versions()!.querySelector('[data-testid="device-configuration-remove-me"]'), 'this version stays').toBeNull()
    await act(async () => { versions()!.querySelector<HTMLButtonElement>('[data-testid="device-configuration-remove-old"]')!.click() })
    await flush()
    const dialog = () => document.body.querySelector('[data-testid="settings-device-remove-dialog"]') as HTMLElement | null
    expect(versions()).toBeNull()
    await act(async () => { buttonByText(dialog()!, '取消').click() })
    expect(versions(), 'cancel goes back to the list').not.toBeNull()
    await act(async () => { versions()!.querySelector<HTMLButtonElement>('[data-testid="device-configuration-remove-old"]')!.click() })
    await flush()
    await act(async () => { buttonByText(dialog()!, '移除这个版本').click() })
    await flush()
    expect(value.remove).toHaveBeenCalledWith('old', { cascade: false })
    expect(dialog()).toBeNull()
  })

  it('opens the confirmation sheet above the settings layer and removes an unbound device', async () => {
    const value = store()
    await act(async () => {
      root.render(
        createElement(
          DevicesContext.Provider,
          { value },
          createElement(DevicesSection),
        ),
      )
    })
    await openMenuItem('settings-device-remove-button')
    const dialog = document.body.querySelector('[data-testid="settings-device-remove-dialog"]') as HTMLElement | null
    expect(dialog).not.toBeNull()
    expect(dialog?.closest('.gg-sheet-viewport')).not.toBeNull()
    expect((dialog?.closest('.gg-sheet-viewport') as HTMLElement).style.zIndex).toBe('var(--z-settings-modal)')
    await act(async () => {
      buttonByText(dialog!, '移除这台机器').click()
    })
    await flush()
    expect(value.remove).toHaveBeenCalledWith('remote', { cascade: false })
    expect(document.body.querySelector('[data-testid="settings-device-remove-dialog"]')).toBeNull()
  })
  // owner 10-28: a reinstall / a new data directory leaves the old row; it is said, with its removal (the usual confirmation).
  it('an old row an online one of the same host name may have replaced: said, why on hover and on a press, removed only when confirmed', async () => {
    const value = store({ devices: [
      device({ device_id: 'new', label: 'GF server', hostname: 'di-host', machine_id: 'm-new', created_at: '2026-10-28T10:00:00Z', last_seen_at: '2026-10-28T12:00:00Z',
        capabilities: { terminals: [], runtimes: [], host_runtime_capability: 0, host_kind: 'server' } }),
      device({ device_id: 'old', label: 'GF server (old)', hostname: 'di-host', machine_id: 'm-old', status: 'offline', is_online: false,
        created_at: '2026-09-01T00:00:00Z', last_seen_at: '2026-10-27T09:00:00Z', capabilities: { terminals: [], runtimes: [], host_runtime_capability: 0, host_kind: 'server' } }),
    ] })
    await act(async () => { root.render(createElement(DevicesContext.Provider, { value }, createElement(DevicesSection))) })
    const row = (id: string) => container.querySelector(`[data-device-id="${id}"]`) as HTMLElement
    expect(row('new').querySelector('[data-testid="settings-device-replaced"]'), 'the online one is not the one said of').toBeNull()
    await expandDevice(row('old'))
    const hint = row('old').querySelector<HTMLButtonElement>('[data-testid="settings-device-replaced-hint"]')!
    expect(hint.textContent).toBe('可能已被「GF server」顶替')
    expect(hint.title).toContain('两台机器也可能同名')
    await act(async () => { hint.click() })
    expect(row('old').querySelector('[data-testid="settings-device-replaced-why"]')!.textContent).toBe(hint.title)
    await act(async () => { row('old').querySelector<HTMLElement>('[data-testid="settings-device-replaced-remove"]')!.click() })
    await flush()
    const dialog = document.body.querySelector('[data-testid="settings-device-remove-dialog"]') as HTMLElement
    expect(dialog.querySelector('[data-testid="settings-device-remove-replaced"]')!.textContent).toBe('这台可能已被「GF server」顶替。')
    expect(dialog.textContent).toContain('只存在它上面的文件记录')
    expect(value.remove, 'nothing removed until confirmed').not.toHaveBeenCalled()
    await act(async () => { buttonByText(dialog, '移除这台机器').click() })
    await flush()
    expect(value.remove).toHaveBeenCalledWith('old', { cascade: false })
  })

  it('requires explicit cascade confirmation before removing a device with bound agents', async () => {
    const value = store({
      listBoundAgents: vi.fn(async () => [
        { id: 'agent-1', display_name: 'Research Agent', avatar: null },
      ]),
    })
    await act(async () => {
      root.render(
        createElement(
          DevicesContext.Provider,
          { value },
          createElement(DevicesSection),
        ),
      )
    })
    await openMenuItem('settings-device-remove-button')
    const dialog = document.body.querySelector('[data-testid="settings-device-remove-dialog"]') as HTMLElement
    expect(dialog.textContent).toContain('Research Agent')
    const confirmButton = buttonByText(dialog, '移除这台机器')
    expect(confirmButton.disabled).toBe(true)
    const checkbox = dialog.querySelector('input[type="checkbox"]') as HTMLInputElement
    await act(async () => {
      checkbox.click()
    })
    await flush()
    expect(confirmButton.disabled).toBe(false)
    await act(async () => {
      confirmButton.click()
    })
    await flush()
    expect(value.remove).toHaveBeenCalledWith('remote', { cascade: true })
  })

  it('有事要处理的机器,那件事写在行上;展开后写它意味着什么,同一句不说两遍', async () => {
    const value = store({
      devices: [
        device({ device_id: 'srv', label: 'Linux 1', platform: 'linux',
          capabilities: { terminals: [], runtimes: [], app_version: '0.3.0', host_kind: 'server', server_disk: { free_bytes: 420e6, total_bytes: 40e9 } } }),
        device({ device_id: 'mac', label: 'Mac', platform: 'darwin' }),
      ],
    })
    await act(async () => {
      root.render(createElement(DevicesContext.Provider, { value }, createElement(DevicesSection)))
    })
    await flush()
    const row = container.querySelector<HTMLElement>('[data-device-id="srv"]')!
    const status = row.querySelector<HTMLElement>('[role="status"]')!
    expect(status.textContent).toBe('磁盘空间不足')
    expect(status.dataset.state).toBe('attention')
    await act(async () => { row.querySelector<HTMLElement>('[data-testid="settings-device-summary"]')!.click() })
    expect(row.querySelector('[data-testid="settings-device-notice"]')!.textContent).toBe('只剩 401 MB，更新和保存可能失败。')
    // 行上写的是别的事(更新失败)时,展开后要把这件事的名字也写出来。
    const failing = store({ devices: [device({ device_id: 'srv', label: 'Linux 1', platform: 'linux', capabilities: { terminals: [], runtimes: [], app_version: '0.3.0', host_kind: 'server',
      server_disk: { free_bytes: 420e6, total_bytes: 40e9 }, server_update: { state: 'failed', version: '0.3.1' } } }), device({ device_id: 'mac', label: 'Mac', platform: 'darwin' })] })
    await act(async () => {
      root.render(createElement(DevicesContext.Provider, { value: failing }, createElement(DevicesSection)))
    })
    expect(container.querySelector('[data-device-id="srv"] [role="status"]')!.textContent).toContain('更新失败')
    expect(container.querySelector('[data-device-id="srv"] [data-testid="settings-device-notice"]')!.textContent).toBe('磁盘空间不足只剩 401 MB，更新和保存可能失败。')
    // 正在下载、切换几分钟就过去,行上先写更新,磁盘不足退到展开后,连名字一起写;「已就绪」可能挂几天,不盖住磁盘不足。
    // 更新就是在解决「太旧」,那一条不再提。
    const old = { terminals: [], runtimes: [], app_version: '0.3.0', host_kind: 'server' as const, remote_protocol: 1, server_disk: { free_bytes: 420e6, total_bytes: 40e9 } }
    const hint = '只剩 401 MB，更新和保存可能失败。'
    for (const [state, said, tone, notice] of [['downloading', '正在更新', 'connected', `磁盘空间不足${hint}`], ['switching', '正在更新', 'connected', `磁盘空间不足${hint}`], ['ready', '磁盘空间不足', 'attention', hint]] as const) {
      const updating = store({ devices: [device({ device_id: 'srv', label: 'Linux 1', platform: 'linux', capabilities: { ...old, server_update: { state, version: '0.3.1' } } }), device({ device_id: 'mac', label: 'Mac', platform: 'darwin' })] })
      await act(async () => { root.render(createElement(DevicesContext.Provider, { value: updating }, createElement(DevicesSection))) })
      const updatingStatus = container.querySelector<HTMLElement>('[data-device-id="srv"] [role="status"]')!
      expect(updatingStatus.textContent).toContain(said)
      expect(updatingStatus.dataset.state).toBe(tone)
      expect([...container.querySelectorAll('[data-device-id="srv"] [data-testid="settings-device-notice"]')].map(shown => shown.textContent)).toEqual([notice])
    }
    expect(container.querySelector('[data-device-id="srv"] [data-testid="settings-device-update"]')!.textContent).toContain('新版本已就绪')
    // 在线的机器不写「上次在线」;不是经 SSH、隧道连着的,不写「连接」。
    const mac = container.querySelector<HTMLElement>('[data-device-id="mac"]')!
    await act(async () => { mac.querySelector<HTMLElement>('[data-testid="settings-device-summary"]')!.click() })
    expect([...mac.querySelectorAll('dt')].map(term => term.textContent)).toEqual(['版本'])
  })

  it('#6264 每行写清是台什么机器:系统 · 架构、server 版本 + 升级状态、上次在线、经 SSH 的地址', async () => {
    const invoke = vi.fn(async (channel: string) => (channel === 'server-ssh-machines:describe' ? [{ deviceId: 'srv', display: 'alice@box:2222' }] : null))
    ;(window as unknown as { electronAPI: unknown }).electronAPI = { invoke, eventOn: () => () => undefined }
    try {
      const value = store({
        devices: [
          device({ device_id: 'me', label: 'MacBook', is_current_device: true, platform: 'darwin', capabilities: { terminals: [], runtimes: [], app_version: '0.2.99', os_name: 'macOS 26', arch: 'arm64', host_kind: 'desktop' } }),
          device({
            device_id: 'srv', label: 'Linux 1', platform: 'linux', status: 'offline', is_online: false,
            last_seen_at: new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString(),
            capabilities: { terminals: [], runtimes: [], app_version: '0.2.99', os_name: 'Ubuntu 22.04.5 LTS', arch: 'arm64', host_kind: 'server', server_update: { state: 'ready', version: '0.3.0' } },
          }),
        ],
      })
      await act(async () => {
        root.render(createElement(DevicesContext.Provider, { value }, createElement(DevicesSection)))
      })
      await flush()
      const rows = container.querySelectorAll<HTMLElement>('[data-testid="settings-device-row"]')
      const server = Array.from(rows).find((row) => row.dataset.deviceId === 'srv')!
      expect(server.dataset.kind).toBe('server')
      expect(server.textContent).toContain('Ubuntu 22.04.5 LTS，arm64')
      const summary = server.querySelector<HTMLButtonElement>('[data-testid="settings-device-summary"]')!
      expect(summary.textContent).not.toContain('新版本已就绪')
      expect(summary.getAttribute('aria-expanded')).toBe('false')
      expect(server.querySelectorAll('button')).toHaveLength(1)
      expect(server.querySelector('[data-testid="settings-device-menu-button"]')).toBeNull()
      await act(async () => { summary.click() })
      const expanded = document.getElementById(summary.getAttribute('aria-controls')!)!
      expect(expanded.querySelector('[data-testid="settings-device-menu-button"]')?.textContent).toBe('设备操作')
      expect(expanded.querySelector('details')).toBeNull()
      const details = expanded.querySelector('dl')!
      expect(details.textContent).toContain('咕咕 server 0.2.99')
      expect(server.textContent).toContain('新版本已就绪')
      expect(details.textContent).toContain('上次在线')
      expect(details.textContent).toContain('3 小时前')
      expect(details.textContent).toContain('alice@box:2222')
      const me = Array.from(rows).find((row) => row.dataset.deviceId === 'me')!
      expect(me.textContent).toContain('本机')
      expect(me.textContent).not.toContain('远程')
      // 打开本机的设备操作后可以改名，不能移除本机。
      await openMenu(0)
      expect(document.body.querySelector('[data-testid="settings-device-rename-button"]')).not.toBeNull()
      expect(document.body.querySelector('[data-testid="settings-device-remove-button"]')).toBeNull()
    } finally {
      delete (window as unknown as { electronAPI?: unknown }).electronAPI
    }
  })

  it('#6264 远程隧道的机器换成匹配版本没成:「更新失败」只在状态行说一次,展开后一颗「重试」按钮,点了经设备 RPC 请它再试,状态行先说「正在更新」', async () => {
    const value = store({
      devices: [
        device({
          device_id: 'srv', label: 'Linux 1', platform: 'linux',
          capabilities: { terminals: [], runtimes: [], app_version: '0.3.0', host_kind: 'server', remote_protocol: 1, server_update: { state: 'failed', version: '0.2.9' } },
        }),
      ],
    })
    await act(async () => {
      root.render(createElement(DevicesContext.Provider, { value }, createElement(DevicesSection)))
    })
    await flush()
    await expandDevice(container)
    const row = container.querySelector<HTMLElement>('[data-testid="settings-device-row"]')!
    const status = () => row.querySelector<HTMLElement>('[data-testid="settings-device-summary"] [role="status"]')!.textContent
    expect(status()).toContain('更新失败')
    // 同一件事只说一次:展开区不再写一遍红字,「需要更新」也不再进 Notices。
    expect(row.textContent!.split('更新失败').length - 1).toBe(1)
    expect(row.textContent).not.toContain('需要更新')
    // 不再挂一颗「更新中 / 有新版本」的标签。
    expect(container.querySelector('[data-testid="settings-device-update"]')).toBeNull()
    const retry = container.querySelector<HTMLElement>('[data-testid="settings-device-match-retry"]')!
    expect(retry.tagName).toBe('BUTTON')
    await act(async () => { retry.click() })
    await flush()
    expect(retryMatch).toHaveBeenCalledWith('srv')
    expect(status()).toContain('正在更新')
    expect(container.querySelector('[data-testid="settings-device-match-retry"]')).toBeNull()
  })

  it('起不来的那一版(boot-failed):失败行给「现在重启更新」(确认后走确认重启),❌ 给按了没用的「重试」', async () => {
    const value = store({
      devices: [
        device({
          device_id: 'srv', label: 'Linux 1', platform: 'linux',
          capabilities: { terminals: [], runtimes: [], app_version: '0.3.0', host_kind: 'server', server_confirmed_restart: true,
            server_update: { state: 'failed', version: '0.3.1', scope: 'account', reason: 'boot-failed' } },
        }),
      ],
    })
    await act(async () => {
      root.render(createElement(DevicesContext.Provider, { value }, createElement(DevicesSection)))
    })
    await flush()
    await expandDevice(container)
    expect(container.querySelector('[data-testid="settings-device-match-retry"]')).toBeNull()
    await act(async () => {
      container.querySelector<HTMLElement>('[data-testid="settings-device-match-restart-now"]')!.click()
    })
    expect(container.querySelector('[data-testid="settings-device-update-now-confirm"]')).not.toBeNull()
    expect(restartNow).not.toHaveBeenCalled()
    await act(async () => {
      container.querySelector<HTMLElement>('[data-testid="settings-device-update-now-yes"]')!.click()
    })
    await flush()
    expect(restartNow).toHaveBeenCalledWith('srv', '0.3.1', true)
    // 「正在重启」读那台机器自己报的「已接下、等结果」(它接下请求时随即发一拍心跳),❌ 页面记的点击。
    const accepted = { ...value.devices[0]!, capabilities: { ...value.devices[0]!.capabilities, server_update_outcome: { kind: 'waiting' as const, request: 42 } } }
    await act(async () => {
      root.render(createElement(DevicesContext.Provider, { value: { ...value, devices: [accepted] } }, createElement(DevicesSection)))
    })
    await flush()
    const status = container.querySelector<HTMLElement>('[data-testid="settings-device-summary"] [role="status"]')!
    expect(status.textContent).toContain('正在重启')
    expect(container.querySelector('[data-testid="settings-device-match-restart-now"]')).toBeNull()
  })

  it('经远程 SSH 连着的机器,新版本已就绪也不盖住磁盘不足', async () => {
    const invoke = vi.fn(async (channel: string) => (channel === 'server-ssh-machines:describe' ? [{ deviceId: 'srv', display: 'alice@box' }] : null))
    ;(window as unknown as { electronAPI: unknown }).electronAPI = { invoke, eventOn: () => () => undefined }
    // 连接这一侧先报过失败、再核对上版本 = 这台机器的 SSH 连接已经接通。
    applyUpgradeEvent({ deviceId: 'srv', phase: 'failed' })
    confirmSshServerVersion('srv')
    try {
      const value = (free: number) => store({ devices: [device({ device_id: 'srv', label: 'Linux 1', platform: 'linux', capabilities: { terminals: [], runtimes: [], app_version: '0.3.0', host_kind: 'server',
        server_disk: { free_bytes: free, total_bytes: 40e9 }, server_update: { state: 'ready', version: '0.3.1' } } })] })
      await act(async () => { root.render(createElement(DevicesContext.Provider, { value: value(420e6) }, createElement(DevicesSection))) })
      await flush()
      const row = container.querySelector<HTMLElement>('[data-device-id="srv"]')!
      expect(row.querySelector('[role="status"]')!.textContent).toBe('磁盘空间不足')
      await act(async () => { row.querySelector<HTMLElement>('[data-testid="settings-device-summary"]')!.click() })
      expect(row.querySelector('.gg-device-expanded')!.textContent).toContain('设备会等正在运行的智能体结束，再切换版本。')
      await act(async () => { root.render(createElement(DevicesContext.Provider, { value: value(20e9) }, createElement(DevicesSection))) })
      expect(row.querySelector('[role="status"]')!.textContent).not.toContain('磁盘空间不足')
    } finally {
      delete (window as unknown as { electronAPI?: unknown }).electronAPI
    }
  })

  it('#6264 连法只标在咕咕 server 上:SSH 装的「远程 SSH：地址」、只经云端的「远程隧道」;另一台咕咕桌面不标连法', async () => {
    const invoke = vi.fn(async (channel: string) => (channel === 'server-ssh-machines:describe' ? [{ deviceId: 'ssh-srv', display: 'alice@box' }] : null))
    ;(window as unknown as { electronAPI: unknown }).electronAPI = { invoke, eventOn: () => () => undefined }
    try {
      const server = (id: string) => device({ device_id: id, label: id, platform: 'linux', capabilities: { terminals: [], runtimes: [], host_kind: 'server' } })
      const otherSsh = server('other-ssh')
      otherSsh.capabilities.connect_via = 'ssh'
      const value = store({
        devices: [
          server('ssh-srv'),
          server('tunnel-srv'),
          otherSsh,
          device({ device_id: 'other-mac', label: 'Other Mac', platform: 'darwin', capabilities: { terminals: [], runtimes: [], host_kind: 'desktop' } }),
        ],
      })
      await act(async () => {
        root.render(createElement(DevicesContext.Provider, { value }, createElement(DevicesSection)))
      })
      await flush()
      const row = (id: string) => container.querySelector<HTMLElement>(`[data-testid="settings-device-row"][data-device-id="${id}"]`)!
      expect(row('ssh-srv').textContent).toContain('SSH')
      expect(row('ssh-srv').textContent).not.toContain('alice@box')
      await act(async () => { row('ssh-srv').querySelector<HTMLButtonElement>('[aria-expanded]')!.click() })
      expect(row('ssh-srv').querySelector('dl')?.textContent).toContain('alice@box')
      expect(row('ssh-srv').textContent).not.toContain('远程隧道')
      const otherSummary = row('other-ssh').querySelector<HTMLButtonElement>('[aria-expanded]')!
      expect(otherSummary.textContent).toContain('SSH')
      await act(async () => { otherSummary.click() })
      expect(row('other-ssh').textContent).toContain('咕咕云')
      expect(row('other-ssh').querySelector('[data-testid=device-recovery-primary]')).toBeNull()
      expect(row('tunnel-srv').textContent).toContain('远程隧道')
      expect(row('tunnel-srv').querySelectorAll('button')).toHaveLength(1)
      await expandDevice(row('tunnel-srv'))
      expect(otherSummary.getAttribute('aria-expanded')).toBe('false')
      expect(row('tunnel-srv').querySelector('dl')?.textContent).toContain('咕咕云')
      expect(row('other-mac').dataset.kind).toBe('desktop')
      expect(row('other-mac').textContent).not.toContain('远程')
      // 「是台什么机器」写成元信息里的一个词,❌ 只靠一枚带 aria-label 的图标(icon standing in for a label)。
      expect(row('other-mac').querySelector('[data-testid="settings-device-kind"]')?.textContent).toContain('电脑')
    } finally {
      delete (window as unknown as { electronAPI?: unknown }).electronAPI
    }
  })

  it('#6264 移除离线的 server:确认页说清会退出你的账号、别人不受影响、离线照样生效', async () => {
    const value = store({
      devices: [device({ device_id: 'srv', label: 'Linux 1', platform: 'linux', status: 'offline', is_online: false, capabilities: { terminals: [], runtimes: [], host_kind: 'server' } })],
    })
    await act(async () => {
      root.render(createElement(DevicesContext.Provider, { value }, createElement(DevicesSection)))
    })
    await openMenuItem('settings-device-remove-button')
    const dialog = document.body.querySelector('[data-testid="settings-device-remove-dialog"]') as HTMLElement
    expect(dialog.textContent).toContain('将在这台机器上退出你的账号')
    expect(dialog.textContent).toContain('下次联网时会退出你的账号')
  })

  it('#6264 只有本机 ⇒ 空状态说明添加机器带来什么;机器多了能搜', async () => {
    const only = store({ devices: [device({ device_id: 'me', is_current_device: true })] })
    await act(async () => {
      root.render(createElement(DevicesContext.Provider, { value: only }, createElement(DevicesSection)))
    })
    expect(container.querySelector('[data-testid="settings-devices-empty"]')?.textContent).toContain('让智能体在上面运行')
    expect(container.querySelector('[data-testid="settings-devices-search"]')).toBeNull()

    const many = store({
      devices: [
        device({ device_id: 'me', label: 'MacBook', is_current_device: true }),
        device({ device_id: 'gpu', label: 'Lab GPU' }),
        device({ device_id: 'nas', label: 'NAS' }),
      ],
    })
    await act(async () => {
      root.render(createElement(DevicesContext.Provider, { value: many }, createElement(DevicesSection)))
    })
    expect(container.querySelector('[data-testid="settings-devices-empty"]')).toBeNull()
    const input = container.querySelector<HTMLInputElement>('[data-testid="settings-devices-search"] input, input[data-testid="settings-devices-search"]')!
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(input, 'gpu')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const ids = Array.from(container.querySelectorAll<HTMLElement>('[data-testid="settings-device-row"]')).map((row) => row.dataset.deviceId)
    expect(ids).toEqual(['gpu'])
  })

  it('keeps an early uninstall inspection and blocks confirmation while another account is signed in', async () => {
    const channels = SERVER_SSH_MACHINES_CHANNELS
    const inspecting: ServerUninstallState = {
      runId: 'uninstall-early', deviceId: 'srv', target: 'owner@fixture', phase: 'inspecting',
      inspection: null, prompt: null, failure: null,
    }
    const start = Promise.withResolvers<ServerUninstallStartResponse>()
    let pushState: ((state: ServerUninstallState) => void) | undefined
    const invoke = vi.fn(async (channel: string, _arg?: unknown) => {
      if (channel === channels.describe) return [{ deviceId: 'srv', display: inspecting.target }]
      if (channel === channels.uninstallStart) return start.promise
      return null
    })
    const windowWithIpc = window as unknown as { electronAPI?: unknown }
    windowWithIpc.electronAPI = {
      invoke,
      eventOn: (channel: string, listener: (state: ServerUninstallState) => void) => {
        if (channel === channels.uninstallState) pushState = listener
        return () => undefined
      },
    }
    try {
      const value = store({
        devices: [device({ device_id: 'srv', capabilities: { terminals: [], runtimes: [], host_kind: 'server' } })],
      })
      await act(async () => {
        root.render(createElement(DevicesContext.Provider, { value }, createElement(DevicesSection)))
      })
      await flush()
      await openMenuItem('settings-device-uninstall-button')
      const inspection = {
        installed: true, supported: true, archiveReady: false, home: null, version: null,
        accounts: [{ email: 'owner@example.test', signedIn: true, you: true }],
      }
      await act(async () => {
        pushState!({
          ...inspecting, phase: 'confirm',
          inspection: { ...inspection, accounts: [...inspection.accounts, { email: 'other@example.test', signedIn: true, you: false }] },
        })
        start.resolve({ runId: inspecting.runId, state: inspecting })
      })
      const dialog = document.body.querySelector<HTMLElement>('[data-testid="settings-device-uninstall-dialog"]')!
      const confirm = buttonByText(dialog, '卸载')
      expect(confirm.disabled).toBe(true)
      await act(async () => { confirm.click() })
      expect(invoke).not.toHaveBeenCalledWith(channels.uninstallConfirm, inspecting.runId)
      await act(async () => { pushState!({ ...inspecting, phase: 'confirm', inspection }) })
      expect(buttonByText(dialog, '卸载').disabled).toBe(false)
      await act(async () => { buttonByText(dialog, '取消').click() })
      expect(invoke).toHaveBeenCalledWith(channels.uninstallCancel, inspecting.runId)
    } finally {
      delete windowWithIpc.electronAPI
    }
  })

  it('archives agents and remaining tasks with bounded concurrency before confirming uninstall', async () => {
    const confirming: ServerUninstallState = {
      runId: 'uninstall-1', deviceId: 'srv', target: 'alice@box', phase: 'confirm',
      inspection: {
        installed: true, supported: true, archiveReady: false, home: '/home/alice/.gugu-server', version: '1.0',
        accounts: [{ email: null, signedIn: true, you: true }],
      },
      prompt: null, failure: null,
    }
    let pushState: ((state: ServerUninstallState) => void) | undefined
    const invoke = vi.fn(async (channel: string, _arg?: unknown) => {
      if (channel === 'server-ssh-machines:describe') return [{ deviceId: 'srv', display: 'alice@box' }]
      if (channel === 'server-ssh-machines:uninstall-start') return { runId: confirming.runId, state: confirming }
      if (channel === 'server-ssh-machines:uninstall-confirm') return true
      return null
    })
    ;(window as unknown as { electronAPI: unknown }).electronAPI = {
      invoke,
      eventOn: (channel: string, callback: (state: ServerUninstallState) => void) => {
        if (channel === 'server-ssh-machines:uninstall-state') pushState = callback
        return () => undefined
      },
    }
    const agents = Array.from({ length: 8 }, (_, index) => ({ id: `agent-${index + 1}`, display_name: 'Research Agent', avatar: null }))
    let bound = agents
    let activeAgents = 0
    let failFirst = true
    const firstArchive = Promise.withResolvers<void>()
    const finishing = Promise.withResolvers<void>()
    archiveBoundAgent.mockReset().mockImplementation(async (id: string) => {
      activeAgents += 1
      try {
        await (failFirst ? firstArchive.promise : finishing.promise)
        if (id === 'agent-1' && failFirst) {
          failFirst = false
          throw new Error('Host did not respond')
        }
        bound = bound.filter(agent => agent.id !== id)
      } finally {
        activeAgents -= 1
      }
    })
    const sessions = Array.from({ length: 8 }, (_, index) => ({ id: `task-${index}`, projectId: 'project-1' }))
    const finishSessions = Promise.withResolvers<void>()
    hostSessions.getSessions.mockReset().mockResolvedValue(sessions)
    hostSessions.archiveSession.mockReset().mockImplementation(async () => {
      await finishSessions.promise
      return { archived: [], unreached: [] }
    })
    try {
      const value = store({
        devices: [device({ device_id: 'srv', label: 'Linux 1', capabilities: { terminals: [], runtimes: [], host_kind: 'server' } })],
        listBoundAgents: vi.fn(async () => bound),
      })
      await act(async () => {
        root.render(createElement(DevicesContext.Provider, { value }, createElement(DevicesSection)))
      })
      await flush()
      await openMenuItem('settings-device-uninstall-button')
      const dialog = document.body.querySelector<HTMLElement>('[data-testid="settings-device-uninstall-dialog"]')!
      expect(value.listBoundAgents).toHaveBeenCalledWith('srv')
      expect(dialog.textContent).toContain('还有 8 个智能体需要归档')
      expect(dialog.textContent).toContain('/home/alice/.gugu-server')
      expect(dialog.textContent).not.toContain('Research Agent')
      expect(dialog.querySelector('input[type="checkbox"]')).toBeNull()

      const confirms = () => invoke.mock.calls.filter(([channel]) => channel === 'server-ssh-machines:uninstall-confirm')
      await act(async () => { buttonByText(dialog, '卸载').click() })
      expect(activeAgents).toBe(6)
      expect(hostSessions.getSessions).not.toHaveBeenCalled()
      await act(async () => { firstArchive.resolve(); finishing.resolve() })
      expect(dialog.textContent).toContain('智能体归档未完成')
      expect(confirms()).toHaveLength(0)
      expect(bound.map(agent => agent.id)).toEqual(['agent-1'])
      await act(async () => { buttonByText(dialog, '卸载').click() })
      expect(archiveBoundAgent).toHaveBeenLastCalledWith('agent-1')
      expect(hostSessions.archiveSession).toHaveBeenCalledTimes(6)
      expect(confirms()).toHaveLength(0)
      await act(async () => { finishSessions.resolve() })
      expect(hostSessions.archiveSession).toHaveBeenCalledTimes(8)
      expect(hostSessions.archiveSession).toHaveBeenCalledWith('project-1', 'task-0', { removeSocialIdentity: true })
      expect(confirms()).toEqual([['server-ssh-machines:uninstall-confirm', confirming.runId]])
      expect(value.remove).not.toHaveBeenCalled()

      await act(async () => { pushState!({ ...confirming, phase: 'done' }) })
      expect(value.remove).not.toHaveBeenCalled()
      expect(dialog.textContent).toContain('已归档的智能体保留在原机')
    } finally {
      delete (window as unknown as { electronAPI?: unknown }).electronAPI
    }
  })
  it('resumes an already archived uninstall without opening an offline task host', async () => {
    const confirming: ServerUninstallState = {
      runId: 'resume-uninstall', deviceId: 'srv', target: 'alice@box', phase: 'confirm',
      inspection: {
        installed: true, supported: true, archiveReady: true, home: '/Users/alice/.gugu-server', version: '1.0',
        accounts: [{ email: null, signedIn: true, you: true }],
      },
      prompt: null, failure: null,
    }
    let pushState: ((state: ServerUninstallState) => void) | undefined
    const invoke = vi.fn(async (channel: string, _arg?: unknown) => {
      if (channel === 'server-ssh-machines:describe') return [{ deviceId: 'srv', display: 'alice@box' }]
      if (channel === 'server-ssh-machines:uninstall-start') return { runId: confirming.runId, state: confirming }
      if (channel === 'server-ssh-machines:uninstall-confirm') return true
      return null
    })
    ;(window as unknown as { electronAPI: unknown }).electronAPI = {
      invoke,
      eventOn: (channel: string, callback: (state: ServerUninstallState) => void) => {
        if (channel === 'server-ssh-machines:uninstall-state') pushState = callback
        return () => undefined
      },
    }
    hostSessions.getSessions.mockReset().mockRejectedValue(new Error('Task host is offline'))
    try {
      const value = store({
        devices: [device({ device_id: 'srv', label: 'Remote Mac', is_online: false, status: 'offline',
          capabilities: { terminals: [], runtimes: [], host_kind: 'server' } })],
      })
      await act(async () => {
        root.render(createElement(DevicesContext.Provider, { value }, createElement(DevicesSection)))
      })
      await flush()
      await openMenuItem('settings-device-uninstall-button')
      const dialog = document.body.querySelector<HTMLElement>('[data-testid="settings-device-uninstall-dialog"]')!
      await act(async () => { buttonByText(dialog, '卸载').click() })
      expect(invoke).toHaveBeenCalledWith('server-ssh-machines:uninstall-confirm', confirming.runId)
      expect(hostSessions.getSessions).not.toHaveBeenCalled()
      await act(async () => {
        pushState!({ ...confirming, phase: 'failed', failure: { reason: 'sshInterrupted', detail: 'ExperimentalWarning: SQLite' } })
      })
      expect(dialog.textContent).toContain('卸载完成前 SSH 连接已断开')
      expect(dialog.textContent).not.toContain('ExperimentalWarning')
    } finally {
      delete (window as unknown as { electronAPI?: unknown }).electronAPI
    }
  })
  it('#6264 在线的别的机器:菜单里有「重新连接」(侧栏机器名不再有菜单,这是它唯一的入口),点了交给任务页那一半', async () => {
    const reconnect = vi.fn()
    const w = window as unknown as Record<string, unknown>
    w.__GUGU_SESSIONPAGE_RECONNECT_DEVICE__ = reconnect
    try {
      const value = store({ devices: [device({ device_id: 'srv', label: 'Linux 1', capabilities: { terminals: [], runtimes: [], host_kind: 'server' } })] })
      await act(async () => {
        root.render(createElement(DevicesContext.Provider, { value }, createElement(DevicesSection)))
      })
      await flush()
      await openMenuItem('settings-device-reconnect')
      expect(reconnect).toHaveBeenCalledWith('srv')
    } finally {
      delete w.__GUGU_SESSIONPAGE_RECONNECT_DEVICE__
    }
  })

  it('#6264 离线的机器、或这个装配里没有任务页:不出「重新连接」', async () => {
    const value = store({ devices: [device({ device_id: 'srv', is_online: false, status: 'offline' })] })
    await act(async () => {
      root.render(createElement(DevicesContext.Provider, { value }, createElement(DevicesSection)))
    })
    await flush()
    await openMenu(0)
    expect(document.body.querySelector('[data-testid="settings-device-reconnect"]')).toBeNull()
  })
})
