import { useEffect, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { PasswordSyncView, PasswordWayOut } from '@gugu/core/shared/passwordBetaProtocol'
import { Lock } from '@/lib/icons'
import { passwordErrorText } from '@/lib/passwordErrorText'
import { Button } from '../ui/Button'
import { SettingsNote, SettingsPage } from '../settings/SettingsPrimitives'
import { Code, Confirm, RecoverSheet, RecoveryCodeSheet } from './passwordSheets'
import { MISSING_TEXT } from './passwordModel'
import { PasswordsLost, WayOutButton, type PasswordRun } from './PasswordWayOut'
import './password-unlock.css'

type LockedSync = Extract<PasswordSyncView, { state: 'joining' | 'blocked' | 'refused' }>

/** The recovery result survives replacing the locked entry with the approved device's password list. */
export function PasswordUnlockGate({ sync, lost, busy, error, run, clearError, children }: {
  sync?: PasswordSyncView; /** The list cannot be shown, and this is left to do. */ lost?: PasswordWayOut; busy: boolean; error: string; run: PasswordRun; clearError(): void; children(onRecovered: (code: string) => void): ReactNode
}) {
  const [newCode, setNewCode] = useState<string>()
  const locked = sync?.state === 'joining' || sync?.state === 'blocked' || sync?.state === 'refused'
  return <>
    {lost ? <PasswordsLost way={lost} busy={busy} error={error} run={run} clearError={clearError} onRecovered={setNewCode} />
      : locked ? <UnlockEntry sync={sync} busy={busy} error={error} run={run} clearError={clearError} onRecovered={setNewCode} /> : children(setNewCode)}
    {newCode && <RecoveryCodeSheet code={newCode} fresh onClose={() => setNewCode(undefined)} />}
  </>
}

const WAITING = { recover: 'passwords.wayOut.waitingRecover', reset: 'passwords.wayOut.waitingReset', retry: 'passwords.wayOut.waitingRetry' } as const
function UnlockEntry({ sync, busy, error, run, clearError, onRecovered }: {
  sync: LockedSync; busy: boolean; error: string; run: PasswordRun; clearError(): void; onRecovered(code: string): void
}) {
  const { t } = useTranslation('settings')
  const [recovering, setRecovering] = useState(false)
  const blocked = sync.state === 'blocked'
  if (sync.way) return <SettingsPage data-testid="password-unlock-settings">
    <section className="password-unlock-entry" aria-labelledby="password-unlock-title">
      <span className="password-unlock-icon" aria-hidden="true"><Lock size={22} /></span>
      <h2 id="password-unlock-title" className="password-unlock-title">{t('passwords.locked')}</h2>
      <p className="password-unlock-instruction text-balance">{t(WAITING[sync.way])}</p>
      <div className="password-unlock-recover flex flex-col items-center gap-2">
        {sync.way !== 'recover' && <Button variant="primary" disabled={busy} onClick={() => { void run({ type: 'retry' }) }}>{t('passwords.missingRetry')}</Button>}
        {sync.way !== 'retry' && <WayOutButton way={sync.way} kept={!!sync.kept} variant={sync.way === 'recover' ? 'primary' : 'ghost'} busy={busy} error={error} run={run} clearError={clearError} onRecovered={onRecovered} />}
      </div>
      {error && <SettingsNote tone="danger" role="alert">{error}</SettingsNote>}
    </section>
  </SettingsPage>
  return <SettingsPage data-testid="password-unlock-settings">
    <section className="password-unlock-entry" aria-labelledby="password-unlock-title">
      <span className="password-unlock-icon" aria-hidden="true"><Lock size={22} /></span>
      <h2 id="password-unlock-title" className="password-unlock-title">{t('passwords.locked')}</h2>
      {!blocked && <p className="password-unlock-instruction">{t('passwords.unlockInstruction')}</p>}
      {sync.state === 'refused'
        ? <Button disabled={busy} className="password-unlock-code-action" onClick={() => { void run({ type: 'sync-ask-again' }) }}>{t('passwords.askAgain')}</Button>
        : !blocked && <div className="password-unlock-code" data-testid="password-unlock-code">
          {sync.code ? <Code value={sync.code} /> : <span className="font-mono" aria-label={t('passwords.codeGenerating')}>··· ···</span>}
        </div>}
      <Button variant={blocked ? 'primary' : 'ghost'} className="password-unlock-recover" disabled={busy} onClick={() => { clearError(); setRecovering(true) }}>{t('passwords.unlockWithRecovery')}</Button>
      {sync.state === 'joining' && <p className="password-unlock-instruction text-balance">{t('passwords.wayOut.computerGone')}</p>}
      {!recovering && error && <SettingsNote tone="danger" role="alert">{error}</SettingsNote>}
    </section>
    {recovering && <RecoverSheet mode="unlock" busy={busy} error={error} onClose={() => { clearError(); setRecovering(false) }} onSubmit={async code => {
      const reply = await run({ type: 'sync-recover', code })
      if (reply?.recoveryCode) onRecovered(reply.recoveryCode)
    }} />}
  </SettingsPage>
}

/** They are to be put back, or gone on without, asked first. Where the cloud has them there is nothing to decide. */
export function PasswordsMissing({ code, busy, error, run, clearError }: { code: keyof typeof MISSING_TEXT; busy: boolean; error: string; run: PasswordRun; clearError(): void }) {
  const { t } = useTranslation('settings')
  // What a retry said ends with this page: the passwords can come back by themselves.
  useEffect(() => clearError, [clearError])
  const [asking, setAsking] = useState(false)
  return <SettingsPage data-testid="password-missing">
    <section className="password-unlock-entry" aria-labelledby="password-missing-title">
      <span className="password-unlock-icon" aria-hidden="true"><Lock size={22} /></span>
      <h2 id="password-missing-title" className="password-unlock-title">{t('passwords.missing')}</h2>
      <p className="password-unlock-instruction text-balance">{t(MISSING_TEXT[code])}</p>
      <Button variant="primary" className="password-unlock-recover" disabled={busy} onClick={() => { void run({ type: 'retry' }) }}>{t('passwords.missingRetry')}</Button>
      {code === 'DATA_MISSING' && <Button variant="ghost" className="password-unlock-recover" disabled={busy} onClick={() => setAsking(true)}>{t('passwords.startEmpty')}</Button>}
      {error && error !== passwordErrorText(code) && <SettingsNote tone="danger" role="alert">{error}</SettingsNote>}
    </section>
    {asking && <Confirm title={t('passwords.startEmptyTitle')} body={t('passwords.startEmptyBody')} action={t('passwords.startEmptyAction')} variant="primary" busy={busy} testId="password-start-empty"
      onClose={() => setAsking(false)} onConfirm={() => { void run({ type: 'start-empty' }).then(() => setAsking(false)) }} />}
  </SettingsPage>
}
