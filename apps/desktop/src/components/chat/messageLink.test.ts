// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'

// @@@link-menu: a group message's path goes to this computer's Finder only when every task of its agent is known to be
// here. Until every machine's list is read, one of them may hold another task of the agent: nothing is local yet.
const directory = vi.hoisted(() => ({ devices: [] as Array<Record<string, unknown>>, live: {} as Record<string, unknown>, rows: [] as Array<{ deviceId: string; session: { agent: { userId: string } } }> }))
vi.mock('@renderer/lib/remote-sessions/session-directory', () => ({
  directoryDevices: () => directory.devices,
  liveDeviceSessions: () => directory.live,
  allDirectoryRows: () => directory.rows,
  deviceSessionsOf: (device: { device_id: string }) => directory.live[device.device_id] ?? { loading: true, error: null },
}))
vi.mock('@/platform', async original => {
  const actual = await original<typeof import('@/platform')>()
  return { ...actual, platform: { ...actual.platform, kind: 'electron' } }
})
const { openPath, notify } = vi.hoisted(() => ({ openPath: vi.fn(), notify: vi.fn() }))
vi.mock('@renderer/lib/ipc', () => ({ rpc: { app: { openPath, showItemInFolder: vi.fn() } } }))
vi.mock('@/lib/notices', () => ({ notify }))

const { senderFilePlace } = await import('./messageLink')
const { openPathWithFailureToast } = await import('@renderer/lib/local-file-actions')

afterEach(() => { directory.devices = []; directory.live = {}; directory.rows = []; vi.clearAllMocks() })

const agent = 'agent-of-mine'
const task = (deviceId: string) => ({ deviceId, session: { agent: { userId: agent } } })

it("is local only when every machine's list is read and every task of the agent is here", () => {
  directory.devices = [{ device_id: 'here', is_current_device: true }, { device_id: 'other', is_current_device: false }]
  directory.rows = [task('here')]
  directory.live = { here: { loading: false, error: null }, other: { loading: true, error: null } }
  expect(senderFilePlace(agent)?.local).toBe(false)

  directory.live = { here: { loading: false, error: null }, other: { loading: false, error: null } }
  expect(senderFilePlace(agent)?.local).toBe(true)

  directory.rows = [task('here'), task('other')]
  expect(senderFilePlace(agent)?.local).toBe(false)
})

it('says so when the default app cannot be asked at all (a rejected call)', async () => {
  openPath.mockRejectedValueOnce(new Error('bridge gone'))
  await openPathWithFailureToast('/Users/me/clip.mp4')
  expect(notify).toHaveBeenCalledTimes(1)
  expect(notify.mock.calls[0]![0]).toMatchObject({ tier: 'error' })
})
