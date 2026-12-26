import { state, changed, EMPTY, publishRows, sessionInputKind, type SessionSend, setSessionInputEnqueueCheck, SESSION_INPUT } from '@/lib/outbox/kinds/sessionInput'
import { SessionInputAdmissionError, sessionInputAdmission } from '@gugu/core/shared/sessionInputAdmission'
import { NativeConversationReadHost } from '@/components/chat/NativeConversationReadHost'
import { ChatSummariesHost } from '@/components/chat/ChatSummariesHost'
import { useLocalSessionDirectory } from './useLocalSessionDirectory'
import { useEffect, useRef } from 'react'
import type { Device } from '@gugu/core/shared/types/chat'
import { isPhoneDevice } from '@gugu/core/cloud/devices'
import { CONTEXT_COMMAND } from '@gugu/session-core/acp/commands'
import { fileImageLinks, withoutFileImages } from '@gugu/session-core/acp/inline-file-images'
import { readFileLinkLines } from '@gugu/core/shared/ui/fileLinkLines'
import { i18n } from '@/i18n'
import { useDevicesStore } from '@/store/devicesContext'
import { getRendererSession } from '@/lib/sessionPublication'
import { platform } from '@/platform'
import { type SessionInput, SessionInputFailureError } from '@/lib/sessionInput'
import { translateSessionMessage } from '@renderer/localization/locale-store'
import { rendererLogger } from '@/lib/log'
import { liveDeviceSessions, subscribeDeviceSessions } from '@/session/renderer/lib/remote-sessions/session-directory'
import { ensureKind, outbox } from '@/lib/outbox'
import { readOutboxKind } from '@/lib/outbox/kinds/read'
import { importLegacyWrites } from '@/lib/outbox/legacy'
import { nativeInputFailureNotice, runNativeInputAction } from '@/lib/nativeInputFailureNotice'
import { sessionInputFailureText } from '@/lib/pendingSessionInput'
import { linkedPictureSizes } from '@/components/markdown/pictureBox'

function wireRequest(input: SessionInput) {
  const extras = (['attachments', 'annotations'] as const)
    .filter(key => input[key]?.length).map(key => [key, input[key]] as const)
  // A previous client may already have sent this persisted body. Its retry must match the host's receipt.
  const legacyFiles = 'files' in input && Array.isArray(input.files) ? input.files : undefined
  // The pictures' sizes go with the words (measured before their links were answered), so every reader draws them at
  // their size from the first frame; an older host ignores them.
  const pictureSizes = linkedPictureSizes(input.text)
  return { conversationId: input.sessionId, text: input.text, ...(legacyFiles?.length ? { files: legacyFiles } : {}), ...Object.fromEntries(extras),
    ...(pictureSizes ? { pictureSizes } : {}), ...(input.steerIfBusy ? { steerIfBusy: true as const } : {}) }
}

/** The signed-in account's outbox owns delivery of inputs, read positions and App notices even for unmounted conversations. */
export function OutboxHost({ accountId }: { accountId: string }) {
  const { devices, phones } = useDevicesStore()
  useLocalSessionDirectory(accountId, devices.find(device => device.is_current_device)?.device_id)
  const hosts = useRef<Device[]>([])
  hosts.current = [...devices, ...(phones ?? [])]
  const checkHosts = useRef(() => {})
  useEffect(() => {
    let active = true
    const own = state()
    Object.assign(own, { accountId, rows: EMPTY })
    own.valid = () => active && own.accountId === accountId && getRendererSession()?.user.id === accountId
    const nativeInputVersion = (deviceId: string, sessionId: string) => {
      const directory: Partial<ReturnType<typeof liveDeviceSessions>> = liveDeviceSessions()
      return directory[deviceId]?.sessions.find(row => row.conversationId === sessionId)?.nativeInputVersion
    }
    const box = outbox()
    let priorDevices = hosts.current, priorDirectory = liveDeviceSessions()
    checkHosts.current = () => {
      const directory = liveDeviceSessions()
      // A digest, a token refresh or somebody else's host coming online is not a recovery of this lane.
      box.kick(SESSION_INPUT, item => {
        const { deviceId, sessionId } = item.payload as SessionSend
        if (!deviceId) return false
        const online = (list: Device[]) => list.some(row => row.device_id === deviceId && row.is_online)
        // A phone put aside stops answering before the list calls it offline, and may be back before it ever does: heard from again, it is back.
        const seen = (list: Device[]) => Date.parse(list.find(row => row.device_id === deviceId)?.last_seen_at ?? '')
        const connected = (entries: typeof directory) => entries[deviceId]?.connected === true
        const advertised = (entries: typeof directory) => entries[deviceId]?.sessions.some(row =>
          row.conversationId === sessionId && (row.nativeInputVersion === 1 || row.nativeInputVersion === 2))
        return online(hosts.current) && !online(priorDevices) || connected(directory) && !connected(priorDirectory)
          || item.failure?.code === 'host-offline' && online(hosts.current) && seen(hosts.current) > seen(priorDevices)
          || item.failure?.code === 'host-not-ready' && !!advertised(directory) && !advertised(priorDirectory)
      })
      priorDevices = hosts.current
      priorDirectory = directory
    }
    const failures = new Map<string, { description: string | null; notice: ReturnType<typeof nativeInputFailureNotice> }>()
    const clearFailure = (id: string) => {
      failures.get(id)?.notice.discard()
      failures.delete(id)
    }
    // Keep static kinds registered so previous runs' writes can drain immediately.
    ensureKind(box, readOutboxKind)
    const stops = [
      box.register(sessionInputKind({
        onState: (input, status) => {
          if (!own.valid() || input.accountId !== accountId) return
          const previous = failures.get(input.id)
          if (status === 'queued' && previous) previous.description = null
          if (input.retrying && previous) previous.notice.discard()
          if (status !== 'failed' || !input.failure) return
          const description = sessionInputFailureText(input.failure)
          if (previous?.description === description) return
          const { id, sessionId, deviceId } = input
          const notice = previous?.notice ?? nativeInputFailureNotice(accountId, sessionId, id, deviceId)
          failures.set(id, { description, notice })
          notice.begin().failed({ title: translateSessionMessage('acpFailure.sendMessage'), description, tier: 'error',
            action: input.failure.code === 'send-failed' && input.failure.needsFile ? undefined : { label: translateSessionMessage('transcript.retrySend'), onClick: () => {
              if (own.valid()) void runNativeInputAction(sessionId, id, deviceId, () => box.retry(id))
            } },
          })
        },
        onSettled: input => clearFailure(input.id),
        send: async input => {
          const { deviceId, sessionId, id } = input
          const device = hosts.current.find(row => row.device_id === deviceId)
          const remoteId = !deviceId || device?.is_current_device ? null : deviceId
          if (remoteId && device && !device.is_online) throw new SessionInputFailureError({ code: 'host-offline' })
          const phone = device && isPhoneDevice(device)
          if (remoteId && !phone) {
            const version = nativeInputVersion(remoteId, sessionId)
            if (![1, 2].some(supported => supported === version)) throw new SessionInputFailureError({ code: 'host-not-ready' })
          }
          const request = wireRequest(input)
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
        const device = hosts.current.find(row => row.device_id === input.deviceId)
        // A phone host has neither command: it says so itself. A picture may stand ahead of the command.
        const command = device && isPhoneDevice(device) ? undefined : CONTEXT_COMMAND.exec(withoutFileImages(input.text, () => true))?.[1]
        if (command && (input.attachments?.length || fileImageLinks(input.text).length || readFileLinkLines(input.text).files.length)) {
          throw new Error(i18n.t('outbox.commandWithFiles', { ns: 'messaging', command: `/${command}` }))
        }
        if ((input.queued || input.steerIfBusy) && command === 'clear') throw new Error(i18n.t('outbox.clearWhileWorking', { ns: 'messaging' }))
        // An older host would deliver the words and lose the comments. Refuse before putting the row on its queue.
        if (input.annotations?.length && device && !device.is_current_device && device.capabilities.task_annotations !== 1) {
          throw new Error(translateSessionMessage('composer.annotationHostUpdateRequired'))
        }
      }),
      box.subscribe(publishRows),
      subscribeDeviceSessions(checkHosts.current),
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
  useEffect(() => { checkHosts.current() }, [devices, phones])
  return <><ChatSummariesHost /><NativeConversationReadHost /></>
}
