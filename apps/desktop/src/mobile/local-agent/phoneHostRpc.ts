import { callDeviceRpc } from '@/lib/deviceRpc'
import type { DeviceRpcDeps } from '@/lib/devices/remoteSessionHost'
import { SessionInputAdmissionError, sessionInputAdmission } from '@gugu/core/shared/sessionInputAdmission'
import { getCurrentAuthUserId } from '@/lib/supabase'
import { getRendererSession } from '@/lib/sessionPublication'
import { thisPhoneDeviceId } from '../phone-device/phoneDeviceSettings'
import { nativeAgent, phoneAgentAvailable } from './nativeAgent'
import { bindIOSLocalHostRoute } from '../ios-host/iosLocalHostRoute'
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

/**
 * This phone's own host, when `deviceId` is it: the device RPC that a session-host window and its calls take there, over
 * the native plugin (a host call into its session host, the Android runtime's or the iOS host's, its pushes back as
 * `hostFrame`), ❌ a round trip through the cloud to itself. Null for any other device.
 */
export function localPhoneHostRoute(deviceId: string): Pick<DeviceRpcDeps, 'call' | 'subscribe' | 'waitForTunnel'> | null {
  const ownerId = getRendererSession()?.user.id
  if (!ownerId) return null
  // The iOS host's route when it is the host of `deviceId`; else the Android one when this phone is.
  const ios = bindIOSLocalHostRoute(ownerId, deviceId)
  if (!ios && (!phoneAgentAvailable() || thisPhoneDeviceId(ownerId) !== deviceId)) return null
  const call = (async (_deviceId: string, type: string, payload: unknown, options?: { timeoutMs?: number; signal?: AbortSignal }) =>
    await localCall(ownerId, deviceId, crypto.randomUUID(), type, [payload], options?.timeoutMs, options?.signal, ...(ios ? [ios] : []))) as DeviceRpcDeps['call']
  const subscribe: DeviceRpcDeps['subscribe'] = (_deviceId, listener) => {
    const heard = (frame: { ownerId: string; payload: unknown }) => { if (frame.ownerId === ownerId) listener(frame.payload) }
    hostFrameListeners.add(heard)
    return () => { hostFrameListeners.delete(heard) }
  }
  // Heard before the window is asked open: its first frame may be pushed before the answer to the open is back.
  return { call, subscribe, waitForTunnel: () => listenHostFrames() }
}

const hostFrameListeners = new Set<(frame: { ownerId: string; payload: unknown }) => void>()
let hostFrames: Promise<unknown> | null = null
function listenHostFrames(): Promise<void> {
  hostFrames ??= nativeAgent.addListener('hostFrame', (frame) => { for (const listener of [...hostFrameListeners]) listener(frame) })
    .catch((error: unknown) => { hostFrames = null; throw error })
  return hostFrames.then(() => undefined)
}
