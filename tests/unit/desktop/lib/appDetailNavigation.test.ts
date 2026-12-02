import { beforeEach, expect, it, vi } from 'vitest'
import type { AppsLocation } from '@renderer/features/apps/apps-location'
const state = vi.hoisted(() => {
  // Where the Apps page was last: the market tab, with the Installed page open.
  const here: AppsLocation = { tab: 'market', installed: {} }
  return {
    owner: 'owner', devices: [{ device_id: 'here', is_current_device: true }, { device_id: 'other', is_current_device: false }],
    known: true, inApps: false, variants: vi.fn(), navigate: vi.fn(), reveal: vi.fn(), rpcOn: vi.fn(),
    here,
  }
})
vi.mock('@/store/devicesCache', () => ({ cachedDevicesAccount: () => state.owner, readCachedDevices: () => state.devices }))
vi.mock('@/hooks/useSessionpageReveal', () => ({ revealSessionpage: state.reveal }))
vi.mock('@renderer/lib/ipc', () => ({ rpcOn: state.rpcOn }))
vi.mock('@renderer/lib/stores/app-state', () => ({ appState: { navigation: {
  navigate: state.navigate,
  get currentViewId() { return state.inApps ? 'apps' : undefined },
  viewParamsStore: { apps: { get location() { return state.here } } },
} } }))
// Modules app-state's construction loads read the singleton through app-state-ref: route it to the stand-in above.
vi.mock('@renderer/lib/stores/app-state-ref', async () => ({ appState: (await import('@renderer/lib/stores/app-state')).appState, bindAppState: () => {} }))
vi.mock('@renderer/features/remote-hosts/device-scope-store', () => ({ LOCAL_DEVICE_SCOPE: 'local' }))
vi.mock('@renderer/features/remote-hosts/remote-hosts-store', () => ({ remoteHostsStore: { device: () => state.known ? {} : null } }))
const { openAppDetailLink } = await import('../../../../apps/desktop/src/session/renderer/features/apps/app-detail-link')
const target = { kind: 'app-detail' as const, extensionId: 'kanban', deviceId: 'other', variant: 'mine' }
beforeEach(() => {
  vi.clearAllMocks(); state.owner = 'owner'; state.known = true
  state.inApps = false
  state.here = { tab: 'market', installed: {} }
  state.variants.mockResolvedValue({ success: true, data: { variants: [{ name: 'mine' }] } })
  state.rpcOn.mockReturnValue({ extensions: { variants: state.variants } })
})
it('opens the named device detail without switching its variant', async () => {
  await openAppDetailLink(target, 'owner')
  expect(state.rpcOn).toHaveBeenCalledWith('other')
  expect(state.variants).toHaveBeenCalledWith('kanban')
  // The page goes from where it was, Installed left (a step; back reopens it), on that device, with the variant to show.
  expect(state.navigate).toHaveBeenCalledWith('apps', { location: { tab: 'market', installed: undefined, deviceId: 'other', detail: { extensionId: 'kanban', variant: 'mine' } } })
})
it('uses local RPC only when the registered target really is this device', async () => {
  await openAppDetailLink({ ...target, deviceId: 'here' }, 'owner')
  expect(state.rpcOn).toHaveBeenCalledWith(null)
  expect(state.navigate).toHaveBeenCalledWith('apps', { location: expect.objectContaining({ deviceId: undefined, detail: { extensionId: 'kanban', variant: 'mine' } }) })
})
it.each(['unknown', 'foreign-account', 'unavailable', 'missing-variant'])('refuses %s without opening a local namesake', async (caseName) => {
  if (caseName === 'foreign-account') state.owner = 'other-account'
  if (caseName === 'unavailable') state.known = false
  if (caseName === 'missing-variant') state.variants.mockResolvedValue({ success: true, data: { variants: [] } })
  await expect(openAppDetailLink({ ...target, ...(caseName === 'unknown' ? { deviceId: 'missing' } : {}) }, 'owner')).rejects.toThrow()
  expect(state.navigate).not.toHaveBeenCalled()
})
it('does not navigate after the caller changes while the device answers', async () => {
  await openAppDetailLink(target, 'owner', () => false)
  expect(state.navigate).not.toHaveBeenCalled()
})

it('opens the named device market detail even when that App is not installed (L11)', async () => {
  state.variants.mockResolvedValue({ success: false, error: 'App kanban is not installed' })
  await openAppDetailLink({ kind: 'app-detail', extensionId: 'kanban', deviceId: 'other' }, 'owner')
  expect(state.navigate).toHaveBeenCalledWith('apps', { location: expect.objectContaining({ deviceId: 'other', detail: { extensionId: 'kanban' } }) })
})

it('keeps the active installed inventory when the linked App is on that device', async () => {
  state.inApps = true
  state.here = { tab: 'market', installed: { deviceId: 'other', scroll: 140 } }
  await openAppDetailLink({ ...target, fromApp: true }, 'owner')
  expect(state.navigate).toHaveBeenCalledExactlyOnceWith('apps', {
    location: {
      ...state.here, deviceId: 'other',
      detail: { extensionId: 'kanban', variant: 'mine', fromApp: true },
    },
  })
})

it('opens an agent link over the Apps page and in the back stack from the installed inventory', async () => {
  state.inApps = true
  const agent = { kind: 'agent-app-detail', agentId: 'example', deviceId: 'here' } as const
  state.here = { tab: 'agents' }
  await openAppDetailLink(agent, 'owner')
  expect(state.navigate).toHaveBeenLastCalledWith('apps', {
    location: { tab: 'agents', installed: undefined },
    agentDetail: { ...agent, deviceId: undefined },
    agentDetailFrom: 'apps',
  })

  state.here = { tab: 'agents', installed: {} }
  await openAppDetailLink(agent, 'owner')
  expect(state.navigate).toHaveBeenLastCalledWith('apps', {
    location: { tab: 'agents', installed: undefined },
    agentDetail: { ...agent, deviceId: undefined },
  })
  expect(state.rpcOn).not.toHaveBeenCalled()
})
