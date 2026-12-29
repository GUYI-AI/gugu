// @vitest-environment jsdom
// 161 10-15: a market App on the phone says where it came from, and when the market has a newer version for this phone the
// row offers 「更新到 vX」 — installed the one way (phoneApps.installFromMarket), asked only when it asks for more. Without
// it an App's fixes never reach the phone. The phone's App store is played here; its install is measured in phoneApps76.
import { act, createElement, Fragment, useState } from 'react'
import type { Device } from '@gugu/core/shared/types/chat'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createReactHarness } from '../../../support/testHarness'

const NOTHING_NEWER = { success: true, data: { checkedAt: '', updates: {}, yanked: {}, deprecated: {} } }
const phone = vi.hoisted(() => ({
  ready: vi.fn(async () => undefined),
  reload: vi.fn(async () => { tell() }),
  marketUpdates: vi.fn(async (): Promise<unknown> => ({ success: true, data: { checkedAt: '', updates: {}, yanked: {}, deprecated: {} } })),
  installFromMarket: vi.fn(async (): Promise<unknown> => ({ success: true, data: { installed: true, outcome: 'confirmed', id: 'notes', name: 'Notes', version: '1.1.0' } })),
  uninstall: vi.fn(async () => ({ success: true, data: null })),
  // The shell's switch: phoneApps keeps the list and tells the store (tell → applyList); played here on the store below.
  setEnabled: vi.fn(async (_id: string, _enabled: boolean): Promise<unknown> => ({ success: true, data: null })),
  setAutoUpdate: vi.fn(async (_id: string, _on: boolean): Promise<unknown> => ({ success: true, data: null })),
  originOf: (id: string) => (id === 'notes' ? 'market' : 'attachment'),
  // The index in hand (market-snapshot.ts): the page asks the download site once it opens; `heard` is who listens.
  market: {
    heard: [] as ((refreshed: { outcome: string; fetchedAt: string | null }) => void)[],
    refresh: vi.fn(async () => ({ outcome: 'unchanged', fetchedAt: '2026-10-16T01:00:00.000Z' })),
    history: vi.fn(async (): Promise<unknown> => []),
    onRefreshed(listener: (refreshed: { outcome: string; fetchedAt: string | null }) => void) {
      phone.market.heard.push(listener)
      return () => {
        phone.market.heard = phone.market.heard.filter((other) => other !== listener)
      }
    },
  },
}))
vi.mock('../../../../apps/desktop/src/components/appSlot/phoneApps', () => ({ phoneApps: phone, PHONE_CAPABILITIES: [] }))
const { followLink } = vi.hoisted(() => ({ followLink: vi.fn(() => true) }))
vi.mock('../../../../apps/desktop/src/lib/guguLinks', () => ({ followLink }))
const { AppsSection } = await import('../../../../apps/desktop/src/components/settings/AppsSection')
const { useOfferedVersions } = await import('../../../../apps/desktop/src/components/settings/phoneMarketPage')
const { followRendererSession, queryClient } = await import('../../../../apps/desktop/src/lib/replica')
const { notifyManager } = await import('@tanstack/react-query')
const { PhoneAppManage } = await import('../../../../apps/desktop/src/components/settings/PhoneAppManage')
const { marketUpdates, installedApps, useInstalledApps } = await import('../../../../apps/desktop/src/session/renderer/features/apps/installed-apps')
const { definePhoneStore } = await import('../../../../apps/desktop/src/session/renderer/features/apps/apps-api')
const { createRemoteAppsHost } = await import('../../../../apps/desktop/src/session/renderer/features/apps/apps-host')

// What is installed on this phone, as the phone's App store keeps it (phoneApps.ts `listed`), told to the replica on a change.
const app = (id: string, name: string) => ({ id, name, version: '1.0.0', apiVersion: 4, defaultLocale: 'en', entry: 'index.html', contributes: { tabs: [{ name: 'main', title: name }] } })
const store = {
  manifests: [app('notes', 'Notes'), app('vote', 'Vote')],
  origins: { notes: 'market', vote: 'attachment' } as Record<string, string>,
  disabled: [] as string[],
  autoUpdateOff: [] as string[],
  unreadable: null as string | null,
}
const listed = () => ({
  extensions: store.manifests.map((manifest) => ({ ...manifest })), invalid: [], icons: {}, appIcons: {}, dock: [], hiddenTabs: {},
  disabled: [...store.disabled], autoUpdateOff: [...store.autoUpdateOff], quit: [], disclosure: {}, origins: { ...store.origins }, openWith: {},
  publishers: { notes: { id: 'gugu' }, vote: { id: 'alice', name: 'Alice' } }, unreadable: store.unreadable,
}) as never
definePhoneStore({
  list: async () => { await phone.ready(); return listed() },
  marketUpdates: async () => {
    const result = (await phone.marketUpdates()) as { success: boolean; data?: never; error?: string }
    if (!result.success) throw new Error(result.error)
    return result.data!
  },
})
/** phoneApps' `tell` as played here: the list told to the replica, and the market asked again when a version changed (that
 * the store itself asks on a version change is measured on the real store, phoneApps76). */
const tell = (versionChanged = false) => {
  installedApps.set(['phone'], listed())
  if (versionChanged) void marketUpdates.refresh('phone')
}

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => {
  followRendererSession('SIGNED_IN', 'me')
  // What the market says is a replica: each case starts without an answer, delivered in the act() that brought it.
  notifyManager.setScheduler((callback) => { callback() })
  queryClient.clear()
  harness = createReactHarness()
  followLink.mockClear()
  // Nothing newer unless a case says so (an answer set in one case is not left for the next).
  phone.marketUpdates.mockReset().mockResolvedValue(NOTHING_NEWER)
  phone.installFromMarket.mockClear()
  phone.market.refresh.mockClear()
  phone.market.heard = []
  phone.setEnabled.mockReset().mockImplementation(async (id: string, enabled: boolean) => {
    store.disabled = enabled ? store.disabled.filter((one) => one !== id) : [...store.disabled, id]
    tell()
    return { success: true, data: null }
  })
  store.disabled = []
  store.autoUpdateOff = []
  phone.installFromMarket.mockClear()
  phone.setAutoUpdate.mockReset().mockImplementation(async (id: string, on: boolean) => {
    store.autoUpdateOff = on ? store.autoUpdateOff.filter((one) => one !== id) : [...store.autoUpdateOff, id]
    tell()
    return { success: true, data: null }
  })
  phone.market.history.mockReset().mockResolvedValue([])
})
afterEach(() => harness.cleanup())

const row = (id: string) => harness.container.querySelector<HTMLElement>(`[data-app-id="${id}"]`)
const page = (selector: string) => harness.container.ownerDocument.querySelector<HTMLElement>(selector)
/** The section as the phone's App page holds it: the list, and an App's settings page over it. */
function Apps() {
  const offered = useOfferedVersions()
  const installed = useInstalledApps('phone')
  const [manage, setManage] = useState<string | null>(null)
  return createElement(Fragment, null,
    installed.state === 'value' ? createElement(AppsSection, { installed: installed.value, offered, onManage: setManage }) : null,
    manage ? createElement(PhoneAppManage, { extensionId: manage, updateVersion: offered.state === 'value' ? offered.value.offered[manage] : undefined, gone: offered.state === 'value' && offered.value.gone.includes(manage), onClose: () => setManage(null), onViewInMarket: () => setManage(null) }) : null)
}
const open = async (id: string) => {
  await act(async () => { row(id)!.click() })
  await until(`${id}'s settings page`, () => page('[data-testid="app-manage-page"]') !== null)
}
/** React and the pending answers flushed until `fact` holds — a bounded number of turns, never a clock; red names the step. */
async function until(step: string, fact: () => boolean) {
  for (let turn = 0; turn < 50 && !fact(); turn++) await act(async () => { await Promise.resolve() })
  if (!fact()) throw new Error(`[awaiting-fact] ${step}: still not so after 50 turns of React and the pending answers`)
}
/** The market's answer for this render has come and been drawn: what the rows say about updates is final. */
async function marketAnswered(calls: number) {
  await until(`the market was asked ${calls} time(s)`, () => phone.marketUpdates.mock.calls.length >= calls)
  await act(async () => { await phone.marketUpdates.mock.results[calls - 1]!.value })
}

describe('「App」 on the phone: a row is a name and how it stands', () => {
  it('a market App with a newer version says so on its row; its settings page installs that version the one way', async () => {
    phone.marketUpdates.mockResolvedValue({ success: true, data: { checkedAt: '', updates: { notes: { version: '1.1.0', releaseNotes: '' } }, yanked: {}, deprecated: {} } })
    await harness.render(createElement(Apps))
    await until('notes offers its update', () => row('notes')?.textContent?.includes('1.1.0') === true)
    expect(row('vote')?.textContent).toContain('版本 1.0.0，来自 Alice')
    expect(row('notes')?.querySelector('button')).toBeNull()
    await open('notes')
    await act(async () => { page('[data-testid="app-manage-notice"] .xp-link')!.click() })
    await until('the update installed from the market', () => phone.installFromMarket.mock.calls.length === 1)
    expect(phone.installFromMarket).toHaveBeenCalledWith({ ref: { extensionId: 'notes', version: '1.1.0' } })
  })

  // owner 10-16「本地有缓存啊」: what it says comes from the index in hand at once; the download site is asked behind it.
  it('opened: asks the download site once; an index that came back changed is read again, and leaving stops listening', async () => {
    await harness.render(createElement(Apps))
    await marketAnswered(1)
    expect(phone.market.refresh).toHaveBeenCalledTimes(1)
    expect(row('notes')?.textContent).toContain('版本 1.0.0，来自咕咕市场')
    phone.marketUpdates.mockResolvedValue({ success: true, data: { checkedAt: '', updates: { notes: { version: '1.1.0', releaseNotes: '' } }, yanked: {}, deprecated: {} } })
    await act(async () => { for (const listener of phone.market.heard) listener({ outcome: 'unchanged', fetchedAt: '2026-10-16T01:00:00.000Z' }) })
    expect(phone.marketUpdates).toHaveBeenCalledTimes(1)
    await act(async () => { for (const listener of phone.market.heard) listener({ outcome: 'changed', fetchedAt: '2026-10-16T01:01:00.000Z' }) })
    await until('notes says the update the new index brought', () => row('notes')?.textContent?.includes('1.1.0') === true)
    await harness.render(null)
    expect(phone.market.heard).toHaveLength(0)
  })

  // owner 10-19: an App updated by itself while the page is open.
  it('the installed version changing reads the market again: the row no longer offers the version it now has', async () => {
    phone.marketUpdates.mockResolvedValue({ success: true, data: { checkedAt: '', updates: { notes: { version: '1.1.0', releaseNotes: '' } }, yanked: {}, deprecated: {} } })
    await harness.render(createElement(Apps))
    await until('notes offers its update', () => row('notes')?.textContent?.includes('1.1.0') === true)
    phone.marketUpdates.mockResolvedValue(NOTHING_NEWER)
    try {
      await act(async () => { store.manifests[0]!.version = '1.1.0'; tell(true) })
      await until('the offer is gone', () => row('notes')?.textContent?.includes('更新到') === false)
      expect(row('notes')?.textContent).toContain('版本 1.1.0')
      expect(phone.marketUpdates.mock.calls.length).toBeGreaterThanOrEqual(2)
    } finally { store.manifests[0]!.version = '1.0.0' }
  })
})

describe('「App」 on the phone: a market answer read before whose read again fails', () => {
  it('keeps 「更新到 vX」 and says the failure with a retry (❌ the old offer drawn as current)', async () => {
    phone.marketUpdates.mockResolvedValue({ success: true, data: { checkedAt: '', updates: { notes: { version: '1.1.0', releaseNotes: '' } }, yanked: {}, deprecated: {} } })
    await harness.render(createElement(Apps))
    await until('notes offers its update', () => row('notes')?.textContent?.includes('1.1.0') === true)
    expect(harness.container.querySelector('[data-refresh-failed]')).toBeNull()
    phone.marketUpdates.mockResolvedValue({ success: false, error: 'market unreachable' })
    await act(async () => { await marketUpdates.refresh('phone').catch(() => undefined) })
    await until('the failed read again is said', () => harness.container.querySelector('[data-refresh-failed]') !== null)
    expect(row('notes')?.textContent).toContain('1.1.0')
  })
})

describe('「App」 on the phone: an App’s settings page', () => {
  const toggleEnabled = async () => { await act(async () => { (page('[data-testid="app-manage-switch"]') ?? page('[data-testid="app-manage-action"]'))!.click() }) }

  it('its switch asks phoneApps, the row says it is off; off is not gone; turned on again, the same way back', async () => {
    await harness.render(createElement(Apps))
    await marketAnswered(1)
    await open('vote')
    await toggleEnabled()
    await until('vote was switched off', () => store.disabled.includes('vote'))
    expect(phone.setEnabled).toHaveBeenLastCalledWith('vote', false)
    expect(row('vote')?.textContent).toContain('版本 1.0.0，来自 Alice，未启用')
    expect(page('[data-testid="app-manage-uninstall-action"]')).not.toBeNull()
    await toggleEnabled()
    await until('vote was switched on', () => !store.disabled.includes('vote'))
    expect(phone.setEnabled).toHaveBeenLastCalledWith('vote', true)
  })

  it('a switch the phone refuses says so, and it stays as it was', async () => {
    phone.setEnabled.mockResolvedValueOnce({ success: false, error: '"vote" is not installed' })
    await harness.render(createElement(Apps))
    await marketAnswered(1)
    await open('vote')
    await toggleEnabled()
    await until('the refusal is said', () => page('[data-testid="settings-apps-failed"]') !== null)
    expect(page('[data-testid="settings-apps-failed"]')?.textContent).toContain('"vote" is not installed')
    expect(store.disabled).toEqual([])
  })

  // The App's page is a full screen of its own, under the settings page: left up, 「打开」 changed nothing on screen.
  it('「打开」 asks the common opener for its own page and closes the settings page; switched off it switches on instead', async () => {
    await harness.render(createElement(Apps))
    await marketAnswered(1)
    await open('notes')
    followLink.mockReturnValueOnce(false)
    await act(async () => { page('[data-testid="app-manage-action"]')!.click() })
    expect(page('[data-testid="app-manage-action"]')).not.toBeNull()
    followLink.mockClear()
    await act(async () => { page('[data-testid="app-manage-action"]')!.click() })
    expect(followLink).toHaveBeenCalledExactlyOnceWith({ kind: 'app', extensionId: 'notes', tab: 'main', path: '', query: {}, place: null })
    await until('the settings page closed', () => page('[data-testid="app-manage-action"]') === null)
    store.disabled = ['notes']
    await act(async () => { tell() })
    await open('notes')
    await act(async () => { page('[data-testid="app-manage-action"]')!.click() })
    expect(phone.setEnabled).toHaveBeenLastCalledWith('notes', true)
    expect(page('[data-testid="app-manage-action"]')).not.toBeNull()
  })

  it('closes the manage layer only when a successful inventory omits its App', async () => {
    try {
      await harness.render(createElement(Apps))
      await marketAnswered(1)
      await open('notes')
      const saved = store.manifests
      try {
        store.manifests = saved.filter(manifest => manifest.id !== 'notes')
        await act(async () => tell())
        expect(page('[data-testid="phone-app-manage-missing"]')).toBeNull()
        store.manifests = saved
        await act(async () => tell())
        expect(page('[data-testid="app-manage-page"]')).toBeNull()
      } finally { store.manifests = saved }
    } finally { await act(async () => tell()) }
  })

  it('an unreadable inventory does not close the App manager and can be retried', async () => {
    await harness.render(createElement(Apps))
    await marketAnswered(1)
    await open('notes')
    const saved = store.manifests
    try {
      store.manifests = []
      store.unreadable = 'SYNTHETIC_INVENTORY_DIAGNOSTIC'
      await act(async () => tell())
      const notice = page('[data-testid="phone-app-manage-missing"]')
      expect(notice?.textContent).toContain('读取已安装的应用失败')
      expect(notice?.textContent).not.toContain(store.unreadable)
      store.manifests = saved
      store.unreadable = null
      await act(async () => { Array.from(notice!.querySelectorAll('button')).find(button => button.textContent === '重试')!.click() })
      await until("notes' settings return after retry", () => page('[data-testid="app-manage-page"]') !== null)
    } finally {
      store.manifests = saved
      store.unreadable = null
      await act(async () => tell())
    }
  })

  it('retains the selected App if an inventory refresh rejects, then retries the same read', async () => {
    await harness.render(createElement(Apps))
    await marketAnswered(1)
    await open('notes')
    phone.ready.mockRejectedValueOnce(new Error('SYNTHETIC_REPLICA_DIAGNOSTIC'))
    await act(async () => { await installedApps.refresh('phone').catch(() => undefined) })
    const notice = page('[data-testid="phone-app-manage-missing"]')
    expect(notice?.textContent).toContain('读取已安装的应用失败')
    expect(notice?.textContent).not.toContain('SYNTHETIC_REPLICA_DIAGNOSTIC')
    await act(async () => { Array.from(notice!.querySelectorAll('button')).find(button => button.textContent === '重试')!.click() })
    await until("notes' settings return after retry", () => page('[data-testid="app-manage-page"]') !== null)
  })

  it('one gugu ships has no switch and no uninstall: its link opens the page, and pressing nothing can only fail', async () => {
    const origins = store.origins
    origins.vote = 'preinstalled'
    tell()
    try {
      await harness.render(createElement(PhoneAppManage, { extensionId: 'vote', gone: false, onClose: () => undefined, onViewInMarket: () => undefined }))
      await until('its settings page', () => page('[data-testid="app-manage-page"]') !== null)
      expect(page('[data-testid="app-manage-switch"]')).toBeNull()
      expect(page('[data-testid="app-manage-uninstall"]')).toBeNull()
      expect(page('[data-testid="app-manage-version"]')).toBeNull()
      expect(page('[data-testid="app-manage-origin"]')?.textContent).toContain('咕咕自带')
    } finally {
      origins.vote = 'attachment'
    }
  })

  it('it has no agents or per-permission take-back on the phone', async () => {
    await harness.render(createElement(Apps))
    await marketAnswered(1)
    await open('notes')
    expect(page('[data-testid="app-manage-agents"]')?.querySelector('[data-testid="given"]') ?? null).toBeNull()
    expect(page('[data-testid="app-manage-permissions"]')?.querySelector('button')).toBeNull()
    expect(page('[data-testid="app-manage-data"]')).toBeNull()
    expect(page('[data-testid="app-manage-pages"]')?.querySelector('[role="switch"]') ?? null).toBeNull()
  })

  it('uninstalling says what goes, asks once, and returns to the list', async () => {
    await harness.render(createElement(Apps))
    await marketAnswered(1)
    await open('notes')
    await act(async () => { page('[data-testid="app-manage-uninstall-action"]')!.click() })
    await act(async () => { page('[data-testid="settings-apps-uninstall-confirm"]')!.click() })
    await until('uninstalled', () => phone.uninstall.mock.calls.length === 1)
    await until('back on the list', () => page('[data-testid="app-manage-page"]') === null)
  })

  it('a rejected phone uninstall reports the failure and returns to the App settings', async () => {
    phone.uninstall.mockRejectedValueOnce(new Error('Cannot remove Notes'))
    await harness.render(createElement(Apps))
    await marketAnswered(1)
    await open('notes')
    await act(async () => { page('[data-testid="app-manage-uninstall-action"]')!.click() })
    await act(async () => { page('[data-testid="settings-apps-uninstall-confirm"]')!.click() })
    expect(page('[data-testid="settings-apps-uninstall-sheet"]')).toBeNull()
    expect(page('[data-testid="app-manage-page"]')).not.toBeNull()
    expect(page('[data-testid="settings-apps-failed"]')?.textContent).toContain('Cannot remove Notes')
  })

  it('an uninstall on another device keeps the grants when this phone still has the App', async () => {
    const device: Device = {
      device_id: 'other-desktop', label: 'Other desktop', hostname: 'desktop',
      platform: 'macos', status: 'online', is_online: true, last_seen_at: '',
      capabilities: { terminals: [], runtimes: [] },
    }
    const host = createRemoteAppsHost(device.device_id, async () => null, () => () => undefined)
    const uninstall = vi.fn<typeof host.api.uninstall>().mockRejectedValue(new Error('Remote uninstall refused'))
    const onClose = vi.fn()
    installedApps.set(['phone'], listed())
    installedApps.set([host.key], listed())
    await harness.render(createElement(PhoneAppManage, {
      extensionId: 'notes', gone: false, onClose, remote: {
        host: { ...host, api: { ...host.api, uninstall } }, device, devices: [device],
      },
    }))
    await until('remote app management', () => page('[data-testid="app-manage-page"]') !== null)
    await act(async () => { page('[data-testid="app-manage-uninstall-action"]')!.click() })
    await act(async () => { page('[data-testid="settings-apps-uninstall-confirm"]')!.click() })
    expect(uninstall).toHaveBeenCalledExactlyOnceWith({ extensionId: 'notes', lastAnywhere: false })
    expect(page('[data-testid="settings-apps-failed"]')?.textContent).toContain('Remote uninstall refused')
    expect(onClose).not.toHaveBeenCalled()
  })
})

// owner 10-19: a market App's versions — its 「自动更新」 switch and every version, any of which installs.
describe('「App」 on the phone: a market App’s versions and its 「自动更新」', () => {
  const versionRow = (version: string) => page(`[data-testid="app-history-notes-${version}"]`)
  const history = [
    { version: '1.2.0', publishedAt: '2026-10-18T00:00:00Z', releaseNotes: 'Needs more', apiVersion: 4, minAppVersion: '9.0.0', yanked: null, compat: { reason: 'needs-newer-app', gate: 'semver', minAppVersion: '9.0.0' } },
    { version: '1.1.0', publishedAt: '2026-10-17T00:00:00Z', releaseNotes: '- Faster', apiVersion: 4, minAppVersion: '0.1.0', yanked: null, compat: null },
    { version: '1.0.0', publishedAt: '2026-10-16T00:00:00Z', releaseNotes: 'First', apiVersion: 4, minAppVersion: '0.1.0', yanked: null, compat: null },
    { version: '0.9.0', publishedAt: '2026-10-15T00:00:00Z', releaseNotes: 'Old', apiVersion: 4, minAppVersion: '0.1.0', yanked: { reason: 'broken' }, compat: null },
  ]

  it('only a market App has version history; it lists every version, the rest installable or saying why not', async () => {
    phone.market.history.mockResolvedValue(history)
    await harness.render(createElement(Apps))
    await marketAnswered(1)
    await open('vote')
    expect(page('[data-testid="app-manage-history"]')).toBeNull()
    await act(async () => { page('[data-testid="app-manage-back"]')!.click() })
    await open('notes')
    await act(async () => { page('[data-testid="app-manage-history"] button')!.click() })
    await until('the versions are drawn', () => versionRow('1.1.0') !== null)
    expect(phone.market.history).toHaveBeenCalledWith('notes')
    expect(versionRow('1.2.0')?.querySelector('button.xp-link')).toBeNull()
    expect(versionRow('1.0.0')?.querySelector('.xp-state')).not.toBeNull()
    expect(versionRow('0.9.0')?.querySelector('button.xp-link')).toBeNull()
    await act(async () => { versionRow('1.1.0')!.querySelector<HTMLElement>('button.xp-link')!.click() })
    await until('that version was installed', () => phone.installFromMarket.mock.calls.length === 1)
    expect(phone.installFromMarket).toHaveBeenCalledWith({ ref: { extensionId: 'notes', version: '1.1.0' } })
  })

  it('「自动更新」 says what an older version does; turned off, phoneApps is asked and it says it is pinned', async () => {
    await harness.render(createElement(Apps))
    await marketAnswered(1)
    await open('notes')
    const row = () => page('[data-testid="app-manage-auto-update"]')
    expect(row()?.textContent).toContain('安装旧版本后，此应用的自动更新将关闭')
    await act(async () => { row()!.querySelector<HTMLElement>('[role="switch"]')!.click() })
    await until('switched off', () => store.autoUpdateOff.includes('notes'))
    expect(phone.setAutoUpdate).toHaveBeenLastCalledWith('notes', false)
    await until('it says it is pinned', () => row()?.textContent?.includes('已固定在 v1.0.0') === true)
  })
})
