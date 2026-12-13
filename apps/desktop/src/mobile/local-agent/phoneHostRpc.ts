import { callDeviceRpc, subscribeDeviceRpcEvents } from '@/lib/deviceRpc'
import { unwrapPayload } from '@gugu/core/cloud/payload'
import { SessionInputAdmissionError, sessionInputAdmission } from '@gugu/core/shared/sessionInputAdmission'
import { getCurrentAuthUserId } from '@/lib/supabase'
import { thisPhoneDeviceId } from '../phone-device/phoneDeviceSettings'
import { nativeAgent, phoneAgentAvailable } from './nativeAgent'
import { bindIOSLocalHostRoute, listenIOSLocalHost } from '../ios-host/iosLocalHostRoute'
import { sessionFlowText } from '@/components/session-watch/session-flow-catalog'

const STARTUP_READS = new Set(['sessionTimeline.sessionCreateOptions', 'sessionTimeline.sessionCreateModels'])

/** A cached online device may reach the page while its new Node process is still starting. */
function localCall(ownerId: string, deviceId: string, id: string, channel: string, args: unknown[], timeout?: number, signal?: AbortSignal, invoke: typeof nativeAgent.hostCall = input => nativeAgent.hostCall(input)): Promise<unknown> {
  signal?.throwIfAborted()
  const timeoutMs = timeout ?? (channel === 'sessionTimeline.sessionCreate' ? 180_000 : 12_000)
  return new Promise((resolve, reject) => {
    let settled = false
    // The durable sender owns the display deadline; it must still see the native admission receipt.
    const timer = channel === 'sessionTimeline.sessionSend' ? undefined : setTimeout(() => finish(
      Object.assign(new Error(channel === 'sessionTimeline.sessionCreate'
        ? sessionFlowText('errors.createUnconfirmed')
        : sessionFlowText('errors.noResult')), { code: 'host_call_timeout', requestId: id, deviceId }),
    ), timeoutMs)
    const finish = (error: unknown, result?: unknown) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      if (error) reject(error)
      else resolve(result)
    }
    const abort = () => finish(signal?.reason ?? new Error('aborted'))
    signal?.addEventListener('abort', abort, { once: true })
    if (signal?.aborted) abort()
    void (async () => {
      let delayMs = 100
      while (!settled) {
        try {
          const reply = await invoke({ ownerId, id, channel, args })
          if (settled) return
          if (reply.error?.code === 'host_not_ready' && STARTUP_READS.has(channel)) {
            await new Promise((done) => setTimeout(done, delayMs))
            delayMs = Math.min(delayMs * 2, 1000)
            continue
          }
          if (reply.error) finish(new SessionInputAdmissionError(reply.error.message, sessionInputAdmission(reply.error), reply.error.code))
          else finish(null, reply.result)
          return
        } catch (error) { finish(error); return }
      }
    })()
  })
}

/** The same host methods locally and remotely; phone hosts do not expose a workspace pipe. */
export async function invokePhoneHost<T>(deviceId: string, channel: string, args: unknown[], requestId: string = crypto.randomUUID(), timeoutMs?: number, signal?: AbortSignal): Promise<T> {
  signal?.throwIfAborted()
  const ownerId = await getCurrentAuthUserId()
  const ios = bindIOSLocalHostRoute(ownerId, deviceId)
  if (ios) return localCall(ownerId, deviceId, requestId, channel, args, timeoutMs, signal, ios) as Promise<T>
  if (phoneAgentAvailable() && thisPhoneDeviceId(ownerId) === deviceId) {
    return localCall(ownerId, deviceId, requestId, channel, args, timeoutMs, signal) as Promise<T>
  }
  const reply = await callDeviceRpc<{ value: T }>(deviceId, 'taskhost.call', { channel, args }, { timeoutMs: timeoutMs ?? (channel === 'sessionTimeline.sessionCreate' ? 180_000 : 12_000), signal, ...(channel === 'sessionTimeline.sessionSend' ? { retainReplyOnTimeout: true } : {}) })
  if (reply.error) throw new SessionInputAdmissionError(reply.error.message, sessionInputAdmission(reply.error), reply.error.code)
  if (!reply.result || !('value' in reply.result)) throw new Error(sessionFlowText('errors.noResult'))
  return reply.result.value
}

/** The phone host's event naming a session whose timeline changed (`TIMELINE_CHANGED_EVENT` in the phone runtime). */
const TIMELINE_CHANGED_EVENT = 'taskhost.timeline'

/**
 * A phone host's timeline pushes, over the same route `invokePhoneHost` takes: `changed(sessionId)` names a session
 * whose timeline changed, `changed(null)` says any may have (the iOS host's state changed, or the line came back and
 * pushes may have been missed meanwhile). Returns the stop.
 */
export async function watchPhoneHost(deviceId: string, changed: (sessionId: string | null) => void): Promise<() => void> {
  const ownerId = await getCurrentAuthUserId()
  const ios = listenIOSLocalHost(ownerId, deviceId, () => changed(null))
  if (ios) {
    const stop = await ios
    return () => { void stop() }
  }
  if (phoneAgentAvailable() && thisPhoneDeviceId(ownerId) === deviceId) {
    const handle = await nativeAgent.addListener('timelineChanged', (change) => { if (change.ownerId === ownerId) changed(change.sessionId) })
    return () => { void handle.remove() }
  }
  return subscribeDeviceRpcEvents(deviceId, (payload) => {
    const body = unwrapPayload(payload)
    if (body.type === TIMELINE_CHANGED_EVENT && typeof body.sessionId === 'string') changed(body.sessionId)
  }, { onChannelResubscribed: (rejoin) => { if (rejoin) changed(null) } })
}
