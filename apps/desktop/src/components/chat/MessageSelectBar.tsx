import { useTranslation } from 'react-i18next'
import { Share, Trash, X } from '@/lib/icons'
import { Button } from '../ui/Button'
import { IconButton } from '../ui/IconButton'
import './selection/selection-bar.css'
import './messageSelect.css'

/**
 * @@@multi-select (#988) — the picked messages' actions, in the composer's place. The same bar as the conversation list's
 * (count, icon and word actions, ✕): opaque, one row on a phone too.
 */
export function MessageSelectBar({ mobile, count, onForward, onDelete, onExit }: {
  mobile: boolean
  count: number
  onForward: () => void
  onDelete: () => void
  onExit: () => void
}) {
  const { t } = useTranslation('messaging')
  const label = t('chatArea.selectedMessages', { count })
  return (
    <div className="gg-message-select-slot" data-phone={mobile || undefined}>
      <div role="toolbar" aria-label={label} className="gg-selection-bar gg-message-select-bar" data-testid="message-select-bar">
        <span className="gg-message-select-count">{label}</span>
        <Button variant="ghost" size="md" disabled={count === 0} onClick={onForward}><Share size={mobile ? 20 : 16} aria-hidden="true" />{t('forward.title')}</Button>
        <Button variant="ghost" size="md" className="gg-message-select-delete" disabled={count === 0} onClick={onDelete}><Trash size={mobile ? 20 : 16} aria-hidden="true" />{t('message.actions.delete')}</Button>
        <span className="gg-selection-divider" aria-hidden="true" />
        <IconButton size="md" aria-label={t('common.cancel')} title={t('common.cancel')} onClick={onExit}><X /></IconButton>
      </div>
    </div>
  )
}
