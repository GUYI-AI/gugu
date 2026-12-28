import { useCallback, useMemo, useState } from 'react'
import type { SessionCondition } from '@gugu/session-chat-ui'
import type { TranscriptTurn } from '@gugu/session-core/acp/client'
import { DELIVERY_META, type InsertDelivery } from '@gugu/session-core/session-record/contract'
import type { LifeView } from '@/session/shared/core/sessions/session-life'
import { messageForUser } from '@/lib/userFacingError'
import { startFailureText } from '@renderer/features/sessions/gugu-reason'
import { sessionStartUnreachable } from '@renderer/features/sessions/session-input-failure-copy'
import { translateSessionMessage } from '@/session/renderer/localization/locale-store'
import { machineRpc } from './sessionpage-rpc'

/**
 * Whether the timeline draws a message a failed start holds. It says 「见下方」, so the page reads the host's life view
 * for the row below instead of waiting for a push that may never come.
 */
export function heldByFailedStart(turns: readonly TranscriptTurn[]): boolean {
  return turns.some(turn => turn.items.some(item => item.kind === 'message'
    && (item._meta?.[DELIVERY_META] as InsertDelivery | undefined)?.state === 'awaiting-choice'))
}

/**
 * A start the host holds as failed, as the conversation's last row with its retry, like the desktop chat panel's: a
 * message held by it says 「见下方」. The host's life view alone decides whether the row is there.
 */
export function useHostStartFailure(view: LifeView | null,
  { deviceId, sessionId, local, phoneHost, machine, onError }: {
    deviceId: string; sessionId: string; local: boolean; phoneHost: boolean
    /** The name of the other computer it runs on; null = this one. */
    machine: string | null
    onError: (message: string | null) => void
  },
) {
  const failure = view?.kind === 'failed' ? view.failure : null
  const [retrying, setRetrying] = useState<string | null>(null)
  const pending = retrying === sessionId
  // Said on every render, so it follows the language; the row is rewritten only when one of its words changes.
  const unreachable = failure ? sessionStartUnreachable(failure, translateSessionMessage) : null
  const text = unreachable?.text ?? (failure ? startFailureText(failure.message, translateSessionMessage, machine) : undefined)
  const raw = unreachable?.details
  const retryWord = translateSessionMessage('transcript.condition.retry')
  const condition = useMemo((): SessionCondition | null => text === undefined ? null : {
    code: 'start-failed', label: text, detail: raw ?? text, ...(raw ? { raw } : {}),
    actions: [{ label: retryWord, pending }],
  }, [text, raw, retryWord, pending])
  const retry = useCallback(() => {
    setRetrying(sessionId)
    onError(null)
    void machineRpc(deviceId, local, phoneHost).sessions.lifeStart(sessionId, 'retry')
      .catch(error => onError(messageForUser(error)))
      .finally(() => setRetrying(null))
  }, [deviceId, sessionId, local, phoneHost, onError])
  return { condition, retry }
}
