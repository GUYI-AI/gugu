import type { RpcRouter } from '@main/rpc'
import { createRPCClient } from '@/session/shared/lib/ipc/rpc'
import { SessionInputFailureError } from '@/lib/sessionInput'
import { invokePhoneHost } from './phoneHostRpc'

/** Every host answers these two with the value itself; the rest of `sessionTimeline.*` answers `{ok, value}`. */
const BARE_READS = new Set(['sessionTimeline.sessionsList', 'sessionTimeline.sessionOfAgent'])

/**
 * @@@phone-line - A phone's host takes one call at a time (`invokePhoneHost`, from a desktop too, which opens no window
 * to a phone), answers with the value itself and throws. Here it gets the shape every other host speaks, so a caller says
 * that the host is a phone and ❌ picks a line itself.
 */
export function phoneRpc(deviceId: string) {
  return createRPCClient<RpcRouter>(async (channel, ...args) => {
    const input = args[0] as { clientRequestId?: string; clientMessageId?: string } | undefined
    // Older phone hosts know only archiveSession and default to deleting the identity.
    if (channel === 'sessions.archiveRetainingIdentity' || channel === 'sessions.archiveSession') {
      return invokePhoneHost(deviceId, 'sessions.archiveSession', [args[0], args[1], { withChildren: false, removeSocialIdentity: false }])
    }
    if (channel === 'sessionTimeline.sessionSend') {
      // It knows an input as `clientRequestId`, and its receipt says only that it was accepted.
      const { clientMessageId, ...request } = input!
      const receipt = await invokePhoneHost<{ accepted?: boolean }>(deviceId, channel, [{ ...request, clientRequestId: clientMessageId }])
      if (!receipt.accepted) throw new SessionInputFailureError({ code: 'phone-unconfirmed' })
      return { ok: true, value: { clientMessageId } }
    }
    // A creation is asked again under the same request id, which the host creates once.
    const requestId = channel === 'sessionTimeline.sessionCreate' ? input?.clientRequestId : undefined
    const result = await invokePhoneHost(deviceId, channel, args, ...(requestId ? [requestId] : []))
    return channel.startsWith('sessionTimeline.') && !BARE_READS.has(channel) ? { ok: true, value: result } : result
  })
}
