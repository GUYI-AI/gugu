import { useCallback, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import type { PasswordSyncRequest } from '@gugu/core/shared/passwordBetaProtocol'
import { usePasswordVault, useOpenPasswordDevicePrompt } from '@/lib/passwordBetaNotifications'
import { useNotice, type NoticeSpec } from '@/lib/notices'
import { replicaAccount } from '@/lib/replica'
import { KeyRound } from '@/lib/icons'
import { Button } from '../ui/Button'
import { RefreshFailed } from '../ui/RefreshFailed'
import { AskSheet, AskText } from '../ui/Ask'
import { SettingsNote } from '../settings/SettingsPrimitives'
import { promptedRequests, usePasswordCommand } from './passwordModel'
import { Code, RecoverSheet, RecoveryCodeSheet } from './passwordSheets'

const name = (t: TFunction<'settings'>, request: PasswordSyncRequest) => request.label || t('passwords.newDevice')

/**
 * The key to the passwords travels when a device joins the account, not from a settings page. On a device that already
 * has the passwords, a newly signed-in one asks here; on the new one, the same digits show in a notice that blocks
 * nothing. Either can be put aside; the notification list brings it back. Mounted once, above the whole signed-in app.
 */
export function PasswordDeviceHost() {
  const { t } = useTranslation('settings')
  const { snapshot, failure, retry } = usePasswordVault()
  const { busy, error, run, clear } = usePasswordCommand()
  const [aside, setAside] = useState<ReadonlySet<string>>(new Set())
  const [recovering, setRecovering] = useState(false)
  const [newCode, setNewCode] = useState<string>()
  useOpenPasswordDevicePrompt(useCallback((deviceId: string) => {
    setAside(previous => new Set([...previous].filter(id => id !== deviceId)))
  }, []))
  const sync = snapshot?.sync
  const request = promptedRequests(sync).find(entry => !aside.has(entry.deviceId))
  const joining = sync?.state === 'joining' || sync?.state === 'blocked' || sync?.state === 'refused' ? sync : undefined
  const putAside = (deviceId: string) => { clear(); setAside(previous => new Set([...previous, deviceId])) }
  const stale = <RefreshFailed error={failure} onRetry={retry} />
  // One persistent notice (the deck; 「以后再说」 and ✕ put it in the bell, lib/notices).
  // Named by account: a card one account closed says nothing about another's request. A refusal is its own card.
  const account = replicaAccount().id
  const requestKey = `password-join:${account}`
  const refusalKey = `password-join-refused:${account}`
  const card: NoticeSpec | undefined = joining && {
    title: t(joining.way ? 'passwords.locked' : joining.state === 'refused' ? 'passwords.joinRefused' : 'passwords.joinAsk'), ongoing: true, icon: <KeyRound size={16} />,
    action: joining.state === 'refused' && !joining.way ? { label: t('passwords.askAgain'), busy, onCard: true, testId: 'password-join-again', onClick: () => { void run({ type: 'sync-ask-again' }) } } : undefined,
    description: <div data-testid="password-join-card" className="flex flex-col items-start gap-2">
      {joining.way ? <div>{t(joining.way === 'recover' ? 'passwords.wayOut.waitingRecover' : 'passwords.wayOut.noticeReset')}</div>
        : joining.state === 'refused'
        ? <><div>{t('passwords.refusedHint')}</div>
          {error && <SettingsNote tone="danger" role="alert">{error}</SettingsNote>}</>
        : joining.state === 'joining' && joining.code
          ? <><Code value={joining.code} /><div>{t('passwords.joinCompare')}</div></>
          : <div>{t('passwords.joinOpenOther')}</div>}
      {stale}
      {joining.recovery && <Button variant="ghost" size="sm" className="gugu-notice-text-button" onClick={() => { clear(); setRecovering(true) }}>{t(joining.way ? 'passwords.unlockWithRecovery' : 'passwords.useRecoveryInstead')}</Button>}
    </div>,
  }
  // A request can be answered while this host is not here to see it, so what the vault says now ends the earlier card.
  // `off` ends nothing: the vault also says it before its first read of the cloud, and when that read fails.
  const state = sync?.state
  useNotice(requestKey, state === 'joining' || state === 'blocked' ? card : state === 'ready' || state === 'refused' ? null : undefined)
  useNotice(refusalKey, state === 'refused' ? card : state === 'ready' || state === 'joining' || state === 'blocked' ? null : undefined)
  return <>
    {/* It comes up unasked: no answer holds the focus, so an Enter meant for something else neither allows nor refuses. */}
    {request && <AskSheet onClose={() => putAside(request.deviceId)} title={t('passwords.allowDeviceTitle', { name: name(t, request) })} ariaLabel={t('passwords.deviceRequestLabel')} testId="password-device-prompt" focusFrame zIndex="var(--z-settings-modal)"
      actions={<>
        <Button disabled={busy} data-testid="password-device-deny"
          onClick={() => { void run({ type: 'sync-reject', deviceId: request.deviceId }) }}>{t(request.stage === 'mismatch' ? 'passwords.deny' : 'passwords.notMe')}</Button>
        {request.stage !== 'mismatch' && <Button variant="primary" disabled={busy || request.stage !== 'compare'} data-testid="password-device-allow"
          onClick={() => { void run({ type: 'sync-approve', deviceId: request.deviceId }) }}>{t('passwords.allow')}</Button>}
      </>}>
      <div className="contents" data-stage={request.stage}>
        {request.stage === 'mismatch'
          ? <AskText>{t('passwords.deviceMismatch')}</AskText>
          : <>
            <AskText>{t('passwords.deviceCompare')}</AskText>
            <div className="flex shrink-0 justify-center rounded-[var(--radius-control)] bg-[var(--muted)] py-3" data-testid="password-device-code">
              {request.code ? <Code value={request.code} /> : <span className="font-mono text-[length:var(--font-title)] tracking-[0.2em] text-[var(--muted-fg)]" aria-label={t('passwords.codeGenerating')}>··· ···</span>}
            </div>
          </>}
        {stale}
        {error && <AskText tone="danger">{error}</AskText>}
      </div>
    </AskSheet>}
    {recovering && <RecoverSheet busy={busy} error={error} onClose={() => setRecovering(false)}
      onSubmit={async code => { const reply = await run({ type: 'sync-recover', code }); if (reply?.recoveryCode) { setRecovering(false); setNewCode(reply.recoveryCode) } }} />}
    {newCode && <RecoveryCodeSheet code={newCode} fresh onClose={() => setNewCode(undefined)} />}
  </>
}
