import { useTranslation } from 'react-i18next'
import { PhoneChatKeyboard, PhoneChatSmile } from '@/lib/icons'
import { PhoneGlyphSwap } from '@gugu/session-ui/react/components'
import { PhoneComposerControl } from '@/mobile/composer/PhoneComposerControls'

/** The phone's expressions key: it opens the tray below the draft, and while the tray is open it is the way back to the keyboard. */
export function PhoneComposerExpressionButton({ open, disabled, controls, onClick }: {
  open: boolean; disabled: boolean; controls?: string; onClick: () => void
}) {
  const { t } = useTranslation('messaging')
  const title = t(open ? 'composerExpressions.keyboard' : 'composerExpressions.title')
  return <PhoneComposerControl label={title} aria-controls={controls} aria-expanded={open} disabled={disabled}
    data-phone-expressions="" data-phone-keyboard={open || undefined}
    testId="chat-composer-expressions" onClick={onClick} icon={<PhoneGlyphSwap swapped={open} main={<PhoneChatSmile />} alt={<PhoneChatKeyboard aria-hidden />} />} />
}
