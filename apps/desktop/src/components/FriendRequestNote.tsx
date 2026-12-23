import { useTranslation } from 'react-i18next'
import { cn } from '@/lib/cn'
import { isImeComposing } from '@/lib/ime'
import { Button } from './ui/Button'
import { Field } from './ui/Field'

/** The step between 「添加」 and sending a friend request: a note (may be left empty), cancel, send. After a failed send
 * the note stays and the button retries. Shared by the search results, the profile card and the DM footer. */
export function FriendRequestNote({ note, sending, error, onNote, onCancel, onSend, className }: {
  note: string
  sending: boolean
  error: string | null
  onNote: (note: string) => void
  onCancel: () => void
  onSend: () => void
  className?: string
}) {
  const { t } = useTranslation('contacts')
  return (
    <div data-testid="friend-request-note" className={cn('flex flex-col gap-2', className)}>
      <Field.Textarea
        rows={2}
        value={note}
        autoFocus
        maxLength={200}
        disabled={sending}
        aria-label={t('friendSearch.requestTitle')}
        placeholder={t('friendSearch.notePlaceholder')}
        onChange={(event) => onNote(event.target.value)}
        onKeyDown={(event) => {
          if (isImeComposing(event)) return
          // Escape closes the note only, not the card or dialog around it.
          if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onCancel() }
          else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); onSend() }
        }}
      />
      {error ? <div role="alert" data-testid="friend-request-failed" className="text-[length:var(--font-caption)] text-[var(--danger-fg)]">{t('friendSearch.sendFailed', { detail: error })}</div> : null}
      <div className="flex items-center justify-between gap-3">
        <span className="text-[length:var(--font-caption)] leading-[var(--lh-body)] text-[var(--text-secondary)]">{t('friendSearch.noteHint')}</span>
        <span className="flex shrink-0 gap-2">
          <Button variant="ghost" size="sm" disabled={sending} onClick={onCancel}>{t('common.cancel')}</Button>
          <Button variant="primary" size="sm" disabled={sending} data-testid="friend-request-send" onClick={onSend}>
            {sending ? t('friendSearch.sending') : error ? t('common.retry') : t('friendSearch.send')}
          </Button>
        </span>
      </div>
    </div>
  )
}
