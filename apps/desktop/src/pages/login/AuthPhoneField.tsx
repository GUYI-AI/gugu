import { flushSync } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { caretAfter, phoneDigits, spacedPhone } from '../../lib/phoneNumber'

/** A mainland mobile number, shown spaced; `value` and `onChange` are the bare digits. */
export function AuthPhoneField({ value, onChange }: { value: string; onChange: (digits: string) => void }) {
  const { t } = useTranslation('main')
  // Spacing rewrites the value, which would throw the caret to the end while a digit in the middle is corrected.
  const edit = (event: React.ChangeEvent<HTMLInputElement>) => {
    const input = event.target
    const before = input.value.slice(0, input.selectionStart ?? input.value.length).replace(/\D/g, '').length
    const digits = phoneDigits(input.value)
    flushSync(() => onChange(digits))
    const caret = caretAfter(spacedPhone(digits), before)
    input.setSelectionRange(caret, caret)
  }
  return <>
    <label htmlFor="gugu-auth-phone" className="gugu-auth-label">{t('auth.phone.label')}</label>
    <div className="gugu-auth-tel">
      <span aria-hidden="true">+86</span>
      <input id="gugu-auth-phone" className="gugu-auth-input" type="tel" inputMode="numeric" autoComplete="tel-national"
        value={spacedPhone(value)} placeholder={t('auth.phone.placeholder')} onChange={edit} />
    </div>
    {/* Signing in by phone first would open a second, empty account for someone who has one by email. */}
    <p className="gugu-auth-hint">{t('auth.phone.linkHint')}</p>
  </>
}
