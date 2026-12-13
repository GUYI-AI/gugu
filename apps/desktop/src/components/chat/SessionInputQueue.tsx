import { retrySessionInput, useQueuedSessionInputs } from '@/lib/outbox/kinds/sessionInput'
import { useTranslation } from 'react-i18next'
import { readFileLinkLines } from '@gugu/core/shared/ui/fileLinkLines'
import { readMessageQuote } from '@gugu/core/shared/ui/messageQuote'
import { conversationQuoteText } from '@session-chat/state/conversation-quote-text'
import { inputSendLook } from '@session-chat/state/pending-prompt'
import { MessageSendingIndicator } from './MessageSendingIndicator'
import { translateSessionMessage } from '@renderer/localization/locale-store'
import { senderInputDelivery } from '@/lib/pendingSessionInput'
import { useMobileShell } from '@/hooks/useMobileShell'
import { runNativeInputAction } from '@/lib/nativeInputFailureNotice'
import { Button } from '@/components/ui/Button'
import { nativeMessageKey } from '@gugu/session-core/session-record/native-read'

/**
 * This sender's inputs its host does not hold yet; once held, the transcript draws them. One of three looks
 * (`inputSendLook`): sending (a ring, its reason in the tooltip) or failed with its resend in place.
 */
export function SessionInputQueue({ sessionId, waitingForConnection, inTranscript }: {
  sessionId: string; waitingForConnection: boolean
  /** Inputs already drawn in the transcript or composer queue: one place per message. */
  inTranscript?: readonly string[]
}) {
  const pending = useQueuedSessionInputs(sessionId)
  const { t } = useTranslation('messaging')
  const mobile = useMobileShell()
  const drawnIds = new Set(mobile ? inTranscript?.map(nativeMessageKey) : inTranscript)
  // The desktop task page lists every slot it already draws. Other failures still need a row, including
  // a second ordinary upload behind the occupied slot. Phone transcripts already project every ordinary input.
  const inputs = pending.filter(input => input.queued === undefined ? waitingForConnection
    : input.failure && (input.queued || !mobile && inTranscript !== undefined))
    .filter(input => !drawnIds.has(mobile ? nativeMessageKey(input.id) : input.id))
  const retry = (id: string) => { void runNativeInputAction(sessionId, id, pending.find(input => input.id === id)?.deviceId ?? null, () => retrySessionInput(id)) }
  if (!inputs.length) return null
  return <div className="flex flex-col gap-2 px-3 py-2" data-native-input-queue="" data-composer-top-band="pending">
    {inputs.map(input => {
      const delivery = senderInputDelivery(input)
      const { text, lines } = readFileLinkLines(readMessageQuote(input.text)?.body ?? input.text)
      return <div key={input.id} className="flex flex-col items-end gap-1" data-native-input-id={input.id}>
        <div className="flex items-end justify-end gap-1">
          <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-[var(--radius-thread)] bg-[var(--chat-bubble-user)] px-4 py-2 text-[length:var(--font-body)] text-[var(--chat-bubble-user-fg)]">
            {[conversationQuoteText(text), ...lines.map(file => file.name)].filter(Boolean).join('\n')}
          </div>
          {inputSendLook(delivery) === 'sending' ? <MessageSendingIndicator label={t('message.sendStatus.sending')}
            title={delivery.reason ? `${t('message.sendStatus.sending')}: ${delivery.reason}` : t('message.sendStatus.sending')} /> : null}
        </div>
        {inputSendLook(delivery) === 'failed' ? <div className="flex items-center gap-2 text-xs text-[var(--danger-fg)]" role="alert" data-send-state="failed">
          <span>{t('message.sendStatus.failed')}{delivery.reason ? ` : ${delivery.reason}` : ''}</span>
          <Button type="button" variant="ghost" size="sm" className="shrink-0 text-[var(--danger-fg)]" onClick={() => retry(input.id)}>{translateSessionMessage('transcript.retrySend')}</Button>
        </div> : null}
      </div>
    })}
  </div>
}
