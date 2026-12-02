// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Device } from '@gugu/core/shared/types/chat'
import type { SessionpageSessionsListResult } from '@gugu/session-core/session-record/contract'
import { usePhoneAgentDirectory } from '@/mobile/local-agent/usePhoneAgentDirectory'
import { liveDeviceSessions, removeDeviceSessions } from '@/session/shared/remote-sessions/session-directory'
import { createReactHarness, device, renderWithAppProviders } from '../../support/testHarness'

const io = vi.hoisted(() => ({
  fetch: vi.fn<(deviceId: string) => Promise<SessionpageSessionsListResult>>(),
  read: vi.fn<(deviceId: string) => Promise<SessionpageSessionsListResult | null>>(),
  write: vi.fn(),
}))

vi.mock('@/components/session-watch/sessionpage-rpc', async (original) => ({
  ...await original<typeof import('@/components/session-watch/sessionpage-rpc')>(),
  fetchPhoneSessions: io.fetch,
}))
vi.mock('@/session/shared/remote-sessions/session-list-cache', () => ({
  readCachedSessionList: io.read,
  writeCachedSessionList: io.write,
}))
vi.mock('@/mobile/local-agent/nativeAgent', () => ({ phoneAgentAvailable: () => false }))

const phoneId = 'directory-phone'
const phone = device(phoneId, [], {
  capabilities: { terminals: [], runtimes: ['pi'], host_kind: 'phone', host_runtime_capability: 1 },
})

function listing(id: string): SessionpageSessionsListResult {
  return {
    projects: [],
    sessions: [{
      conversationId: id, projectId: '', title: id, harness: 'pi', runtime: 'acp',
      agentStatus: 'idle', lastInteractedAt: null, supported: true,
    }],
  }
}

function pendingListing() {
  let resolve!: (result: SessionpageSessionsListResult) => void
  const promise = new Promise<SessionpageSessionsListResult>((done) => { resolve = done })
  return { promise, resolve }
}

function Probe({ devices }: { devices: readonly Device[] }) {
  usePhoneAgentDirectory(devices, { remote: true })
  return null
}

let harness: ReturnType<typeof createReactHarness>

beforeEach(() => {
  harness = createReactHarness()
  io.fetch.mockReset()
  io.read.mockReset().mockResolvedValue(null)
  io.write.mockClear()
})

afterEach(() => {
  harness.cleanup()
  removeDeviceSessions(phoneId)
})

it('keeps the live phone directory when an older disk read finishes afterwards', async () => {
  const disk = pendingListing()
  const live = listing('current-session')
  io.read.mockReturnValueOnce(disk.promise)
  io.fetch.mockResolvedValueOnce(live)

  await renderWithAppProviders(harness, <Probe devices={[phone]} />)
  expect(liveDeviceSessions()[phoneId]).toMatchObject({ ...live, cached: false, connected: true, loading: false })
  await act(async () => { disk.resolve(listing('cached-session')) })

  expect(liveDeviceSessions()[phoneId]).toMatchObject({ ...live, cached: false, connected: true, loading: false })
  expect(io.write).toHaveBeenCalledExactlyOnceWith(phoneId, live)
})

it('ignores a phone reply after removing that device from the directory reader', async () => {
  const pending = pendingListing()
  io.fetch.mockReturnValueOnce(pending.promise)
  await renderWithAppProviders(harness, <Probe devices={[phone]} />)
  expect(io.fetch).toHaveBeenCalledExactlyOnceWith(phoneId)
  expect(liveDeviceSessions()[phoneId]?.loading).toBe(true)

  await renderWithAppProviders(harness, <Probe devices={[]} />)
  await act(async () => { pending.resolve(listing('removed-device-session')) })

  expect(liveDeviceSessions()[phoneId]).toMatchObject({ sessions: [], cached: true, connected: false, loading: false })
  expect(io.write).not.toHaveBeenCalled()
})
