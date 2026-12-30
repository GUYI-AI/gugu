import { resourceLimitMessage } from '@gugu/core/cloud/resourceLimit'
import { atCapacity, useFriendLimit } from '@/lib/usage/useLimitItems'
import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AskSheet } from '../ui/Ask'
import { Field } from '../ui/Field'
import { Button } from '../ui/Button'
import { messageForUser } from '../../lib/userFacingError'
import { isImeComposing } from '@/lib/ime'
import { PersonSheetHeading } from './AliasSheet'

export type FriendRequestPeer = { id: string; name: string; avatarUrl?: string | null }

/** The note sent with a friend request: may be left empty. After a failed send it stays, to be sent again. One size in
 * every state: a failure has its line kept free, the send button keeps the width of its longest label. */
export function FriendRequestSheet({ peer, onSend, onClose }: {
  peer: FriendRequestPeer
  onSend: (note: string) => Promise<void>
  onClose: () => void
}) {
  const { t } = useTranslation('contacts')
  const [note, setNote] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const quota = useFriendLimit(true, false)
  const refusal = resourceLimitMessage(error)
  const blocked = atCapacity(quota) || !!refusal
  const inFlight = useRef(false)
  const close = () => { if (!inFlight.current) onClose() }
  const send = async () => {
    if (inFlight.current || blocked) return
    inFlight.current = true
    setSending(true)
    setError(null)
    let sent = false
    try {
      await onSend(note)
      sent = true
    } catch (failure) {
      setError(messageForUser(failure, { fallback: messageForUser(failure) }))
    } finally {
      inFlight.current = false
      setSending(false)
    }
    if (sent) onClose()
  }
  return (
    <AskSheet onClose={close} ariaLabel={t('friendSearch.requestTitle')} testId="friend-request-sheet"
      title={<PersonSheetHeading name={peer.name} avatarUrl={peer.avatarUrl} seed={peer.id} isAgent={false} line={t('friendSearch.requestTitle')} />}
      actions={<>
        <Button disabled={sending} onClick={close}>{t('common.cancel')}</Button>
        {/* Keeps the focus while sending: lost to the page, Escape would close the card behind, and this sheet with it. */}
        <Button variant="primary" disabled={sending || blocked} focusableWhenDisabled={sending} data-testid="friend-request-send" onClick={() => void send()}>
          <span className="grid justify-items-center">
            <span aria-hidden className="invisible [grid-area:1/1]">{t('friendSearch.send')}</span>
            <span className="[grid-area:1/1]">{sending ? t('friendSearch.sending') : error && !blocked ? t('common.retry') : t('friendSearch.send')}</span>
          </span>
        </Button>
      </>}
    >
      <Field.Root>
        <Field.Textarea
          rows={3}
          className="block resize-none"
          value={note}
          autoFocus
          maxLength={200}
          readOnly={sending}
          aria-label={t('friendSearch.notePlaceholder')}
          placeholder={t('friendSearch.notePlaceholder')}
          onChange={(event) => setNote(event.target.value)}
          onKeyDown={(event) => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !isImeComposing(event)) { event.preventDefault(); void send() } }}
        />
      </Field.Root>
      {blocked ? <div role="status" data-testid="friend-capacity" className="text-[length:var(--font-body)] text-[var(--fg)]">
        {refusal ?? quota?.message}
      </div> : <div role="alert" data-testid="friend-request-failed" className="gg-askbox-held text-[length:var(--font-caption)] leading-[var(--lh-caption)] text-[var(--danger-fg)]">
        {error ? <span className="line-clamp-2">{t('friendSearch.sendFailed', { detail: error })}</span> : null}
      </div>}
    </AskSheet>
  )
}
