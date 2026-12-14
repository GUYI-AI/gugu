// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { SessionpageSessionsEvent, SessionpageSessionSummary } from '@gugu/session-core/session-record/contract'
import type { SessionpageSessionListClient } from '../../../apps/desktop/src/session/renderer/lib/remote-sessions/session-list-sync'

const app = vi.hoisted(() => ({ foreground: null as null | (() => void) }))
vi.mock('@/platform', () => ({
  platform: {
    subscribeAppForeground: (listener: () => void) => {
      app.foreground = listener
      return () => { if (app.foreground === listener) app.foreground = null }
    },
  },
}))

const { liveDeviceSessions, removeDeviceSessions, retryPublishedDeviceSessions, syncDeviceSessions, updateDeviceSessions } =
  await import('../../../apps/desktop/src/session/renderer/lib/remote-sessions/session-directory')
const { watchSessionWaits } = await import('../../../apps/desktop/src/lib/agent-wait/agent-watch-alerts')

function session(status: 'working' | 'needs_user'): SessionpageSessionSummary {
  return {
    conversationId: 'conv-1', projectId: 'project', title: 'Report', harness: 'codex', runtime: 'acp', agentStatus: status,
    status: status === 'working' ? { status: 'working', detail: 'running' } : { status: 'needs_user', detail: 'approval' },
    lastInteractedAt: '2026-12-14T00:00:00Z', supported: true,
  }
}

/** A host: every subscription gets the full list it holds now; `push` sends a new full list on every live subscription. */
function fakeHost() {
  const live = new Map<string, (event: SessionpageSessionsEvent) => void>()
  let sessions: SessionpageSessionSummary[] = [session('working')]
  const subscribed: string[] = []
  const client: SessionpageSessionListClient = {
    subscribeSessionsList: async (route, id) => {
      subscribed.push(route)
      live.get(id)?.({ subscriptionId: id, full: { projects: [], sessions } })
      return { subscriptionId: id }
    },
    unsubscribeSessionsList: async (_route, id) => { live.delete(id) },
    subscribeSessionsListEvents: (_route, id, onEvent) => {
      live.set(id, onEvent)
      return () => { live.delete(id) }
    },
    onLinkChange: () => () => undefined,
  }
  return {
    client,
    subscribed,
    live,
    push(next: SessionpageSessionSummary[]) {
      sessions = next
      for (const [id, onEvent] of live) onEvent({ subscriptionId: id, full: { projects: [], sessions } })
    },
  }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

let releases: Array<() => void> = []
beforeEach(() => { releases = [] })
afterEach(() => {
  for (const release of releases) release()
  removeDeviceSessions('machine-1')
})

it('one subscription per device however many hold it; the last release stops it and the foreground listener', async () => {
  const host = fakeHost()
  releases.push(syncDeviceSessions('machine-1', host.client), syncDeviceSessions('machine-1', host.client))
  await settle()
  expect(host.subscribed).toEqual(['machine-1'])
  expect(host.live.size).toBe(1)
  expect(liveDeviceSessions()['machine-1']).toMatchObject({ cached: false, connected: true, sessions: [session('working')] })
  expect(liveDeviceSessions()['machine-1']?.listedAt).toEqual(expect.any(Number))

  releases[0]!()
  expect(host.live.size).toBe(1)
  releases[1]!()
  expect(host.live.size).toBe(0)
  expect(app.foreground).toBeNull()
})

it('the local host is reached by its route and published under its device id', async () => {
  const host = fakeHost()
  releases.push(syncDeviceSessions('machine-1', host.client, { route: 'local' }))
  await settle()
  expect(host.subscribed).toEqual(['local'])
  expect(liveDeviceSessions()['machine-1']?.sessions).toEqual([session('working')])
})

it('coming back to the foreground and a retry both start the held subscription over', async () => {
  const host = fakeHost()
  releases.push(syncDeviceSessions('machine-1', host.client))
  await settle()
  app.foreground?.()
  await settle()
  expect(host.subscribed).toEqual(['machine-1', 'machine-1'])
  expect(await retryPublishedDeviceSessions('machine-1')).toBe(true)
  expect(host.subscribed).toEqual(['machine-1', 'machine-1', 'machine-1'])
  expect(host.live.size).toBe(1)
})

it('a sync whose caller no longer owns the directory writes nothing', async () => {
  const host = fakeHost()
  releases.push(syncDeviceSessions('machine-1', host.client, { owns: () => false }))
  await settle()
  expect(liveDeviceSessions()['machine-1']).toBeUndefined()
})

it('wait alerts: the first list is the baseline, a new wait alerts once, link and loading patches do not', async () => {
  const host = fakeHost()
  const alerts: Array<[string, string[]]> = []
  releases.push(watchSessionWaits((deviceId, found) => alerts.push([deviceId, found.map((alert) => alert.sessionId)])).stop)
  releases.push(syncDeviceSessions('machine-1', host.client))
  await settle()
  expect(alerts).toEqual([])

  host.push([session('needs_user')])
  expect(alerts).toEqual([['machine-1', ['conv-1']]])
  // The same wait pushed again (a reconnect's full list) is not news.
  app.foreground?.()
  await settle()
  host.push([session('needs_user')])
  expect(alerts).toHaveLength(1)
})

it('a device that went offline and comes back is compared with its last reading; a removed device starts over', async () => {
  const alerts: string[] = []
  const waits = watchSessionWaits((deviceId) => alerts.push(deviceId))
  releases.push(waits.stop)
  updateDeviceSessions('machine-1', { cached: false, sessions: [session('working')] })
  // Marked offline: its row leaves the directory. It comes back with the session already waiting.
  removeDeviceSessions('machine-1')
  updateDeviceSessions('machine-1', { cached: false, sessions: [session('needs_user')] })
  expect(alerts).toEqual(['machine-1'])

  // Removed from the account: what it showed before is forgotten, so its next list is a first reading.
  updateDeviceSessions('machine-1', { cached: false, sessions: [session('working')] })
  waits.forget('machine-1')
  removeDeviceSessions('machine-1')
  updateDeviceSessions('machine-1', { cached: false, sessions: [session('needs_user')] })
  expect(alerts).toEqual(['machine-1'])
})

it('a sync keeps writing while any holder owns the directory, whichever holder started it', async () => {
  const host = fakeHost()
  let firstOwns = true
  const releaseFirst = syncDeviceSessions('machine-1', host.client, { owns: () => firstOwns })
  releases.push(syncDeviceSessions('machine-1', host.client))
  await settle()
  firstOwns = false
  releaseFirst()
  host.push([session('needs_user')])
  expect(liveDeviceSessions()['machine-1']?.sessions).toEqual([session('needs_user')])
})

it('a computer offline, then online again: the phone session list reads its digest until a new list, never the list from before (4, 2, 2, 3)', async () => {
  // The rule the phone's session list reads each machine by (ProjectsPage: deviceSessionsOf), over the directory's own sync.
  const { deviceSessionsOf, publishDirectoryDevices } = await import('../../../apps/desktop/src/session/renderer/lib/remote-sessions/session-directory')
  const digest = (n: number) => Array.from({ length: n }, (_, i) => ({ conversationId: `digest-${i}`, projectId: 'project', title: `Digest ${i}`, supported: false }))
  const computer = (online: boolean) => ({
    device_id: 'computer-back', label: 'Studio', hostname: 'studio', platform: 'darwin', status: online ? 'online' : 'offline',
    is_online: online, last_seen_at: '2026-12-14T10:00:00.000Z', capabilities: { terminals: [], runtimes: ['codex'] },
    session_digest: digest(2),
  }) as unknown as Parameters<typeof deviceSessionsOf>[0]
  const host = fakeHost()
  host.push([0, 1, 2, 3].map((i) => ({ ...session('working'), conversationId: `live-${i}` })))
  const seen: number[] = []
  const shown = (online: boolean) => {
    const device = computer(online)
    publishDirectoryDevices([device])
    seen.push(deviceSessionsOf(device, liveDeviceSessions()).sessions.length)
  }
  releases.push(syncDeviceSessions('computer-back', host.client))
  await settle()
  shown(true)
  shown(false)
  shown(true)
  host.push([0, 1, 2].map((i) => ({ ...session('working'), conversationId: `live-${i}` })))
  await settle()
  shown(true)
  publishDirectoryDevices([])
  removeDeviceSessions('computer-back')
  expect(seen).toEqual([4, 2, 2, 3])
})
