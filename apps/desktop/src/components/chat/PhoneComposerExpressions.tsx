import { useTranslation } from 'react-i18next'
import { PhoneChatKeyboard, PhoneChatSmile, Smile } from '@/lib/icons'
import { PhoneGlyphSwap } from '@gugu/session-ui/react/components'
import { ComposerToolbarButton } from './ComposerAttachButton'

export function PhoneComposerKeyboardIcon({ signedLayout }: { signedLayout?: boolean }) {
  return signedLayout ? <PhoneChatKeyboard aria-hidden /> :
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
      <rect x="2.75" y="5.75" width="18.5" height="12.5" rx="3" />
      <path d="M7 10h.01M10.33 10h.01M13.67 10h.01M17 10h.01M7 14h.01M10 14h4M17 14h.01" />
    </svg>
}

export function PhoneComposerExpressionButton({ open, disabled, matchMicrophone, inFlow, signedLayout, controls, onClick }: {
  open: boolean; disabled: boolean; matchMicrophone?: boolean; inFlow?: boolean; signedLayout?: boolean; controls?: string; onClick: () => void
}) {
  const { t } = useTranslation('messaging')
  const ExpressionIcon = signedLayout ? PhoneChatSmile : Smile
  const keyboard = inFlow && open
  const title = t(keyboard ? 'composerExpressions.keyboard' : 'composerExpressions.title')
  return <ComposerToolbarButton title={title} aria-label={title} aria-haspopup={inFlow ? undefined : 'dialog'} aria-controls={controls} aria-expanded={open} disabled={disabled}
    data-phone-expressions="" data-phone-keyboard={keyboard || undefined} data-phone-session-expression={matchMicrophone || undefined}
    data-testid="chat-composer-expressions" onClick={onClick}>{signedLayout ? <PhoneGlyphSwap swapped={!!keyboard} main={<ExpressionIcon />} alt={<PhoneComposerKeyboardIcon signedLayout />} /> : keyboard ? <PhoneComposerKeyboardIcon /> : <ExpressionIcon />}</ComposerToolbarButton>
}
