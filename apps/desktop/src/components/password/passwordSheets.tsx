import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import '@/i18n/registerSettingsCatalog'
import { platform } from '@/platform'
import { Button } from '../ui/Button'
import { Field } from '../ui/Field'
import { AskSheet, AskText } from '../ui/Ask'

/** Pieces shared by Settings → 密码, Settings → 账户 and the device prompt. */
/** The 6 digits both devices show, grouped 3 + 3 so they are easy to compare aloud. */
export function Code({ value }: { value: string }) {
  const { t } = useTranslation('settings')
  return <span className="font-mono text-[length:var(--font-title)] font-semibold tracking-[0.2em] text-[var(--fg)]" aria-label={t('passwords.codeLabel', { digits: value.split('').join(' ') })}>
    {value.slice(0, 3)} {value.slice(3)}</span>
}
/** A small confirm sheet in the same shape as the credential delete confirm. */
export function Confirm({ title, label = title, body, action, busy, onConfirm, onClose, testId }: { title: string; label?: string; body: string; action: string; busy: boolean; onConfirm(): void; onClose(): void; testId: string }) {
  const { t } = useTranslation('settings')
  return <AskSheet onClose={onClose} title={title} ariaLabel={label} testId={testId} zIndex="var(--z-settings-modal)"
    actions={<>
      <Button onClick={onClose}>{t('passwords.cancel')}</Button>
      <Button variant="danger" disabled={busy} onClick={onConfirm}>{action}</Button>
    </>}><AskText>{body}</AskText></AskSheet>
}
/** Shown once, right after the code is made. Where to keep it is said here, the only place it matters. */
export function RecoveryCodeSheet({ code, fresh, onClose }: { code: string; fresh?: boolean; onClose(): void }) {
  const { t, i18n } = useTranslation('settings')
  // Two sentences in one line: a space goes between them in English, none in Chinese.
  const previous = fresh ? `${i18n.language.startsWith('zh') ? '' : ' '}${t('passwords.recoveryPrevious')}` : ''
  const [copied, setCopied] = useState(false)
  return <AskSheet onClose={onClose} title={t(fresh ? 'passwords.newRecoveryCode' : 'passwords.recoveryCode')} ariaLabel={t('passwords.recoveryCode')} testId="password-recovery-code" zIndex="var(--z-settings-modal)"
    actions={<>
      <Button onClick={() => { void platform.writeClipboardText(code).then(() => setCopied(true), () => {}) }}>{t(copied ? 'passwords.copied' : 'passwords.copy')}</Button>
      <Button variant="primary" onClick={onClose}>{t('passwords.savedIt')}</Button>
    </>}>
    <div className="shrink-0 select-text rounded-[var(--radius-control)] bg-[var(--muted)] px-3 py-3 text-center font-mono text-[length:var(--font-title)] leading-[var(--lh-title)] font-semibold tracking-[0.04em] text-[var(--fg)]">{code}</div>
    <AskText>{t('passwords.recoveryKeep')}{previous}</AskText>
    <AskText>{t('passwords.recoveryWarning')}</AskText>
  </AskSheet>
}
export function RecoverSheet({ busy, error, onSubmit, onClose, mode = 'recover' }: { busy: boolean; error: string; onSubmit(code: string): Promise<void>; onClose(): void; mode?: 'recover' | 'unlock' }) {
  const { t } = useTranslation('settings')
  const [code, setCode] = useState('')
  const unlocking = mode === 'unlock'
  const title = t(unlocking ? 'passwords.unlockWithRecovery' : 'passwords.recoverTitle')
  useEffect(() => () => setCode(''), [])
  return <AskSheet onClose={onClose} title={title} testId="password-recover" zIndex="var(--z-settings-modal)"
    onSubmit={event => { event.preventDefault(); void onSubmit(code) }}
    actions={<>
      <Button onClick={onClose}>{t('passwords.cancel')}</Button>
      <Button variant="primary" type="submit" disabled={busy || !code.trim()}>{t(unlocking ? 'passwords.unlock' : 'passwords.recover')}</Button>
    </>}>
    {!unlocking && <AskText>{t('passwords.recoverBody')}</AskText>}
    <Field.Root><Field.Input required aria-label={t('passwords.recoveryCode')} autoComplete="off" spellCheck={false} className="font-mono" value={code}
      placeholder="XXXXX-XXXXX-XXXXX-XXXXX-XXXXX" onChange={event => setCode(event.target.value)} /></Field.Root>
    {error && <AskText tone="danger">{error}</AskText>}
  </AskSheet>
}
