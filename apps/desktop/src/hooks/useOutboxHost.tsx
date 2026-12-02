import { state, changed, EMPTY, publishRows, sessionInputKind, sessionInputSteeringAvailable, setSessionInputEnqueueCheck, SESSION_INPUT } from '@/lib/outbox/kinds/sessionInput'
import { SessionInputAdmissionError, sessionInputAdmission } from '@gugu/core/shared/sessionInputAdmission'
import { NativeConversationReadHost } from '@/components/chat/NativeConversationReadHost'
import { ChatSummariesHost } from '@/components/chat/ChatSummariesHost'
import { useLocalSessionDirectory } from './useLocalSessionDirectory'
import { useEffect, useRef, type RefObject } from 'react'
import type { Device } from '@gugu/core/shared/types/chat'
import { isPhoneDevice } from '@gugu/core/cloud/devices'
import { SESSION_ATTACHMENT_PROTOCOL } from '@gugu/session-core/session-record/contract'
import { useDevicesStore } from '@/store/devicesContext'
import { getRendererSession } from '@/lib/sessionPublication'
import { platform } from '@/platform'
import { SessionInputFailureError, withoutQueuedAttachments, type SessionInput } from '@/lib/sessionInput'
import { translateSessionMessage } from '@renderer/localization/locale-store'
import { rendererLogger } from '@/lib/log'
import { liveDeviceSessions, subscribeDeviceSessions } from '@/session/shared/remote-sessions/session-directory'
import { watchSessionSendQueues } from '@/lib/sessionSendQueueHost'
import { watchPhoneSessionSendQueues } from '@/components/session-watch/phone-send-queue-host'
import { ensureKind, outbox, type Outbox, type OutboxItem } from '@/lib/outbox'
import { readOutboxKind } from '@/lib/outbox/kinds/read'
import { importLegacyWrites } from '@/lib/outbox/legacy'
import { nativeInputFailureNotice, runNativeInputAction } from '@/lib/nativeInputFailureNotice'
import { sessionInputFailureText } from '@/lib/pendingSessionInput'

/**
 * Runs with the signed-in shell, including while the conversation itself is closed: the account's outbox kinds that
 * need no chat store (session inputs, read positions, App change notices), and the rows the session pages read.
 */
export function OutboxHost({ accountId }: { accountId: string }) {
  const { devices, phones } = useDevicesStore()
  useLocalSessionDirectory(accountId, devices.find(device => device.is_current_device)?.device_id)
  const hosts = useRef([...devices, ...(phones ?? [])])
  hosts.current = [...devices, ...(phones ?? [])]
  useEffect(() => mountSessionInputOutbox(accountId, hosts), [accountId])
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

function mountSessionInputOutbox(accountId: string, hosts: RefObject<readonly Device[]>) {
  let active = true
  const own = state()
  own.accountId = accountId
  own.rows = EMPTY
  own.valid = () => active && own.accountId === accountId && getRendererSession()?.user.id === accountId
  const box = outbox()
  const notices = sessionInputFailureNotices(accountId, () => own.valid(), box)
  // Static kinds stay registered: what a previous run queued drains from the start.
  ensureKind(box, readOutboxKind)
  const stops = [
    box.register(sessionInputKind({
      // A queued file sent to an old host keeps its caption and explains what was omitted.
      prepare: async input => oldAttachmentHost(input, hosts) ? withoutQueuedAttachments(input, input.files!.length) : input,
      onState: notices.onState,
      onSettled: input => notices.clearFailure(input.id),
      send: input => sendOutboxInput(input, hosts),
    })),
    setSessionInputEnqueueCheck(input => {
      if (oldAttachmentHost(input, hosts)) throw new Error(translateSessionMessage('composer.attachmentHostUpdateRequired'))
      if (oldAnnotationHost(input, hosts)) throw new Error(translateSessionMessage('composer.annotationHostUpdateRequired'))
    }),
    box.subscribe(publishRows),
    // A host that came back, or a session that became ready, takes what was waiting for it.
    subscribeDeviceSessions(() => box.kick(SESSION_INPUT)),
  ]
  void importLegacyWrites(accountId).then(publishRows, error =>
    rendererLogger('session/input-outbox').error({ error: String(error) }, 'Writes queued by the previous build could not be moved'))
  publishRows()
  return () => {
    active = false
    for (const stop of stops) stop()
    notices.clearAll()
    if (own.accountId === accountId) { own.accountId = null; own.rows = EMPTY; changed() }
  }
}

function oldAttachmentHost(input: Pick<SessionInput, 'deviceId' | 'sessionId' | 'files'>, hosts: RefObject<readonly Device[]>) {
  if (!input.files?.length || !input.deviceId) return false
  const device = hosts.current.find(row => row.device_id === input.deviceId)
  if (!device?.is_online || device.is_current_device) return false
  const version = device.capabilities.remote_protocol
  if (isPhoneDevice(device)) return typeof version !== 'number' || version < SESSION_ATTACHMENT_PROTOCOL
  const native = liveDeviceSessions()[input.deviceId]?.sessions.find(row => row.conversationId === input.sessionId)?.nativeInputVersion
  return native === 1
}

// A host that does not report `task_annotations` would take the words and drop the comments: refuse before queueing.
function oldAnnotationHost(input: Pick<SessionInput, 'deviceId' | 'annotations'>, hosts: RefObject<readonly Device[]>) {
  if (!input.annotations?.length || !input.deviceId) return false
  const device = hosts.current.find(row => row.device_id === input.deviceId)
  return !!device && !device.is_current_device && device.capabilities.task_annotations !== 1
}

function sessionInputFailureNotices(accountId: string, valid: () => boolean, box: Outbox) {
  const failures = new Map<string, { description: string | null; notice: ReturnType<typeof nativeInputFailureNotice> }>()
  const clearFailure = (id: string) => {
    failures.get(id)?.notice.discard()
    failures.delete(id)
  }
  const onState = (input: SessionInput, status: OutboxItem['state']) => {
    if (!valid() || input.accountId !== accountId) return
    const previous = failures.get(input.id)
    if (status === 'queued' && previous) previous.description = null
    if (status !== 'failed' || !input.failure) return
    const description = sessionInputFailureText(input.failure)
    if (previous?.description === description) return
    const notice = previous?.notice ?? nativeInputFailureNotice(accountId, input.sessionId, input.id, input.deviceId)
    failures.set(input.id, { description, notice })
    notice.begin().failed({
      title: translateSessionMessage('acpFailure.sendMessage'),
      description,
      tier: 'error',
      action: { label: translateSessionMessage('transcript.retrySend'), onClick: () => {
        if (!valid()) return
        void runNativeInputAction(input.sessionId, input.id, input.deviceId, () => box.retry(input.id))
      } },
    })
  }
  const clearAll = () => {
    for (const id of failures.keys()) clearFailure(id)
  }
  return { onState, clearFailure, clearAll }
}

async function sendOutboxInput(input: SessionInput, hosts: RefObject<readonly Device[]>) {
  if (input.steerIfBusy && !sessionInputSteeringAvailable(input.sessionId)) throw new SessionInputFailureError({ code: 'host-not-ready' })
  const { device, remoteId } = resolveOutboxInputHost(input, hosts)
  const request = outboxInputRequest(input)
  if (device && isPhoneDevice(device)) {
    const { invokePhoneHost } = await import('@/mobile/local-agent/phoneHostRpc')
    const result = await invokePhoneHost<{ accepted?: boolean }>(device.device_id, 'sessionTimeline.sessionSend', [{ ...request, clientRequestId: input.id }])
    if (!result.accepted) throw new SessionInputFailureError({ code: 'phone-unconfirmed' })
  } else if (platform.kind === 'electron') {
    const { rpcOn } = await import('@/session/renderer/lib/ipc')
    const result = await rpcOn(remoteId).sessionTimeline.sessionSend({ ...request, clientMessageId: input.id })
    if (!result.ok) throw new SessionInputAdmissionError(result.error.message, sessionInputAdmission(result.error), result.error.code)
    if (result.value.clientMessageId !== input.id) throw new Error('Session host acknowledged another input')
  } else {
    const { sendSessionInput } = await import('@/components/session-watch/sessionpage-rpc')
    if (!input.deviceId) throw new Error('Remote session input has no device')
    await sendSessionInput(input.deviceId, { ...request, clientMessageId: input.id })
  }
}

function resolveOutboxInputHost(input: SessionInput, hosts: RefObject<readonly Device[]>) {
  const device = hosts.current.find(device => device.device_id === input.deviceId)
  // This computer is named either way (no device id, or its own id); either way its own host answers over IPC.
  const remoteId = !input.deviceId || device?.is_current_device ? null : input.deviceId
  if (remoteId && device && !device.is_online) throw new SessionInputFailureError({ code: 'host-offline' })
  if (remoteId && !(device && isPhoneDevice(device))) {
    const summary = liveDeviceSessions()[remoteId]?.sessions.find(session => session.conversationId === input.sessionId)
    if (summary?.nativeInputVersion !== 1 && summary?.nativeInputVersion !== 2) throw new SessionInputFailureError({ code: 'host-not-ready' })
  }
  return { device, remoteId }
}

function outboxInputRequest(input: SessionInput) {
  return {
    conversationId: input.sessionId,
    text: input.text,
    ...(input.steerIfBusy ? { steerIfBusy: true as const } : {}),
    ...(input.files?.length ? { files: input.files } : {}),
    ...(input.attachments?.length ? { attachments: input.attachments } : {}),
    ...(input.annotations?.length ? { annotations: input.annotations } : {}),
  }
}
