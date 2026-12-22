import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { useAuth } from '@/store/auth'
import { Button } from '@/components/ui/Button'
import { Field } from '@/components/ui/Field'
import { copyTextWithFeedback } from '@/lib/copyTextWithFeedback'
import { useTeamApi, useTeamSession } from './context'
import { teamErrorCopy } from './copy'
import { TeamApiError } from '../../session/shared/team/errors'
import { TeamDialog } from './TeamPrimitives'
import { invitationFailure, invitationSettled } from '../../session/shared/team/invitation-receipt'
import { createTeamInviteIntentStore, subscribeInviteIntents } from './inviteIntentStore'
import type { TeamInvitation, TeamInvitationReceipt, TeamMember } from '../../session/shared/team/types'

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
 * What a settled invitation receipt says to the administrator. Sending again is a resend from Invited (a new link); only
 * an unknown outcome repeats the original command (Continue), which never creates a second invitation. A resend whose
 * mail was not sent says so: nothing went out, and the link sent earlier keeps working.
 */
function inviteOutcome(receipt: TeamInvitationReceipt, hasLink: boolean, resend: boolean) {
  if (receipt.invitation_created === null) return 'inviteOutcomeUnknown' as const
  if (receipt.invitation_created === false) return 'inviteNotCreated' as const
  const { state, reason_code: reason } = receipt.delivery
  if (state === 'pending' && resend) return reason === 'rate_limited' ? 'resendMailRateLimited' as const : 'resendMailPending' as const
  if (state === 'pending') return reason === 'rate_limited' ? 'inviteMailRateLimited' as const : 'inviteMailPending' as const
  if (state === 'sending') return 'inviteMailSending' as const
  if (state === 'accepted') return 'inviteMailAccepted' as const
  if (state === 'unknown') return hasLink ? 'inviteMailUnknownLink' as const : 'inviteMailUnknown' as const
  return reason === 'recipient_not_allowed' ? 'inviteMailRecipientBlocked' as const : reason === 'identity_unavailable' ? 'inviteMailIdentityUnavailable' as const
    : reason === 'smtp_rejected' && hasLink ? 'inviteMailRejected' as const : 'inviteMailFailed' as const
}
/** Adds a member, or with `resend` sends an invited seat a new invitation at once; both answer with the same receipt view. */
export function TeamInviteDialog({ resend, initialEmail, onClose, onSaved }: { resend?: TeamMember; initialEmail?: string; onClose: () => void; onSaved: () => Promise<void> }) {
  const { t } = useTranslation('team'), api = useTeamApi(), session = useTeamSession(), { user } = useAuth()
  const store = useMemo(() => createTeamInviteIntentStore(browserStorage(), session.context?.team_id ?? '', user?.id ?? ''), [session.context?.team_id, user?.id])
  const initial = useMemo(() => {
    if (resend) return { email: resend.email, unavailable: false }
    try { return { email: initialEmail ?? store.active()?.email ?? '', unavailable: false } } catch { return { email: '', unavailable: true } }
  }, [store, resend, initialEmail])
  const [email, setEmail] = useState(initial.email), [result, setResult] = useState<TeamInvitation | null>(null)
  const [settled, setSettled] = useState<TeamInvitationReceipt | null>(null)
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const raw = useSyncExternalStore(subscribe, () => store.raw(email))
  const stored = useMemo(() => { try { return { intent: store.decode(raw, email), unavailable: false } } catch { return { intent: null, unavailable: true } } }, [store, raw, email])
  const unavailable = initial.unavailable || stored.unavailable, created = settled?.invitation_created === true
  // A stored command has an unknown outcome once its request stops. While the request runs it is pending.
  const unsettled = busy ? null : stored.intent
  // A version conflict already explains that the address has a seat.
  const status = unavailable ? 'inviteStorageUnavailable' : settled?.delivery.reason_code === 'version_conflict' ? null
    : settled ? inviteOutcome(settled, Boolean(result), Boolean(resend)) : unsettled ? 'inviteOutcomeUnknown' : null
  // The settled command and its buttons do not depend on a new roster read.
  const refreshRoster = () => { void Promise.resolve().then(onSaved).catch(() => undefined) }
  async function send() {
    if (busy || unavailable) return
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) { setError(t('emailRequired')); return }
    setBusy(true); setError(''); setResult(null); setSettled(null)
    let command: ReturnType<typeof store.prepare> | null = null
    try {
      command = store.prepare(email, resend && { member_id: resend.id, expected_revision: resend.revision })
      const response = command.resend
        ? await api.resendInvitation(command.resend.member_id, command.resend.expected_revision, command.idempotency_key)
        : await api.invite(command.email, command.idempotency_key)
      store.noteReceipt(command.email, command.idempotency_key, response)
      setSettled(response); setResult(response); refreshRoster()
    } catch (cause) {
      const failure = invitationFailure(cause)
      if (command) {
        try {
          if (failure) store.noteReceipt(command.email, command.idempotency_key, failure.receipt)
          else store.noteRefusal(command.email, command.idempotency_key, cause)
        } catch { setError(t('inviteStorageUnavailable')); return }
        if (failure) {
          if (invitationSettled(failure.receipt)) { setSettled(failure.receipt); setResult(failure.invitation) }
          // The receipt says what happened. The refusal code only explains an invitation that was not created.
          if (failure.receipt.invitation_created === true) { refreshRoster(); return }
          if (failure.receipt.invitation_created === null) return
        }
      }
      setError(!resend && cause instanceof TeamApiError && cause.code === 'version_conflict' ? t('inviteAlreadyInvited') : teamErrorCopy(cause, t))
    } finally { setBusy(false) }
  }
  // A resend starts from the Invited menu itself; its dialog only shows the answer (or the unknown command it left).
  const start = useRef((Boolean(resend) || Boolean(initialEmail)) && !stored.intent)
  useEffect(() => { if (start.current) { start.current = false; void send() } })
  const close = () => { if (!busy) onClose() }
  return <TeamDialog title={t(resend ? 'resendInvitation' : 'invite')} onClose={close} actions={<>
    <Button disabled={busy} onClick={close}>{t('close')}</Button>
    {!created && <Button variant="primary" disabled={busy || unavailable} onClick={() => { void send() }}>
      {t(unsettled ? 'checkOriginalInvite' : resend ? 'resendInvitation' : 'inviteAction')}</Button>}
    {result && <Button variant="primary" disabled={busy} onClick={() => { void copyTextWithFeedback(result.invitation_url) }}>{t('copyInvitation')}</Button>}
  </>}>
    {resend ? <p>{resend.email}</p> : !result && <Field.Root><Field.Label>{t('memberEmail')}</Field.Label><Field.Input type="email" autoComplete="off" value={email} disabled={busy || unavailable}
      onChange={event => { setEmail(event.target.value); setResult(null); setSettled(null); setError('') }} /></Field.Root>}
    {status && <p role="status">{t(status)}</p>}
    {/* The earlier link stops working only once the mail server accepts the new one. */}
    {resend && created && <p>{t(settled?.delivery.state === 'accepted' ? 'inviteLinkReplaced' : 'inviteLinkKept')}</p>}
    {error && <p role="alert" className="gg-team-error">{error}</p>}
  </TeamDialog>
}
