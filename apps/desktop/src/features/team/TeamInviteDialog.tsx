import { useMemo, useState, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { useAuth } from '@/store/auth'
import { Button } from '@/components/ui/Button'
import { Field } from '@/components/ui/Field'
import { copyTextWithFeedback } from '@/lib/copyTextWithFeedback'
import { useTeamApi, useTeamSession } from './context'
import { teamErrorCopy } from './copy'
import { TeamDialog } from './TeamPrimitives'
import { invitationFailure } from './invitation-receipt'
import { createTeamInviteIntentStore, subscribeInviteIntents } from './inviteIntentStore'
import type { TeamInvitation, TeamInvitationReceipt } from './types'

function subscribe(listener: () => void) {
  const stop = subscribeInviteIntents(listener); window.addEventListener('storage', listener)
  return () => { stop(); window.removeEventListener('storage', listener) }
}
function browserStorage() {
  try { return window.localStorage }
  catch {
    const denied = () => { throw new Error('Invitation storage unavailable') }
    return { getItem: denied, setItem: denied, removeItem: denied }
  }
}
/**
 * What an invitation receipt means for the administrator: the status line, and whether replaying the same request can still
 * change the result. A created invitation whose email is still pending or sending can move; a failed or unconfirmed send is
 * final for this request (the server reads it back without its link and never sends again).
 */
export function inviteOutcome(receipt: TeamInvitationReceipt | null | undefined, hasLink: boolean) {
  if (!receipt || receipt.invitation_created === null) return { status: 'inviteOutcomeUnknown' as const, replay: true }
  if (receipt.invitation_created === false) return { status: 'inviteNotCreated' as const, replay: true }
  const { state, reason_code: reason } = receipt.delivery
  if (state === 'pending') return { status: reason === 'rate_limited' ? 'inviteMailRateLimited' as const : 'inviteMailPending' as const, replay: true }
  if (state === 'sending') return { status: 'inviteMailSending' as const, replay: true }
  // Replaying an accepted send returns its link again, so a reopened dialog without the link can still fetch it.
  if (state === 'accepted') return { status: 'inviteMailAccepted' as const, replay: !hasLink }
  if (state === 'unknown') return { status: hasLink ? 'inviteMailUnknownLink' as const : 'inviteMailUnknown' as const, replay: false }
  const failed = reason === 'recipient_not_allowed' ? 'inviteMailRecipientBlocked' as const : reason === 'identity_unavailable' ? 'inviteMailIdentityUnavailable' as const
    : reason === 'smtp_rejected' && hasLink ? 'inviteMailRejected' as const : 'inviteMailFailed' as const
  return { status: failed, replay: false }
}
export function TeamInviteDialog({ onClose, onSaved }: { onClose: () => void; onSaved: () => Promise<void> }) {
  const { t } = useTranslation('team'), api = useTeamApi(), session = useTeamSession(), { user } = useAuth()
  const store = useMemo(() => createTeamInviteIntentStore(browserStorage(), session.context?.team_id ?? '', user?.id ?? ''), [session.context?.team_id, user?.id])
  const initial = useMemo(() => { try { return { email: store.active()?.email ?? '', unavailable: false } } catch { return { email: '', unavailable: true } } }, [store])
  const [email, setEmail] = useState(initial.email), [result, setResult] = useState<TeamInvitation | null>(null)
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const raw = useSyncExternalStore(subscribe, () => store.raw(email))
  const stored = useMemo(() => { try { return { intent: store.decode(raw, email), unavailable: false } } catch { return { intent: null, unavailable: true } } }, [store, raw, email])
  const unavailable = initial.unavailable || stored.unavailable, receipt = result ?? stored.intent?.receipt
  const outcome = unavailable ? { status: 'inviteStorageUnavailable' as const, replay: false } : stored.intent ? inviteOutcome(receipt, Boolean(result)) : null
  async function invite() {
    if (busy || unavailable) return
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) { setError(t('emailRequired')); return }
    setBusy(true); setError(''); setResult(null)
    let command: ReturnType<typeof store.prepare> | null = null
    try {
      command = store.prepare(email)
      const response = await api.invite(command.email, command.idempotency_key)
      store.noteReceipt(command.email, command.idempotency_key, response)
      setResult(response); await onSaved()
    } catch (cause) {
      const failure = invitationFailure(cause)
      if (command && failure) {
        try { store.noteReceipt(command.email, command.idempotency_key, failure.receipt); setResult(failure.invitation) }
        catch { setError(t('inviteStorageUnavailable')); return }
        // A receipt is the result: its status line says what happened. The refusal code only explains an invitation that was not created.
        if (failure.receipt.invitation_created !== false) return
      }
      setError(teamErrorCopy(cause, t))
    } finally { setBusy(false) }
  }
  function close() {
    if (busy) return
    try { if (stored.intent) store.acknowledge(stored.intent.email, stored.intent.idempotency_key) }
    catch { setError(t('inviteStorageUnavailable')); return }
    onClose()
  }
  const submit = !stored.intent || outcome?.replay !== false
  return <TeamDialog title={t('invite')} onClose={close} actions={<>
    <Button disabled={busy} onClick={close}>{t('close')}</Button>
    {submit && <Button variant="primary" disabled={busy || unavailable} onClick={() => { void invite() }}>{t(stored.intent ? 'checkOriginalInvite' : 'inviteAction')}</Button>}
    {result && <Button variant={submit ? 'secondary' : 'primary'} disabled={busy} onClick={() => { void copyTextWithFeedback(result.invitation_url) }}>{t(submit ? 'copyInvitationCompact' : 'copyInvitation')}</Button>}
  </>}>
    {!result && <Field.Root><Field.Label>{t('memberEmail')}</Field.Label><Field.Input type="email" autoComplete="off" value={email} disabled={busy || unavailable}
      onChange={event => { setEmail(event.target.value); setResult(null); setError('') }} /></Field.Root>}
    {outcome && <p role="status">{t(outcome.status)}</p>}
    {error && <p role="alert" className="gg-team-error">{error}</p>}
  </TeamDialog>
}
