import { retrySessionInput, useQueuedSessionInputs } from '@/lib/outbox/kinds/sessionInput'
import { useTranslation } from 'react-i18next'
import { readMessageQuote } from '@gugu/core/shared/ui/messageQuote'
import { readFileLinkLines } from '@gugu/core/shared/ui/fileLinkLines'
import { fileImageLinks, withoutFileImages } from '@gugu/session-core/acp/inline-file-images'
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
 * (`inputSendLook`): sending (a ring, its reason in the tooltip) or failed with its resend in place (none when its files must be chosen again).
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
  // The desktop task page lists every slot it already draws. A failed input without a projected slot still needs a row.
  // Phone transcripts already project every ordinary input.
  const inputs = pending.filter(input => input.queued === undefined ? waitingForConnection
    : input.failure && (input.queued || !mobile && inTranscript !== undefined))
    .filter(input => !drawnIds.has(mobile ? nativeMessageKey(input.id) : input.id))
  const retry = (id: string) => { void runNativeInputAction(sessionId, id, pending.find(input => input.id === id)?.deviceId ?? null, () => retrySessionInput(id)) }
  if (!inputs.length) return null
  return <div className="flex flex-col gap-2 px-3 py-2" data-native-input-queue="" data-composer-top-band="pending">
    {inputs.map(input => {
      const delivery = senderInputDelivery(input)
      return <div key={input.id} className="flex flex-col items-end gap-1" data-native-input-id={input.id}>
        <div className="flex items-end justify-end gap-1">
          <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-[var(--radius-thread)] bg-[var(--chat-bubble-user)] px-4 py-2 text-[length:var(--font-body)] text-[var(--chat-bubble-user-fg)]">
            {inputWords(input.text)}
          </div>
          {inputSendLook(delivery) === 'sending' ? <MessageSendingIndicator label={t('message.sendStatus.sending')}
            title={delivery.reason ? `${t('message.sendStatus.sending')}: ${delivery.reason}` : t('message.sendStatus.sending')} /> : null}
        </div>
        {delivery.retrying && <span role="status" className="text-xs">{delivery.reason}</span>}
        {inputSendLook(delivery) === 'failed' ? <div className="flex items-center gap-2 text-xs text-[var(--danger-fg)]" role="alert" data-send-state="failed">
          <span>{t('message.sendStatus.failed')}{delivery.reason ? ` : ${delivery.reason}` : ''}</span>
          {delivery.retryable ? <Button type="button" variant="ghost" size="sm" className="shrink-0 text-[var(--danger-fg)]" onClick={() => retry(input.id)}>{translateSessionMessage('transcript.retrySend')}</Button> : null}
        </div> : null}
      </div>
    })}
  </div>
}

/** Its words as the queue above the composer shows them (`queuedPromptView`): its files by name after them, never their links. */
function inputWords(text: string): string {
  const linked = readFileLinkLines(readMessageQuote(text)?.body ?? text)
  const words = conversationQuoteText(withoutFileImages(linked.text, () => true))
  const names = [...fileImageLinks(linked.text).map(link => link.label), ...linked.files.map(file => file.name)].join(', ')
  return [words, names].filter(Boolean).join(' · ')
}
