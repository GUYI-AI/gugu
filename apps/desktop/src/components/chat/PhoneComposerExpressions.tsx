import { lazy } from 'react'
import { useTranslation } from 'react-i18next'
import { Smile } from '@/lib/icons'
import { ComposerToolbarButton } from './ComposerAttachButton'

export const ComposerExpressionPicker = lazy(() => import('./ComposerExpressionPicker'))

export function PhoneComposerExpressionButton({ open, disabled, matchMicrophone, onClick }: {
  open: boolean; disabled: boolean; matchMicrophone?: boolean; onClick: () => void
}) {
  const { t } = useTranslation('messaging')
  const title = t('composerExpressions.title')
  return <ComposerToolbarButton title={title} aria-label={title} aria-haspopup="dialog" aria-expanded={open} disabled={disabled}
    data-phone-expressions="" data-phone-session-expression={matchMicrophone || undefined} data-testid="chat-composer-expressions" onClick={onClick}><Smile /></ComposerToolbarButton>
}
