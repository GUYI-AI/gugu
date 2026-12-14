// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Device, DeviceSessionSummary } from '@gugu/core/shared/types/chat'
import { MachinesPage } from '@/components/session-watch/MachinesPage'
import { DispatchMachine } from '@/components/chat/DispatchMachine'
import { removeDeviceSessions, updateDeviceSessions } from '@renderer/lib/remote-sessions/session-directory'
import { setLocalePreference } from '../../../../apps/desktop/src/i18n'
import { clickElement, createNode, createReactHarness } from '../../../support/testHarness'

/** The machine picker's session count: the machine's list as read now while it is online, else the digest it reported. */
const store = vi.hoisted(() => ({ devices: [] as import('@gugu/core/shared/types/chat').Device[] }))
vi.mock('../../../../apps/desktop/src/store/devicesContext', () => ({ useDevicesStore: () => ({ devices: store.devices, phones: [], error: null, loading: false, refresh: async () => undefined }) }))
vi.mock('../../../../apps/desktop/src/components/session-watch/useMachineLabel', () => ({
  useMachineLabel: () => ({ label: () => 'Studio', isHome: () => false }),
}))

const ID = 'machines-count-desktop'
const entry = (n: number): DeviceSessionSummary => ({
  conversationId: `digest-${n}`, projectId: 'p', projectName: 'Project', title: `Task ${n}`, harness: 'pi',
  agentStatus: null, lastInteractedAt: null, supported: true,
} as DeviceSessionSummary)
const machine = (online: boolean, digest: DeviceSessionSummary[] | undefined): Device => ({
  device_id: ID, label: 'Studio', hostname: 'studio', platform: 'darwin', status: online ? 'online' : 'offline',
  is_online: online, last_seen_at: '2026-12-14T10:00:00.000Z',
  capabilities: { terminals: [], runtimes: ['pi'], host_runtime_capability: 1 },
  ...(digest === undefined ? {} : { session_digest: digest }),
} as Device)
/** What the open session list of that machine holds now (session-list-sync, through the shared directory). */
const listed = (n: number) => updateDeviceSessions(ID, {
  projects: [], cached: false, loading: false, connected: true,
  sessions: Array.from({ length: n }, (_, i) => ({ conversationId: `live-${i}`, projectId: 'p', title: `Live ${i}`, supported: true })) as never,
})

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => { harness = createReactHarness(); setLocalePreference('en-US') })
afterEach(() => { harness.cleanup(); removeDeviceSessions(ID) })

const meta = () => {
  const row = document.querySelector(`[data-device-id="${ID}"]`)
  expect(row).not.toBeNull()
  return row!.textContent ?? ''
}
const page = () => createNode(MachinesPage, { onBack: vi.fn(), onOpenDevice: vi.fn() })

it('online with its list read: the count is the list\'s, not the older digest\'s', async () => {
  store.devices = [machine(true, [entry(1)])]
  listed(3)
  await harness.render(page())
  expect(meta()).toContain('3 agents')
})

it('online, its list not read yet: the digest\'s count', async () => {
  store.devices = [machine(true, [entry(1), entry(2)])]
  await harness.render(page())
  expect(meta()).toContain('2 agents')
})

it('offline: the digest\'s count, whatever an earlier list said', async () => {
  store.devices = [machine(false, [entry(1)])]
  listed(4)
  await harness.render(page())
  expect(meta()).toContain('1 agent')
  expect(meta()).not.toContain('4 agents')
})

it('neither a digest nor a list read: not known yet', async () => {
  store.devices = [machine(true, undefined)]
  await harness.render(page())
  expect(meta()).not.toMatch(/\d+ agents?/)
})

it('the dispatch sheet\'s machine picker shows the same count', async () => {
  store.devices = [machine(true, [entry(1)])]
  listed(2)
  await harness.render(createNode(DispatchMachine, { deviceId: null, onPick: vi.fn() }))
  await clickElement(document.querySelector<HTMLButtonElement>('[data-testid="dispatch-machine"]')!)
  expect(document.querySelector('[data-testid="dispatch-machine-picker"]')).not.toBeNull()
  expect(meta()).toContain('2 agents')
})


/** The count drawn now: its number, or null while it is not known. */
const shown = (): number | null => { const m = /(\d+) agents?/.exec(meta()); return m ? Number(m[1]) : null }
/** Each step, then what the row draws after it. */
async function sequence(steps: Array<() => void>): Promise<Array<number | null>> {
  const seen: Array<number | null> = []
  for (const step of steps) { step(); await harness.render(page()); seen.push(shown()) }
  return seen
}
const devices = (online: boolean, digest: DeviceSessionSummary[] | undefined) => () => { store.devices = [machine(online, digest)] }
const twoDigest = [entry(1), entry(2)]

it('online, the link to it drops and its list is read again: the list it had until the new one comes (4, 4, 4, 3)', async () => {
  expect(await sequence([
    () => { devices(true, twoDigest)(); listed(4) },
    () => updateDeviceSessions(ID, { connected: false }),
    () => updateDeviceSessions(ID, { connected: true, loading: true }),
    () => listed(3),
  ])).toEqual([4, 4, 4, 3])
})

it('with no digest: unknown until a list is read, then that list through the reconnect (null, 4, 4, 4, 3)', async () => {
  expect(await sequence([
    devices(true, undefined),
    () => listed(4),
    () => updateDeviceSessions(ID, { connected: false }),
    () => updateDeviceSessions(ID, { connected: true, loading: true }),
    () => listed(3),
  ])).toEqual([null, 4, 4, 4, 3])
})

it('offline, then online again: the session lists\' own rule, so back online it flashes the list from before it went off (4, 2, 4, 4, 3)', async () => {
  // The same rule the session lists read a machine by (deviceSessionsOf): a list read before the machine went offline is
  // drawn again when it is back, until its list is read anew. Which rule should hold for that old list is not settled
  // across the directory, the desktop sidebar and the phone's retained machines; this page follows the directory's.
  expect(await sequence([
    () => { devices(true, twoDigest)(); listed(4) },
    devices(false, twoDigest),
    devices(true, twoDigest),
    () => updateDeviceSessions(ID, { loading: true }),
    () => listed(3),
  ])).toEqual([4, 2, 4, 4, 3])
})
