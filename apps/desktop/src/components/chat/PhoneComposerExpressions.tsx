import { useTranslation } from 'react-i18next'
import { PhoneChatKeyboard, PhoneChatSmile, Smile } from '@/lib/icons'
import { ComposerToolbarButton } from './ComposerAttachButton'

export function PhoneComposerKeyboardIcon() {
  return <PhoneChatKeyboard aria-hidden />
}

export function PhoneComposerExpressionButton({ open, disabled, matchMicrophone, inFlow, controls, onClick }: {
  open: boolean; disabled: boolean; matchMicrophone?: boolean; inFlow?: boolean; controls?: string; onClick: () => void
}) {
  const { t } = useTranslation('messaging')
  const ExpressionIcon = inFlow ? PhoneChatSmile : Smile
  const keyboard = inFlow && open
  const title = t(keyboard ? 'composerExpressions.keyboard' : 'composerExpressions.title')
  return <ComposerToolbarButton title={title} aria-label={title} aria-haspopup={inFlow ? undefined : 'dialog'} aria-controls={controls} aria-expanded={open} disabled={disabled}
    data-phone-expressions="" data-phone-keyboard={keyboard || undefined} data-phone-session-expression={matchMicrophone || undefined}
    data-testid="chat-composer-expressions" onClick={onClick}>{keyboard ? <PhoneComposerKeyboardIcon /> : <ExpressionIcon />}</ComposerToolbarButton>
}
