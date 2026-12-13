import type { LeanPage, RecordCursor, SessionpageSessionRespondRequest, SessionpageSessionRespondResult, TimelineAfterResult, TimelineOlderResult, TimelineSnapshot } from '@gugu/session-core/session-record/contract'
import type { SessionpageTimelineClient } from '../../components/session-watch/use-timeline-session'
import { link } from '../../lib/connection/link'
import { invokePhoneHost, watchPhoneHost } from './phoneHostRpc'
import { sendPhoneSessionText } from './phoneSessionSend'
import { reconnectDelayMs } from '@renderer/lib/remote-sessions/remote-reconnect'
import { FOLDED } from '../../components/session-watch/folded-pages'

type Poll = { deviceId: string; sessionId: string; cursor: RecordCursor | null; lean?: LeanPage; timer?: ReturnType<typeof setTimeout>; running: boolean; again: boolean; failures: number }
type Watch = (deviceId: string, changed: (sessionId: string | null) => void) => Promise<() => void>
/**
 * A watched session is read when its host says it changed (`watchPhoneHost`). Unchanged this long, it is read anyway:
 * that read keeps this page attached to a remote phone host (which lets a viewer that asked nothing for five minutes go,
 * and pushes to it no more), and finds a push the line lost.
 */
const QUIET_READ_MS = 60_000
const bare = (sessionId: string) => sessionId.replace(/^session:/, '')

/**
 * Phone timelines use the shared reducer and cursor contract over the existing native/RPC calls; the host pushes which
 * session changed, and the session is read on from its cursor.
 */
function createPhoneTimelineClient(invoke = invokePhoneHost, watch: Watch = (deviceId, changed) => watchPhoneHost(deviceId, changed)): SessionpageTimelineClient {
  const polls = new Map<string, Poll>()
  const watches = new Map<string, { users: number; stop: Promise<() => void> }>()
  const watchDevice = (deviceId: string) => {
    const known = watches.get(deviceId)
    if (known) { known.users += 1; return }
    const stop = watch(deviceId, (sessionId) => {
      for (const [id, poll] of polls) if (poll.deviceId === deviceId && (sessionId === null || bare(sessionId) === bare(poll.sessionId))) void tick(id, poll)
    })
    watches.set(deviceId, { users: 1, stop })
    // Not watched: the session is read only as quietly as `QUIET_READ_MS`, and the page says nothing of it. Fail loud.
    stop.catch((error: unknown) => {
      if (watches.get(deviceId)?.stop !== stop) return
      watches.delete(deviceId)
      for (const [id, poll] of polls) if (poll.deviceId === deviceId) errors.get(id)?.(error)
    })
  }
  const unwatchDevice = (deviceId: string) => {
    const known = watches.get(deviceId)
    if (!known || --known.users > 0) return
    watches.delete(deviceId)
    void known.stop.then((stop) => stop(), () => undefined)
  }
  const events = new Map<string, (result: TimelineAfterResult) => void>()
  const errors = new Map<string, (error: unknown) => void>()
  const links = new Map<string, Set<(open: boolean) => void>>()
  const connected = new Map<string, boolean>()
  const markLink = (deviceId: string, open: boolean) => {
    const previous = connected.get(deviceId) ?? true
    connected.set(deviceId, open)
    if (previous !== open) for (const cb of links.get(deviceId) ?? []) cb(open)
  }
  const stop = (id: string) => {
    const poll = polls.get(id)
    if (!poll) return
    if (poll.timer) clearTimeout(poll.timer)
    polls.delete(id)
    unwatchDevice(poll.deviceId)
  }
  const tick = async (id: string, poll: Poll): Promise<void> => {
    if (polls.get(id) !== poll || !poll.cursor) return
    // A change while a read is out is read once that read is back: it may have been asked before the change.
    if (poll.running) { poll.again = true; return }
    poll.running = true
    poll.again = false
    if (poll.timer) clearTimeout(poll.timer)
    try {
      const result = await invoke<TimelineAfterResult>(poll.deviceId, 'sessionTimeline.sessionAfter', [{ conversationId: poll.sessionId, cursor: poll.cursor, trim: true, terminalPatch: true, ...(poll.lean ? { lean: poll.lean } : {}) }])
      if (polls.get(id) !== poll) return
      poll.cursor = result.ok ? result.batch.cursor : result.snapshot.cursor
      poll.failures = 0
      events.get(id)?.(result)
      markLink(poll.deviceId, true)
    } catch (error) {
      if (polls.get(id) === poll) {
        poll.failures += 1
        errors.get(id)?.(error)
        markLink(poll.deviceId, false)
      }
    } finally {
      poll.running = false
      if (polls.get(id) === poll) {
        if (poll.again && !poll.failures) void tick(id, poll)
        else poll.timer = setTimeout(() => { void tick(id, poll) }, poll.failures ? reconnectDelayMs(poll.failures) : QUIET_READ_MS)
      }
    }
  }
  const client: SessionpageTimelineClient = {
    pages: { lean: FOLDED },
    keeps: true,
    fetchSnapshot: (deviceId, sessionId, limit, lean) => invoke<TimelineSnapshot>(deviceId, 'sessionTimeline.sessionSnapshot', [{ conversationId: sessionId, ...(limit === undefined ? {} : { limit }), trim: true, ...(lean ? { lean } : {}) }]),
    fetchAfter: (deviceId, sessionId, cursor, lean) => invoke<TimelineAfterResult>(deviceId, 'sessionTimeline.sessionAfter', [{ conversationId: sessionId, cursor, trim: true, terminalPatch: true, ...(lean ? { lean } : {}) }]),
    fetchOlder: (deviceId, sessionId, beforeTurnId, limit, lean, until) => invoke<TimelineOlderResult>(deviceId, 'sessionTimeline.sessionOlder', [{ conversationId: sessionId, beforeTurnId, ...(limit === undefined ? {} : { limit }), trim: true, ...(lean ? { lean } : {}), ...(until === undefined ? {} : { until }) }]),
    subscribeSession: async (deviceId, sessionId, subscriptionId, cursor, lean) => {
      stop(subscriptionId)
      const poll: Poll = { deviceId, sessionId, cursor, lean, running: false, again: false, failures: 0 }
      polls.set(subscriptionId, poll)
      // Watched before the first read: a change between the two is pushed, not lost.
      watchDevice(deviceId)
      try { poll.cursor ??= (await client.fetchSnapshot(deviceId, sessionId)).cursor }
      catch (error) { if (polls.get(subscriptionId) === poll) stop(subscriptionId); throw error }
      if (polls.get(subscriptionId) !== poll) return
      void tick(subscriptionId, poll)
    },
    unsubscribeSession: async (_deviceId, subscriptionId) => { stop(subscriptionId) },
    subscribeSessionEvents: (_deviceId, subscriptionId, cb) => {
      events.set(subscriptionId, cb)
      return () => { events.delete(subscriptionId); stop(subscriptionId) }
    },
    subscribeSessionErrors: (_deviceId, subscriptionId, cb) => {
      errors.set(subscriptionId, cb)
      return () => { errors.delete(subscriptionId) }
    },
    onLinkChange: (deviceId, cb) => {
      const listeners = links.get(deviceId) ?? new Set()
      listeners.add(cb)
      links.set(deviceId, listeners)
      // One that failed goes now, its wait over; the others are pushed what changed.
      const wake = () => {
        for (const [id, poll] of polls) if (poll.deviceId === deviceId && poll.failures) void tick(id, poll)
      }
      const stops = [link.onBack(wake), link.onReturn(wake)]
      return () => {
        listeners.delete(cb)
        if (!listeners.size) { links.delete(deviceId); connected.delete(deviceId) }
        for (const stop of stops) stop()
      }
    },
    sendSessionText: (deviceId, sessionId, text) => sendPhoneSessionText(deviceId, sessionId, text, invoke),
    cancelSessionTurn: (deviceId, sessionId) => invoke<{ cancelled: boolean }>(deviceId, 'sessionTimeline.sessionCancel', [{ conversationId: sessionId }]),
    respondToSettlement: (deviceId, input: SessionpageSessionRespondRequest) => invoke<SessionpageSessionRespondResult>(deviceId, 'sessionTimeline.sessionRespond', [input]),
  }
  return client
}

export const phoneTimelineClient = createPhoneTimelineClient()
export { createPhoneTimelineClient }
