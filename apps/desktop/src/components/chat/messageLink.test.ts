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
const { openPath, openIn, notify } = vi.hoisted(() => ({ openPath: vi.fn(), openIn: vi.fn(), notify: vi.fn() }))
vi.mock('@renderer/lib/ipc', () => ({ rpc: { app: { openPath, openIn, showItemInFolder: vi.fn() } } }))
vi.mock('@/lib/notices', () => ({ notify }))
vi.mock('@renderer/lib/machine-paths', () => ({ homeDirectory: { name: 'homeDirectory', key: () => null, peekValue: () => '/Users/me' } }))

const { messageLinkActions, placedFile, senderFilePlace } = await import('./messageLink')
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

// Each action has the main process's own bound: Finder only inside home; the default app inside home or the task's working copy.
it('offers the default app, not Finder, for a file in a working copy outside home', () => {
  const place = { local: true, root: '/Volumes/Work/project', workspace: { projectId: 'project-here', workspaceId: 'workspace-here' } }
  expect(placedFile(place, 'src/a.txt')).toEqual({ path: '/Volumes/Work/project/src/a.txt', reveal: false, openWithApp: true })
  expect(placedFile(place, '/Users/me/clip.mp4')).toEqual({ path: '/Users/me/clip.mp4', reveal: true, openWithApp: true })
  expect(placedFile(place, '/srv/elsewhere.txt')).toMatchObject({ reveal: false, openWithApp: false })
  expect(placedFile({ ...place, local: false }, 'src/a.txt')).toMatchObject({ reveal: false, openWithApp: false })
})

it('offers the file manager for a file: link in the message menu, without asking where its sender runs', async () => {
  const link = document.createElement('a')
  link.setAttribute('href', 'file:///Applications/')
  const placeOf = vi.fn(() => null)
  const copy = vi.fn()
  const actions = messageLinkActions(link, placeOf, copy, work => work)
  expect(placeOf).not.toHaveBeenCalled()
  expect(actions.linkKind).toBe('path')
  actions.onCopyLink?.()
  expect(copy).toHaveBeenCalledWith('/Applications')
  openIn.mockResolvedValue({ success: true })
  if (actions.fileSource?.kind !== 'local') throw new Error('not this computer\'s file')
  expect(actions.fileSource.open).toBeFalsy()
  actions.fileSource.reveal?.()
  await vi.waitFor(() => expect(openIn).toHaveBeenCalledWith({ app: 'finder', path: '/Applications' }))
})

it('keeps a file pill’s place when copied and resolves its item for desktop actions only', () => {
  const id = '22222222-2222-4222-8222-222222222222'
  const link = document.createElement('a')
  const href = 'gugu-file://' + id + '#lines=9'
  link.setAttribute('href', href)
  const copy = vi.fn()
  const actions = messageLinkActions(link, () => null, copy, work => work)
  expect(actions.fileSource).toEqual({ kind: 'item', itemId: id })
  actions.onCopyLink?.()
  expect(copy).toHaveBeenCalledWith(href)
  link.setAttribute('href', 'gugu-chat://' + id + '/' + id)
  expect(messageLinkActions(link, () => null, copy, work => work).fileSource).toBeUndefined()
})
