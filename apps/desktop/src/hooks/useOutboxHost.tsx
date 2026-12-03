import { state, changed, EMPTY, publishRows, sessionInputKind, sessionInputSteeringAvailable, setSessionInputEnqueueCheck, SESSION_INPUT } from '@/lib/outbox/kinds/sessionInput'
import { SessionInputAdmissionError, sessionInputAdmission } from '@gugu/core/shared/sessionInputAdmission'
import { NativeConversationReadHost } from '@/components/chat/NativeConversationReadHost'
import { ChatSummariesHost } from '@/components/chat/ChatSummariesHost'
import { useLocalSessionDirectory } from './useLocalSessionDirectory'
import { useEffect, useRef } from 'react'
import type { Device } from '@gugu/core/shared/types/chat'
import { isPhoneDevice } from '@gugu/core/cloud/devices'
import { SESSION_ATTACHMENT_PROTOCOL } from '@gugu/session-core/session-record/contract'
import { useDevicesStore } from '@/store/devicesContext'
import { getRendererSession } from '@/lib/sessionPublication'
import { platform } from '@/platform'
import { SessionInputFailureError, withoutQueuedAttachments, type SessionInput } from '@/lib/sessionInput'
import { translateSessionMessage } from '@renderer/localization/locale-store'
import { rendererLogger } from '@/lib/log'
import { liveDeviceSessions, subscribeDeviceSessions } from '@/session/renderer/lib/remote-sessions/session-directory'
import { watchSessionSendQueues } from '@/lib/sessionSendQueueHost'
import { watchPhoneSessionSendQueues } from '@/components/session-watch/phone-send-queue-host'
import { ensureKind, outbox } from '@/lib/outbox'
import { readOutboxKind } from '@/lib/outbox/kinds/read'
import { importLegacyWrites } from '@/lib/outbox/legacy'
import { nativeInputFailureNotice, runNativeInputAction } from '@/lib/nativeInputFailureNotice'
import { sessionInputFailureText } from '@/lib/pendingSessionInput'

/** Drains the signed-in account's inputs, read positions and App notices even while its conversations are closed. */
// The account outbox owns delivery even when the conversation is closed or not mounted.
export function OutboxHost({ accountId }: { accountId: string }) {
  const { devices, phones } = useDevicesStore()
  useLocalSessionDirectory(accountId, devices.find(device => device.is_current_device)?.device_id)
  const hosts = useRef<Device[]>([])
  hosts.current = [...devices, ...(phones ?? [])]
  useEffect(() => {
    let active = true
    const own = state()
    Object.assign(own, { accountId, rows: EMPTY })
    own.valid = () => active && own.accountId === accountId && getRendererSession()?.user.id === accountId
    const nativeInputVersion = (deviceId: string, sessionId: string) => {
      const directory: Partial<ReturnType<typeof liveDeviceSessions>> = liveDeviceSessions()
      return directory[deviceId]?.sessions.find(row => row.conversationId === sessionId)?.nativeInputVersion
    }
    // An already queued file sent to a downgraded host keeps the caption and names the omitted files.
    const omittedFiles = ({ deviceId, sessionId, files }: Pick<SessionInput, 'deviceId' | 'sessionId' | 'files'>) => {
      const count = files?.length
      if (!count || !deviceId) return 0
      const device = hosts.current.find(row => row.device_id === deviceId)
      if (!device?.is_online || device.is_current_device) return 0
      if (!isPhoneDevice(device)) return nativeInputVersion(deviceId, sessionId) === 1 ? count : 0
      const protocol = device.capabilities.remote_protocol
      return typeof protocol !== 'number' || protocol < SESSION_ATTACHMENT_PROTOCOL ? count : 0
    }
    const box = outbox()
    const failures = new Map<string, { description: string | null; notice: ReturnType<typeof nativeInputFailureNotice> }>()
    const clearFailure = (id: string) => {
      failures.get(id)?.notice.discard()
      failures.delete(id)
    }
    // Keep static kinds registered so previous runs' writes can drain immediately.
    ensureKind(box, readOutboxKind)
    const stops = [
      box.register(sessionInputKind({
        prepare: async input => {
          const omitted = omittedFiles(input)
          return omitted ? withoutQueuedAttachments(input, omitted) : input
        },
        onState: (input, status) => {
          if (!own.valid() || input.accountId !== accountId) return
          const previous = failures.get(input.id)
          if (status === 'queued' && previous) previous.description = null
          if (status !== 'failed' || !input.failure) return
          const description = sessionInputFailureText(input.failure)
          if (previous?.description === description) return
          const { id, sessionId, deviceId } = input
          const notice = previous?.notice ?? nativeInputFailureNotice(accountId, sessionId, id, deviceId)
          failures.set(id, { description, notice })
          notice.begin().failed({ title: translateSessionMessage('acpFailure.sendMessage'), description, tier: 'error',
            action: { label: translateSessionMessage('transcript.retrySend'), onClick: () => {
              if (own.valid()) void runNativeInputAction(sessionId, id, deviceId, () => box.retry(id))
            } },
          })
        },
        onSettled: input => clearFailure(input.id),
        send: async input => {
          const { deviceId, sessionId, id, text, steerIfBusy } = input
          if (steerIfBusy && !sessionInputSteeringAvailable(sessionId)) throw new SessionInputFailureError({ code: 'host-not-ready' })
          const device = hosts.current.find(row => row.device_id === deviceId)
          const remoteId = !deviceId || device?.is_current_device ? null : deviceId
          if (remoteId && device && !device.is_online) throw new SessionInputFailureError({ code: 'host-offline' })
          const phone = device && isPhoneDevice(device)
          if (remoteId && !phone) {
            const version = nativeInputVersion(remoteId, sessionId)
            if (![1, 2].some(supported => supported === version)) throw new SessionInputFailureError({ code: 'host-not-ready' })
          }
          const extras = (['files', 'attachments', 'annotations'] as const)
            .filter(key => input[key]?.length).map(key => [key, input[key]] as const)
          const request = { conversationId: sessionId, text, ...(steerIfBusy ? { steerIfBusy: true as const } : {}), ...Object.fromEntries(extras) }
          if (phone) {
            const { invokePhoneHost } = await import('@/mobile/local-agent/phoneHostRpc')
            const result = await invokePhoneHost<{ accepted?: boolean }>(device.device_id, 'sessionTimeline.sessionSend', [{ ...request, clientRequestId: id }])
            if (!result.accepted) throw new SessionInputFailureError({ code: 'phone-unconfirmed' })
          } else if (platform.kind === 'electron') {
            const { rpcOn } = await import('@/session/renderer/lib/ipc')
            const result = await rpcOn(remoteId).sessionTimeline.sessionSend({ ...request, clientMessageId: id })
            if (!result.ok) throw new SessionInputAdmissionError(result.error.message, sessionInputAdmission(result.error), result.error.code)
            if (result.value.clientMessageId !== id) throw new Error('Session host acknowledged another input')
          } else {
            const { sendSessionInput } = await import('@/components/session-watch/sessionpage-rpc')
            if (!deviceId) throw new Error('Remote session input has no device')
            await sendSessionInput(deviceId, { ...request, clientMessageId: id })
          }
        },
      })),
      setSessionInputEnqueueCheck(input => {
        if (omittedFiles(input)) throw new Error(translateSessionMessage('composer.attachmentHostUpdateRequired'))
        const device = input.annotations?.length && input.deviceId && hosts.current.find(row => row.device_id === input.deviceId)
        // An older host would deliver the words and lose the comments. Refuse before putting the row on its queue.
        if (device && !device.is_current_device && device.capabilities.task_annotations !== 1) {
          throw new Error(translateSessionMessage('composer.annotationHostUpdateRequired'))
        }
      }),
      box.subscribe(publishRows),
      subscribeDeviceSessions(() => box.kick(SESSION_INPUT)),
    ]
    void importLegacyWrites(accountId).then(publishRows, error =>
      rendererLogger('session/input-outbox').error({ error: String(error) }, 'Writes queued by the previous build could not be moved'))
    publishRows()
    return () => {
      active = false
      for (const stop of stops) stop()
      for (const id of failures.keys()) clearFailure(id)
      if (own.accountId === accountId) { own.accountId = null; own.rows = EMPTY; changed() }
    }
  }, [accountId])
  useEffect(() => {
    if (platform.kind !== 'electron') return watchPhoneSessionSendQueues(accountId)
    const stopNative = watchSessionSendQueues(accountId, () => hosts.current.find(device => device.is_current_device)?.device_id,
      input => { const device = hosts.current.find(device => device.device_id === input.deviceId); return !device || !isPhoneDevice(device) })
    const stopPhone = watchPhoneSessionSendQueues(accountId, { phoneHostsOnly: true })
    return () => { stopNative(); stopPhone() }
  }, [accountId])
  useEffect(() => { outbox().kick(SESSION_INPUT) }, [devices, phones])
  return <><ChatSummariesHost /><NativeConversationReadHost /></>
}
