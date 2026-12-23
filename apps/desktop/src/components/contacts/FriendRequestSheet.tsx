import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Sheet } from '../ui/Sheet'
import { Button } from '../ui/Button'
import { cn } from '@/lib/cn'
import { messageForUser } from '../../lib/userFacingError'
import { isImeComposing } from '@/lib/ime'
import { PersonSheetHeading, sheetInputClass } from './AliasSheet'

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
  const inFlight = useRef(false)
  const close = () => { if (!inFlight.current) onClose() }
  const send = async () => {
    if (inFlight.current) return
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
    <Sheet onClose={close} ariaLabel={t('friendSearch.requestTitle')} testId="friend-request-sheet" desktopWidth="min(400px, 100%)" mobileFitContent dimNested>
      <div className="flex flex-col px-5 pb-4 pt-5">
        <PersonSheetHeading name={peer.name} avatarUrl={peer.avatarUrl} seed={peer.id} isAgent={false} line={t('friendSearch.requestTitle')} />
        <textarea
          rows={3}
          className={cn(sheetInputClass, 'mt-4 block resize-none py-2')}
          value={note}
          autoFocus
          maxLength={200}
          readOnly={sending}
          aria-label={t('friendSearch.notePlaceholder')}
          placeholder={t('friendSearch.notePlaceholder')}
          onChange={(event) => setNote(event.target.value)}
          onKeyDown={(event) => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !isImeComposing(event)) { event.preventDefault(); void send() } }}
        />
        <div role="alert" data-testid="friend-request-failed" className="flex h-9 items-center text-[length:var(--font-caption)] leading-[var(--lh-caption)] text-[var(--danger-fg)]">
          {error ? <span className="line-clamp-2">{t('friendSearch.sendFailed', { detail: error })}</span> : null}
        </div>
        <div className="mt-2 flex justify-end gap-2">
          <Button variant="secondary" disabled={sending} onClick={close}>{t('common.cancel')}</Button>
          {/* Keeps the focus while sending: lost to the page, Escape would close the card behind, and this sheet with it. */}
          <Button variant="primary" disabled={sending} focusableWhenDisabled data-testid="friend-request-send" onClick={() => void send()}>
            <span className="grid justify-items-center">
              <span aria-hidden className="invisible [grid-area:1/1]">{t('friendSearch.send')}</span>
              <span className="[grid-area:1/1]">{sending ? t('friendSearch.sending') : error ? t('common.retry') : t('friendSearch.send')}</span>
            </span>
          </Button>
        </div>
      </div>
    </Sheet>
  )
}
