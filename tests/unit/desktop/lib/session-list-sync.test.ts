import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionpageSessionsEvent, SessionpageSessionsListResult } from '@gugu/session-core/session-record/contract'
import {
  startSessionListSync,
  type SessionListSync,
  type SessionpageSessionListClient,
} from '@/session/shared/remote-sessions/session-list-sync'

const deviceId = 'host'
const snapshot = {
  projects: [{ id: 'project', name: 'Project', path: '/project' }],
  sessions: [],
} satisfies SessionpageSessionsListResult

function fixture() {
  const listeners = new Map<string, (event: SessionpageSessionsEvent) => void>()
  let link: ((open: boolean) => void) | undefined
  const stopLink = vi.fn()
  const stopEvents = vi.fn()
  const client = {
    subscribeSessionsList: vi.fn<SessionpageSessionListClient['subscribeSessionsList']>().mockResolvedValue(undefined),
    unsubscribeSessionsList: vi.fn<SessionpageSessionListClient['unsubscribeSessionsList']>().mockResolvedValue(undefined),
    subscribeSessionsListEvents: vi.fn<SessionpageSessionListClient['subscribeSessionsListEvents']>((_device, id, callback) => {
      listeners.set(id, callback)
      return () => {
        stopEvents(id)
        listeners.delete(id)
      }
    }),
    onLinkChange: vi.fn<SessionpageSessionListClient['onLinkChange']>((_device, callback) => {
      link = callback
      return stopLink
    }),
  }
  const handlers = {
    onList: vi.fn<(result: SessionpageSessionsListResult) => void>(),
    onError: vi.fn<(message: string | null) => void>(),
    onLoading: vi.fn<(loading: boolean) => void>(),
    onLink: vi.fn<(open: boolean) => void>(),
  }
  return {
    client, handlers, stopLink, stopEvents,
    emit(event: SessionpageSessionsEvent) {
      listeners.get(event.subscriptionId)?.(event)
    },
    emitLink(open: boolean) { link?.(open) },
    lastSubscriptionId() {
      const id = client.subscribeSessionsList.mock.lastCall?.[1]
      if (!id) throw new Error('no session list subscription')
      return id
    },
  }
}

let sync: SessionListSync | undefined
beforeEach(() => { vi.useFakeTimers() })
afterEach(() => {
  sync?.stop()
  sync = undefined
  vi.useRealTimers()
})

describe('startSessionListSync', () => {
  it('receives the synchronous first snapshot, then applies the same round’s updates', async () => {
    const host = fixture()
    host.client.subscribeSessionsList.mockImplementationOnce(async (_device, subscriptionId) => {
      host.emit({ subscriptionId, full: snapshot })
    })
    sync = startSessionListSync(host.client, deviceId, host.handlers)
    const subscriptionId = host.lastSubscriptionId()
    expect(host.handlers.onList).toHaveBeenCalledExactlyOnceWith(snapshot)
    await vi.advanceTimersByTimeAsync(0)
    expect(host.handlers.onLoading.mock.calls).toEqual([[true], [false]])

    const projects = [{ id: 'project', name: 'Renamed', path: '/project' }]
    host.emit({ subscriptionId, changed: [], removed: [], projects })
    expect(host.handlers.onList).toHaveBeenLastCalledWith({ projects, sessions: [] })
    expect(host.handlers.onError).toHaveBeenLastCalledWith(null)

    const late = host.client.subscribeSessionsListEvents.mock.lastCall?.[2]
    sync.stop()
    sync.stop()
    late?.({ subscriptionId, full: snapshot })
    host.emitLink(true)
    expect(host.handlers.onList).toHaveBeenCalledTimes(2)
    expect(host.stopLink).toHaveBeenCalledTimes(1)
    expect(host.stopEvents).toHaveBeenCalledExactlyOnceWith(subscriptionId)
    expect(host.client.unsubscribeSessionsList).toHaveBeenCalledExactlyOnceWith(deviceId, subscriptionId)
  })

  it('backs off a transient subscribe error and replaces the round before retrying', async () => {
    const host = fixture()
    host.client.subscribeSessionsList.mockRejectedValueOnce(new Error('temporary rejection'))
    sync = startSessionListSync(host.client, deviceId, host.handlers)
    const first = host.lastSubscriptionId()
    await vi.advanceTimersByTimeAsync(4999)
    expect(host.handlers.onError).toHaveBeenLastCalledWith('temporary rejection')
    expect(host.client.subscribeSessionsList).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    const second = host.lastSubscriptionId()
    expect(second).not.toBe(first)
    expect(host.client.unsubscribeSessionsList).toHaveBeenCalledExactlyOnceWith(deviceId, first)
    expect(host.handlers.onError).toHaveBeenCalledTimes(1)

    host.emit({ subscriptionId: second, full: snapshot })
    expect(host.handlers.onError).toHaveBeenLastCalledWith(null)
    expect(host.handlers.onList).toHaveBeenCalledExactlyOnceWith(snapshot)
  })

  it.each(['server_outdated', 'client_outdated', 'unreachable'])('waits for the link after %s', async (code) => {
    const host = fixture()
    host.client.subscribeSessionsList.mockRejectedValueOnce(Object.assign(new Error(code), { code }))
    sync = startSessionListSync(host.client, deviceId, host.handlers)
    const first = host.lastSubscriptionId()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(host.client.subscribeSessionsList).toHaveBeenCalledTimes(1)

    host.emitLink(false)
    expect(host.client.subscribeSessionsList).toHaveBeenCalledTimes(1)
    host.emitLink(true)
    expect(host.client.subscribeSessionsList).toHaveBeenCalledTimes(2)
    expect(host.lastSubscriptionId()).not.toBe(first)
    expect(host.handlers.onLink.mock.calls).toEqual([[false], [true]])
  })

  it('discarding a delta before the full snapshot leaves a manual reconnect free to start immediately', async () => {
    const host = fixture()
    sync = startSessionListSync(host.client, deviceId, host.handlers)
    const first = host.lastSubscriptionId()
    host.emit({ subscriptionId: first, changed: [], removed: [] })
    host.emit({ subscriptionId: first, full: snapshot })
    expect(host.handlers.onError).toHaveBeenCalledWith(expect.any(String))
    expect(host.handlers.onList).not.toHaveBeenCalled()

    sync.reconnect()
    const second = host.lastSubscriptionId()
    expect(second).not.toBe(first)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(host.client.subscribeSessionsList).toHaveBeenCalledTimes(2)
    host.emit({ subscriptionId: second, full: snapshot })
    expect(host.handlers.onList).toHaveBeenCalledExactlyOnceWith(snapshot)
  })
})
