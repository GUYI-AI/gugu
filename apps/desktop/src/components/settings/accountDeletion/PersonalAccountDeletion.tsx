import { useTranslation } from 'react-i18next'
import { compareCreditAmounts } from '@gugu/core/billing/creditAmount'
import { formatCredits } from '@/lib/billing/spendingPowerCopy'
import { Button } from '../../ui/Button'
import { Field } from '../../ui/Field'
import { AskSheet, AskText } from '../../ui/Ask'
import { accountEmail } from '@gugu/core/shared/accountEmail'
import { useAuth } from '@/store/auth'
import { Checkbox } from '@renderer/lib/ui/checkbox'
import { SessionUiTheme } from '@/components/sessionpage/SessionUiTheme'
import { useTheme } from '@/store/theme'
import { SettingsRow } from '../SettingsPrimitives'
import { accountDeletionCanSubmit, type AccountDeletionView } from './accountDeletionView'
import '../../../i18n/registerSettingsCatalog'
import './account-deletion.css'

/** The approved single-dialog flow. A native operation owns every side effect. */
export function PersonalAccountDeletion({ view, onCancel }: { view: AccountDeletionView; onCancel: () => void }) {
  const { t } = useTranslation('settings')
  // An account made by phone has no email: its code comes by text message.
  // The placeholder a phone account gets when it signs a server in is not an email.
  const byPhone = accountEmail(useAuth().user?.email) === ''
  const codeLabel = t(byPhone ? 'accountDeletion.smsCode' : 'accountDeletion.code')
  const { theme } = useTheme()
  const ready = view.phase === 'ready'
  const busy = !['ready', 'unconfirmed', 'local-pending'].includes(view.phase)
  const hasCredits = view.remainingCredits !== null && compareCreditAmounts(view.remainingCredits, 0) > 0
  const canCancel = view.canCancel ?? (ready || view.phase === 'loading')
  const canSubmit = accountDeletionCanSubmit(view)
  const primary = view.phase === 'unconfirmed' ? view.onCheckResult
    : view.phase === 'local-pending' ? view.onRetryLocal : view.onDelete
  const primaryLabel = view.phase === 'unconfirmed' ? 'phoneCheckResult'
    : view.phase === 'local-pending' ? 'continueLocalCleanup' : 'entry'
  const status = view.phase === 'loading' ? 'loadingBalance'
    : view.phase === 'sending' ? 'sendingCode'
      : view.phase === 'preparing' ? 'preparing'
        : view.phase === 'confirming' ? 'deleting'
          : view.phase === 'cancelling' ? 'cancelling'
            : view.phase === 'unconfirmed' ? view.unknownBeforeConfirmation ? 'phoneRetryUnavailable' : 'closeResultUnknown'
              : view.phase === 'local-pending' ? 'phoneLocalPending' : null
  return <AskSheet onClose={() => { if (canCancel) onCancel() }} onEscape={() => !canCancel}
    closeOnBackdrop={canCancel} title={t('accountDeletion.entry')} zIndex="var(--z-settings-modal)"
    onSubmit={event => {
      event.preventDefault()
      if (canSubmit || view.phase === 'unconfirmed' || view.phase === 'local-pending') primary()
    }}
    actions={<>
      <Button onClick={onCancel} disabled={!canCancel}>{t('accountDeletion.cancel')}</Button>
      <Button type="submit" variant="danger" disabled={busy || (ready && !canSubmit)}>
        {t(`accountDeletion.${primaryLabel}`)}
      </Button>
    </>}>
    <div className="gg-account-deletion-impact">
      <p>{t('accountDeletion.compactImpact')}</p>
      <p>{t('accountDeletion.compactHistory')}</p>
    </div>
    {hasCredits && <label className="gg-askbox-check">
      <SessionUiTheme theme={theme}><Checkbox checked={view.waived} onCheckedChange={view.onWaive} disabled={!ready} /></SessionUiTheme>
      <span className="min-w-0">{t('accountDeletion.compactWaive', { amount: formatCredits(view.remainingCredits!) })}</span>
    </label>}
    <Field.Root invalid={!!view.error}>
      <Field.Label className="sr-only">{codeLabel}</Field.Label>
      <Field.InputGroup className="gg-account-deletion-code">
        <Field.Input variant="bare" value={view.code} onValueChange={value => view.onCode(value.replace(/\D/g, ''))}
          placeholder={codeLabel} inputMode="numeric" autoComplete="one-time-code" maxLength={6} disabled={!ready} />
        <Button variant="ghost" size="sm" disabled={!ready || view.remainingCredits === null} onClick={view.onResend}>
          {t(view.codeSent ? 'accountDeletion.resend' : 'accountDeletion.sendCode')}
        </Button>
      </Field.InputGroup>
      {view.error && <Field.Error match>{view.error}</Field.Error>}
    </Field.Root>
    {status && <AskText role="status">{t(`accountDeletion.${status}`)}</AskText>}
  </AskSheet>
}

export function PersonalAccountDeletionEntry({ available, personal, hasOriginalOperation = false, onOpen }: {
  available: boolean; personal: boolean; hasOriginalOperation?: boolean; onOpen: () => void
}) {
  const { t } = useTranslation('settings')
  if (!hasOriginalOperation && (!available || !personal)) return null
  return <SettingsRow title={t('accountDeletion.entry')}
    control={<Button variant="ghost" size="sm" onClick={onOpen} className="text-[var(--danger-fg)]">{t('accountDeletion.entry')}</Button>} />
}
