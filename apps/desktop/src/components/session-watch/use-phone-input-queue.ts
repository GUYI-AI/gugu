import { useEffect, useRef, useState } from 'react'
import type { TranscriptTurn } from '@gugu/session-core/acp/client'
import type { SessionpageQueueAction } from '@gugu/session-core/session-record/contract'
import { useConversationQueue, type ConversationQueueTarget } from '@/components/chat/useConversationQueue'
import { assistantTimelineClient, changeConversationQueue } from '@/components/assistant/assistantTimelineClient'
import { deleteQueuedSessionInput, editQueuedSessionInput, releaseQueuedSessionInput, reorderQueuedSessionInputs } from '@/lib/outbox/kinds/sessionInput'
import type { SessionInput } from '@/lib/sessionInput'
import { messageForUser } from '@/lib/userFacingError'
import { sessionSendQueueOrder } from '@/lib/sessionSendQueueOrder'
import { translateSessionMessage } from '@renderer/localization/locale-store'
import { sendPhoneQueuedInputNow } from './send-phone-queued-input-now'
import { canReleasePhoneInput, phoneManualHostPrompts, phoneQueuedPrompts } from './phone-input-queue'

type PhoneReleaseSnapshot = {
  ready: boolean
  working: boolean
  stopping: boolean
  turns: readonly TranscriptTurn[]
  inputs: readonly SessionInput[]
  hostedCount: number
}

type PhoneQueueError = { key: string; text: string }

/** Keep queue editing and its main-composer reservation shared; only the queue's owner handles a mutation. */
export function usePhoneInputQueue(target: ConversationQueueTarget, inputs: readonly SessionInput[],
  hosted: Parameters<typeof phoneManualHostPrompts>[0], turns: readonly TranscriptTurn[],
  working: boolean, stopping: boolean, ready: boolean, steers: boolean, authorizeRelease: () => boolean = () => true) {
  const [error, setError] = useState<PhoneQueueError | null>(null)
  const key = `${target.deviceId}/${target.sessionId}`
  const current = useRef(key)
  current.current = key
  const [retry, setRetry] = useState(0)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const hostedCount = hosted.length
  const releaseState = useRef({ ready, working, stopping, turns, inputs, hostedCount, authorizeRelease })
  releaseState.current = { ready, working, stopping, turns, inputs, hostedCount, authorizeRelease }
  const releasing = useRef(new Set<string>())
  const local = phoneQueuedPrompts(inputs)
  const remote = phoneManualHostPrompts(hosted)
  const write = async (action: SessionpageQueueAction) => {
    if (action.kind === 'reorder') {
      const order = sessionSendQueueOrder([...remote, ...local].map(prompt => prompt.id), new Set(local.map(prompt => prompt.id)), action.ids)
      if (!order) return
      if (order.local.length) await reorderQueuedSessionInputs(target.sessionId, order.local)
      if (order.host.length) await changeConversationQueue(target.local, target.deviceId, target.sessionId, { ...action, ids: order.host }, target.phoneHost)
    } else if (!local.some(prompt => prompt.id === action.id)) {
      await changeConversationQueue(target.local, target.deviceId, target.sessionId, action, target.phoneHost)
    } else if (action.kind === 'edit') {
      if (!await editQueuedSessionInput(action.id, action.text, action.queueEdit)) throw new Error(translateSessionMessage('acpFailure.editQueued'))
    } else if (action.kind === 'delete') {
      await deleteQueuedSessionInput(action.id)
    } else {
      if (target.phoneHost || (!action.steers && remote.length)) return sendPhoneQueuedInputNow(target, turns, action.id, action.steers)
      if (working && !action.steers) {
        const client = assistantTimelineClient(target.local)
        await client.cancelSessionTurn(target.deviceId, target.sessionId)
      }
      await releaseQueuedSessionInput(target.sessionId, turns, action.id, action.steers)
    }
  }
  const queue = useConversationQueue(target, [...remote, ...local], working, steers, write)
  useEffect(() => {
    const start = { ready, working, stopping, turns, inputs, hostedCount }
    if (!canStartPhoneRelease(start, local.length, releasing.current, key)) return
    releasing.current.add(key)
    void releaseQueuedSessionInput(target.sessionId, turns, undefined, false, () => {
      const latest = releaseState.current
      return phoneReleaseStillAuthorized(latest, turns, mounted.current, current.current === key)
    }).then(() => {
      if (current.current === key) setError(null)
    }, cause => {
      if (current.current === key) setError({ key, text: messageForUser(cause) })
    }).finally(() => {
      releasing.current.delete(key)
      const latest = releaseState.current
      if (phoneReleaseNeedsRetry(latest, start, mounted.current, current.current === key)) setRetry(value => value + 1)
    })
  }, [inputs, turns, ready, working, stopping, target.sessionId, key, local.length, hostedCount, retry])
  return { ...queue, error: queue.error ?? phoneQueueErrorForKey(error, key) }
}

function canStartPhoneRelease(snapshot: PhoneReleaseSnapshot, localCount: number, releasing: ReadonlySet<string>, key: string): boolean {
  return !!localCount && !snapshot.hostedCount && !releasing.has(key)
    && canReleasePhoneInput(snapshot.ready, snapshot.working, snapshot.stopping, snapshot.turns)
}

function phoneReleaseStillAuthorized(
  latest: PhoneReleaseSnapshot & { authorizeRelease: () => boolean },
  turns: readonly TranscriptTurn[],
  mounted: boolean,
  sameQueue: boolean,
): boolean {
  return mounted && sameQueue && latest.authorizeRelease() && !latest.hostedCount && latest.turns === turns
    && canReleasePhoneInput(latest.ready, latest.working, latest.stopping, latest.turns)
}

function phoneReleaseNeedsRetry(
  latest: PhoneReleaseSnapshot,
  start: PhoneReleaseSnapshot,
  mounted: boolean,
  sameQueue: boolean,
): boolean {
  return mounted && sameQueue && (latest.inputs !== start.inputs || latest.turns !== start.turns
    || latest.ready !== start.ready || latest.working !== start.working
    || latest.stopping !== start.stopping || latest.hostedCount !== start.hostedCount)
}

function phoneQueueErrorForKey(error: PhoneQueueError | null, key: string): string | null {
  return error?.key === key ? error.text : null
}
