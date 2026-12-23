import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@gugu/edition-api/components/ui/Button'
import { Field } from '@gugu/edition-api/components/ui/Field'
import { DropdownMenu, MenuItem, MenuSearch, searchableMenuClassName, useMenuSearch } from '@gugu/edition-api/components/ui/Menu'
import { useTeamApi } from './context'
import { TeamApiError } from '../domain/errors'
import { teamErrorCopy } from './copy'
import { TeamDialog } from './TeamPrimitives'
import { useTeamCommandKey } from './operations'
import { useTeamDisableIntent } from './disableIntents'
import type { TeamMember } from '../domain/types'
export { TeamInviteDialog } from './TeamInviteDialog'

export function TeamEmailDialog({ member, onClose, onSaved }: { member: TeamMember; onClose: () => void; onSaved: () => Promise<void> }) {
  const { t } = useTranslation('team'), api = useTeamApi(), key = useTeamCommandKey()
  const [email, setEmail] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState(''), [sent, setSent] = useState(false)
  async function change() {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) { setError(t('emailRequired')); return }
    const command = { member_id: member.id, new_email: email.trim(), expected_revision: member.revision }
    setBusy(true); setError('')
    try { await api.changeEmail(member.id, command.new_email, member.revision, key(command)); setSent(true); await onSaved() }
    catch (cause) { setError(teamErrorCopy(cause, t)) }
    finally { setBusy(false) }
  }
  return <TeamDialog title={t('changeLoginEmail')} onClose={() => { if (!busy) onClose() }} actions={sent ? <Button onClick={onClose}>{t('close')}</Button>
    : <><Button disabled={busy} onClick={onClose}>{t('cancel')}</Button><Button variant="primary" disabled={busy} onClick={() => { void change() }}>{t('sendVerification')}</Button></>}>
    <p>{member.name}</p>{sent ? <p role="status">{t('emailVerificationSent')}</p> : <>
      <Field.Root><Field.Label>{t('newEmail')}</Field.Label><Field.Input type="email" autoComplete="off" value={email} disabled={busy} onChange={event => setEmail(event.target.value)} /></Field.Root>
      <p className="gg-team-muted">{t('memberMustConfirmEmail')}</p></>}
    {error && <p role="alert" className="gg-team-error">{error}</p>}
  </TeamDialog>
}

/** Withdraws an invited seat after a confirmation, like disabling a member: its link stops working and the address is free. */
export function TeamRevokeInvitationDialog({ member, onClose, onSaved }: { member: TeamMember; onClose: () => void; onSaved: () => Promise<void> }) {
  const { t } = useTranslation('team'), api = useTeamApi(), key = useTeamCommandKey()
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [done, setDone] = useState(false), [joined, setJoined] = useState(false)
  async function revoke() {
    const command = { member_id: member.id, expected_revision: member.revision }
    setBusy(true); setError('')
    try { await api.revokeInvitation(member.id, member.revision, key(command)); setDone(true); await onSaved() }
    // An invitation accepted meanwhile is a member now, not a broken invitation.
    catch (cause) {
      if (cause instanceof TeamApiError && cause.code === 'invitation_used') { setJoined(true); await onSaved() }
      else setError(teamErrorCopy(cause, t))
    }
    finally { setBusy(false) }
  }
  return <TeamDialog title={t('revokeInvitation')} onClose={() => { if (!busy) onClose() }} actions={done || joined ? <Button onClick={onClose}>{t('close')}</Button>
    : <><Button disabled={busy} onClick={onClose}>{t('cancel')}</Button><Button variant="primary" disabled={busy} onClick={() => { void revoke() }}>{t('revokeInvitation')}</Button></>}>
    {/* Once answered, only the answer: joined is a result like revoked, not a failure. */}
    {done || joined ? <p role="status">{t(done ? 'invitationRevoked' : 'revokeInvitationJoined')}</p> : <p>{t('revokeInvitationHint', { email: member.email })}</p>}
    {error && <p role="alert" className="gg-team-error">{error}</p>}
  </TeamDialog>
}

export function TeamDisableDialog({ member, candidates, onMore, loadingMore, onClose, onSaved }: {
  member: TeamMember; candidates: TeamMember[]; onMore?: () => void; loadingMore?: boolean; onClose: () => void; onSaved: () => Promise<void>
}) {
  const { t } = useTranslation('team'), api = useTeamApi(), key = useTeamCommandKey()
  const receipt = useTeamDisableIntent(member.id)
  const [complete, setComplete] = useState(false)
  const [handoff, setHandoff] = useState<string | undefined>(receipt.intent?.handoff_member_id)
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  async function disable() {
    setBusy(true); setError('')
    try {
      const command = { member_id: member.id, handoff_member_id: handoff, expected_revision: member.revision }
      const intent = receipt.store.prepare({ ...command, idempotency_key: key(command) })
      const operationId = intent.operation_id ?? (await api.disable(intent.member_id, intent.handoff_member_id, intent.expected_revision, intent.idempotency_key)).revocation.operation_id
      receipt.store.noteOperation(intent.idempotency_key, operationId)
      // Even an initial 'complete' must be read back with all three effective-access checks.
      const result = await api.revocationResult(operationId)
      setComplete(result.state === 'complete')
      if (result.state === 'complete') receipt.store.complete(intent.idempotency_key)
      await onSaved()
    } catch (cause) { setError(teamErrorCopy(cause, t)) }
    finally { setBusy(false) }
  }
  return <TeamDialog title={t('disableTitle')} onClose={() => { if (!busy) onClose() }} actions={complete ? <Button onClick={onClose}>{t('close')}</Button> : <>
    <Button disabled={busy} onClick={onClose}>{t('cancel')}</Button>
    <Button variant="primary" disabled={busy || receipt.unreadable} onClick={() => { void disable() }}>{receipt.pending ? t('retry') : t('disable')}</Button>
  </>}>
    {complete ? <p role="status">{t('revoked')}</p> : <><p>{t('disableHint', { name: member.name })}</p>
      <div className="gg-team-value-row"><span>{t('handoffTo')}</span><DropdownMenu.Root>
        <DropdownMenu.Trigger render={<Button disabled={busy || receipt.pending}>{handoff ? candidates.find(candidate => candidate.id === handoff)?.name ?? t('selectedHandoff') : t('defaultHandoff')}</Button>} />
        <DropdownMenu.Content className={searchableMenuClassName}>
          <HandoffRows candidates={candidates.filter(candidate => candidate.state === 'active' && candidate.id !== member.id)} handoff={handoff}
            defaultLabel={t('defaultHandoff')} onPick={setHandoff} />
          {onMore && <MenuItem disabled={loadingMore} closeOnClick={false} onClick={onMore}>{t('more')}</MenuItem>}
        </DropdownMenu.Content></DropdownMenu.Root></div>
      {receipt.pending && <p role="status">{t(receipt.intent?.operation_id ? 'revokePending' : 'revokeUnknown')}</p>}
      {receipt.unreadable && <p role="alert" className="gg-team-error">{t('revokeCheckFailed')}</p>}</>}
    {error && <p role="alert" className="gg-team-error">{error}</p>}
  </TeamDialog>
}

/** Who takes over a member's work: the team's default, or one of the members loaded so far (a search once they are many). */
function HandoffRows({ candidates, handoff, defaultLabel, onPick }: {
  candidates: readonly { id: string; name: string }[]; handoff: string | undefined; defaultLabel: string; onPick: (id: string | undefined) => void
}) {
  const { search, shown } = useMenuSearch(candidates, candidate => candidate.name)
  return <>
    {search && <MenuSearch {...search} />}
    <MenuItem checked={handoff === undefined} onClick={() => onPick(undefined)}>{defaultLabel}</MenuItem>
    {shown.map(candidate => <MenuItem key={candidate.id} checked={handoff === candidate.id} onClick={() => onPick(candidate.id)}>{candidate.name}</MenuItem>)}
  </>
}
