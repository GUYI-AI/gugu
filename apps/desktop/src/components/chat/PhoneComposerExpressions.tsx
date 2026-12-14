import { useTranslation } from 'react-i18next'
import { PhoneChatKeyboard, PhoneChatSmile } from '@/lib/icons'
import { PhoneGlyphSwap } from '@gugu/session-ui/react/components'
import { ComposerToolbarButton } from './ComposerAttachButton'

export function PhoneComposerKeyboardIcon() {
  return <PhoneChatKeyboard aria-hidden />
}

/** The phone's expressions key: it opens the tray below the draft, and while the tray is open it is the way back to the keyboard. */
export function PhoneComposerExpressionButton({ open, disabled, controls, onClick }: {
  open: boolean; disabled: boolean; controls?: string; onClick: () => void
}) {
  const { t } = useTranslation('messaging')
  const title = t(open ? 'composerExpressions.keyboard' : 'composerExpressions.title')
  return <ComposerToolbarButton title={title} aria-label={title} aria-controls={controls} aria-expanded={open} disabled={disabled}
    data-phone-expressions="" data-phone-keyboard={open || undefined}
    data-testid="chat-composer-expressions" onClick={onClick}><PhoneGlyphSwap swapped={open} main={<PhoneChatSmile />} alt={<PhoneComposerKeyboardIcon />} /></ComposerToolbarButton>
}
