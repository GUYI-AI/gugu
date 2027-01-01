import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { PasswordUiCommand, PasswordUiReply, PasswordWayOut } from '@gugu/core/shared/passwordBetaProtocol'
import { Lock } from '@/lib/icons'
import { Button } from '../ui/Button'
import { SettingsGroup, SettingsNote, SettingsPage, SettingsRow } from '../settings/SettingsPrimitives'
import { Confirm, RecoverSheet } from './passwordSheets'
import './password-unlock.css'

export type PasswordRun = (command: PasswordUiCommand) => Promise<Extract<PasswordUiReply, { ok: true }> | undefined>
interface WayOutProps { way: PasswordWayOut; /** Passwords here that open: they stay. */ kept: boolean; busy: boolean; error: string; run: PasswordRun; clearError(): void; onRecovered(code: string): void }

/** The button of one way out and what it asks before it is taken. The code itself gives up the lost key, once the cloud took it (`VaultSync.recover`). */
export function WayOutButton({ way, kept, variant, busy, error, run, clearError, onRecovered }: Omit<WayOutProps, 'way'> & { way: PasswordWayOut; variant: 'primary' | 'ghost' }) {
  const { t } = useTranslation('settings')
  const [asking, setAsking] = useState(false)
  const close = () => { clearError(); setAsking(false) }
  // Nothing is in the cloud, so there is nothing to confirm but that what is here goes there.
  const words = way === 'empty' && kept ? 'join' : way
  const sheet = () => {
    if (way === 'recover') return <RecoverSheet mode="unlock" busy={busy} error={error} onClose={close} onSubmit={async code => {
      const reply = await run({ type: 'sync-recover', code })
      if (reply?.recoveryCode) onRecovered(reply.recoveryCode)
    }} />
    const confirm = { busy, onClose: close, onConfirm: () => { void run({ type: 'way-out', way }).then(() => setAsking(false)) }, testId: `password-way-out-${words}` }
    if (words === 'reset') return <Confirm {...confirm} title={t('passwords.wayOut.resetTitle')} body={t('passwords.wayOut.resetBody')} more={t(kept ? 'passwords.wayOut.resetKept' : 'passwords.wayOut.resetEmpty')}
      check={t('passwords.wayOut.resetCheck')} action={t('passwords.wayOut.resetAction')} />
    if (words === 'empty') return <Confirm {...confirm} variant="primary" title={t('passwords.startEmptyTitle')} body={t('passwords.wayOut.emptyBody')} action={t('passwords.startEmptyAction')} />
    if (words === 'restore') return <Confirm {...confirm} variant="primary" title={t('passwords.wayOut.restoreTitle')} body={t('passwords.wayOut.restoreBody')} action={t('passwords.wayOut.restore')} />
    return <Confirm {...confirm} variant="primary" title={t('passwords.wayOut.joinTitle')} body={t(kept ? 'passwords.wayOut.joinKept' : 'passwords.wayOut.joinBody')} action={t('passwords.wayOut.join')} />
  }
  const label = { join: 'passwords.wayOut.join', recover: 'passwords.unlockWithRecovery', restore: 'passwords.wayOut.restore', reset: 'passwords.wayOut.reset', empty: 'passwords.startEmpty' } as const
  return <>
    <Button variant={variant} disabled={busy} onClick={() => { clearError(); setAsking(true) }}>{t(label[words])}</Button>
    {asking && sheet()}
  </>
}

const REASON = { join: 'passwords.wayOut.joinReason', recover: 'passwords.wayOut.recoverReason', restore: 'passwords.wayOut.restoreReason', reset: 'passwords.wayOut.resetReason', empty: 'passwords.wayOut.emptyReason' } as const
/** In place of the list: it does not open. ❌ starting over first: that is behind trying again. */
export function PasswordsLost(props: Omit<WayOutProps, 'kept'>) {
  const { t } = useTranslation('settings')
  const last = props.way === 'reset'
  const retry = <Button variant={last ? 'primary' : 'ghost'} disabled={props.busy} onClick={() => { void props.run({ type: 'retry' }) }}>{t('passwords.missingRetry')}</Button>
  const out = <WayOutButton {...props} kept={false} variant={last ? 'ghost' : 'primary'} />
  return <SettingsPage data-testid="password-lost">
    <section className="password-unlock-entry" aria-labelledby="password-lost-title">
      <span className="password-unlock-icon" aria-hidden="true"><Lock size={22} /></span>
      <h2 id="password-lost-title" className="password-unlock-title">{t('passwords.wayOut.title')}</h2>
      <p className="password-unlock-instruction text-balance">{t(REASON[props.way])}</p>
      <div className="password-unlock-recover flex flex-col items-center gap-2">{last ? <>{retry}{out}</> : <>{out}{retry}</>}</div>
      {props.error && <SettingsNote tone="danger" role="alert">{props.error}</SettingsNote>}
    </section>
  </SettingsPage>
}
/** Above the list, which opens: only the sync's key is lost, as where the system's key store began anew before the passwords
 * were first looked at here. Nothing can be saved until this is done. */
export function PasswordSyncLost(props: Omit<WayOutProps, 'kept'>) {
  const { t } = useTranslation('settings')
  const last = props.way === 'reset'
  return <SettingsGroup>
    <SettingsRow data-testid="password-sync-lost" title={t('passwords.wayOut.syncTitle')} description={t(last ? 'passwords.wayOut.syncReset' : 'passwords.wayOut.syncJoin')}
      control={<div className="flex gap-1">
        {last && <Button variant="ghost" size="sm" disabled={props.busy} onClick={() => { void props.run({ type: 'retry' }) }}>{t('passwords.missingRetry')}</Button>}
        <WayOutButton {...props} kept variant="ghost" />
      </div>} />
  </SettingsGroup>
}
