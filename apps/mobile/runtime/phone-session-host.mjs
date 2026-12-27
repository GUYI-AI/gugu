import { gzipSync } from 'node:zlib'
import { randomUUID } from 'node:crypto'
import {
  decodeHostWsMessage, encodeHostWsMessage, HOST_WS_HEARTBEAT_MS, HOST_WS_PROTOCOL_VERSION, HOST_WS_STALE_MS, serializeHostWsError,
} from '../../desktop/src/session/shared/lib/ipc/host-ws-protocol.ts'
import {
  createPieceJoiner, createSeqOrderer, SESSION_HOST_FRAME_EVENT, SESSION_HOST_PACK, SESSION_HOST_RPC, toPieces,
} from '../../desktop/src/session/shared/lib/ipc/session-host-device-frames.ts'
import { sessionpageRecordStatusChannel, sessionpageSessionTimelineChannel } from '../../desktop/src/session/shared/core/session-timeline/sessionTimelineEvents.ts'
import { sessionLifeViewChannel } from '../../desktop/src/session/shared/core/sessions/sessionEvents.ts'
import { REMOTE_PROTOCOL_VERSION } from '../../../packages/core/src/cloud/serverMachineHealth.ts'
import { sessionInputAdmission } from '../../../packages/core/src/shared/sessionInputAdmission.ts'

/**
 * The phone's session host as a reader sees it: the desktop's session-page host protocol (`host-ws-protocol.ts`) in
 * windows opened over the device link (`taskhost.open / frame / close`, as `device-session-host.ts` takes them), or over
 * the native plugin by this phone's own page. A window asks (`invoke`) and is pushed what it subscribed to: a session's
 * timeline from its cursor on, as it changes (`sessionTimeline.sessionSubscribe`), and what waits on it
 * (`sessionLifeViewChannel`), the one reader contract every host keeps.
 */

/** `sessionTimeline.*` answers as the desktop's router does: `{ok, value}`, a failure `{ok: false, error}`. */
const answered = async (run) => {
  try { return { ok: true, value: await run() } }
  catch (error) { return { ok: false, error: { code: error.code ?? 'session_action_failed', message: error.message, admission: sessionInputAdmission(error) } } }
}

const readClient = (payload) => {
  const client = payload?.client
  return typeof client === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(client) ? client : null
}

const packFrame = (frame) => gzipSync(frame).toString('base64')

let nextSender = 1_000_000

/**
 * `invoke(channel, args, requestId, source)`: the phone host's methods, answering raw values. `onChanged(listener)`: the
 * host names a session whose timeline changed; returns the stop.
 */
export function createPhoneSessionHost({ invoke, onChanged, appVersion = () => undefined, warn = () => {} }) {
  /** Open windows by client id: each a frame host of its own, its subscriptions with it. */
  const windows = new Map()

  const call = (channel, args, source) => channel.startsWith('sessionTimeline.')
    ? answered(() => invoke(channel, args, randomUUID(), source))
    : invoke(channel, args, randomUUID(), source)

  function openWindow(client, { publish, packed, source, owner }) {
    windows.get(client)?.close('replaced')
    const sender = nextSender++
    const subscribed = new Set()
    const subscriptions = new Map()
    let closed = false
    let outSeq = 0
    let outbox = []
    let lastHeard = Date.now()
    const flush = () => {
      const frames = outbox
      outbox = []
      for (const pieces of toPieces(frames, packed ? packFrame : undefined)) {
        void Promise.resolve(publish({ type: SESSION_HOST_FRAME_EVENT, client, seq: outSeq++, frames: pieces })).catch((error) => warn(`session host push failed: ${error.message}`))
      }
    }
    const send = (message) => {
      if (closed) return
      if (outbox.push(encodeHostWsMessage(message)) === 1) queueMicrotask(flush)
    }
    const event = (channel, data) => { if (subscribed.has(channel)) send({ t: 'event', channel, data }) }

    /** A subscription reads on from its cursor each time its session changed; a change during a read is read after it. */
    const pull = async (subscription) => {
      if (subscription.reading) { subscription.again = true; return }
      subscription.reading = true
      try {
        do {
          subscription.again = false
          const { conversationId, cursor, trim, terminalPatch, lean } = subscription
          const result = await invoke('sessionTimeline.sessionAfter', [{ conversationId, cursor, trim, terminalPatch, ...(lean ? { lean } : {}) }], randomUUID(), source)
          if (subscriptions.get(subscription.id) !== subscription) return
          const next = result.ok ? result.batch.cursor : result.snapshot.cursor
          const moved = !result.ok || next.epoch !== cursor.epoch || next.seq !== cursor.seq
          subscription.cursor = next
          if (moved) event(`${sessionpageSessionTimelineChannel.name}.${subscription.id}`, { subscriptionId: subscription.id, result })
          // After the timeline: an input that left the queue is already in it.
          if (subscribed.has(sessionLifeViewChannel.name)) {
            const view = await invoke('sessions.lifeView', [conversationId.replace(/^session:/, '')], randomUUID(), source)
            if (subscriptions.get(subscription.id) !== subscription) return
            event(sessionLifeViewChannel.name, view)
          }
        } while (subscription.again)
      } catch (error) {
        // A subscription that cannot go on is ended and says why (`SessionpageRecordStatusEvent`), as the desktop's.
        if (subscriptions.get(subscription.id) !== subscription) return
        subscriptions.delete(subscription.id)
        event(`${sessionpageRecordStatusChannel.name}.${subscription.id}`, { subscriptionId: subscription.id, error: { code: error.code ?? 'subscribe_failed', message: error.message } })
      } finally {
        subscription.reading = false
      }
    }

    const subscribe = async (input) => {
      const id = typeof input?.subscriptionId === 'string' ? input.subscriptionId.trim() : ''
      if (!id) throw Object.assign(new Error('subscriptionId 是必填的'), { code: 'invalid_subscription' })
      const conversationId = input.conversationId
      // From now, unless the reader holds a cursor: what it holds is read on from at once.
      const cursor = input.cursor ?? (await invoke('sessionTimeline.sessionSnapshot', [{ conversationId, limit: 1, trim: true }], randomUUID(), source)).cursor
      const subscription = { id, conversationId, cursor, trim: input.trim === true, terminalPatch: input.terminalPatch === true, lean: input.lean, reading: false, again: false }
      subscriptions.set(id, subscription)
      if (input.cursor) void pull(subscription)
      return { subscriptionId: id }
    }

    const receive = async (message) => {
      lastHeard = Date.now()
      if (message.t === 'hb') return
      if (message.t === 'sub') { subscribed.add(message.channel); return }
      if (message.t === 'unsub') { subscribed.delete(message.channel); return }
      if (message.t !== 'invoke') return
      try {
        let value
        if (message.channel === 'sessionTimeline.sessionSubscribe') value = await answered(() => subscribe(message.args[0]))
        else if (message.channel === 'sessionTimeline.sessionUnsubscribe') {
          subscriptions.delete(message.args[0]?.subscriptionId)
          value = { ok: true, value: null }
        } else value = await call(message.channel, message.args, source)
        send({ t: 'result', id: message.id, ok: true, value: value ?? null })
      } catch (error) {
        send({ t: 'result', id: message.id, ok: false, error: serializeHostWsError(error) })
      }
    }
    const order = createSeqOrderer(createPieceJoiner((frame) => {
      const message = decodeHostWsMessage(frame)
      if (!message) { shut('bad frame'); return }
      void receive(message)
    }))

    // The client's heartbeat keeps the window (and the device link's attachment) alive; one not heard is let go.
    const beat = setInterval(() => {
      if (Date.now() - lastHeard > HOST_WS_STALE_MS) { shut('heartbeat lost'); return }
      send({ t: 'hb' })
    }, HOST_WS_HEARTBEAT_MS)
    beat.unref?.()
    const stopChanges = onChanged((sessionId) => {
      for (const subscription of subscriptions.values()) {
        if (subscription.conversationId.replace(/^session:/, '') === sessionId) void pull(subscription)
      }
    })
    const shut = (reason = 'client close') => {
      if (closed) return
      closed = true
      clearInterval(beat)
      stopChanges()
      subscriptions.clear()
      if (windows.get(client) === window) windows.delete(client)
      warn(`session host window ${client.slice(0, 8)} closed: ${reason}`)
    }
    const window = { owner, receive: order, close: shut }
    windows.set(client, window)
    send({ t: 'hello', v: HOST_WS_PROTOCOL_VERSION, sender, ...(appVersion() ? { app: appVersion() } : {}) })
  }

  /**
   * One `taskhost.*` request from a reader: `publish` pushes to it, `owner` is the link it came over (`closeOwner` lets its
   * windows go with it). The answer is the device RPC reply's `{result}` or `{error}`, as the desktop's handlers give it;
   * null for a request that is not the session host's.
   */
  async function handle(type, payload, { publish, owner, source }) {
    if (type === SESSION_HOST_RPC.open) {
      const client = readClient(payload)
      if (!client) return { error: { code: 'invalid_payload', message: 'client 是必填的' } }
      openWindow(client, { publish, owner, source, packed: Array.isArray(payload.pack) && payload.pack.includes(SESSION_HOST_PACK) })
      return { result: { opened: true, protocol: REMOTE_PROTOCOL_VERSION, now: Date.now() } }
    }
    if (type === SESSION_HOST_RPC.frame) {
      const client = readClient(payload)
      if (!client || typeof payload.seq !== 'number' || !Array.isArray(payload.frames)) return { error: { code: 'invalid_payload', message: 'client / seq / frames 是必填的' } }
      const window = windows.get(client)
      if (!window) return { error: { code: 'not_open', message: 'session host window is not open' } }
      window.receive(payload.seq, payload.frames)
      return { result: { ok: true, now: Date.now() } }
    }
    if (type === SESSION_HOST_RPC.close) {
      const client = readClient(payload)
      if (client) windows.get(client)?.close()
      return { result: { closed: true } }
    }
    if (type === SESSION_HOST_RPC.call) {
      if (typeof payload?.channel !== 'string' || !Array.isArray(payload.args)) return { error: { code: 'invalid_payload', message: 'channel and args are required' } }
      try { return { result: { value: (await call(payload.channel, payload.args, source)) ?? null, protocol: REMOTE_PROTOCOL_VERSION, now: Date.now() } } }
      catch (error) { return { error: { code: error.code ?? 'call_failed', message: error.message, admission: sessionInputAdmission(error) } } }
    }
    return null
  }

  return {
    handle,
    closeOwner(owner) { for (const window of [...windows.values()]) if (window.owner === owner) window.close('link closed') },
    close() { for (const window of [...windows.values()]) window.close('host stopped') },
  }
}
