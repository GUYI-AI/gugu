import { useState, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { useAuth } from '@gugu/edition-api/store/auth'
import { Button } from '@gugu/edition-api/components/ui/Button'
import { TeamDialog } from './TeamPrimitives'
import { teamInvitation } from './invitation'
import { useCapabilityAnswer } from '@gugu/edition-api/lib/installationCapabilities'
import { platform } from '@gugu/edition-api/platform'
import { TeamAuthPane } from './TeamAuthPane'

export function TeamInvitationHandoff() {
  const invitation = useSyncExternalStore(teamInvitation.subscribe, teamInvitation.getSnapshot)
  const { t } = useTranslation('team'), { logout } = useAuth(), [busy, setBusy] = useState(false), [failed, setFailed] = useState(false)
  const teamOffered = useCapabilityAnswer('team_org')
  if (!invitation.pending && !invitation.invalid) return null
  if (teamOffered === null) return null
  // Accounts in their own processes keep several signed in (account-process/page-sign-ins.ts): the invited team is signed
  // in to here, the account shown now stays signed in and comes back with a switch. ❌ Signing it out first.
  if (invitation.pending && teamOffered && platform.openPageSignIn) {
    return <TeamDialog title={t('acceptInvitation')} onClose={() => teamInvitation.clear()} actions={<Button onClick={() => teamInvitation.clear()}>{t('cancel')}</Button>}>
      <TeamAuthPane key={invitation.version} googleEnabled={false} invitationLink={teamInvitation.readLink()} onPersonal={() => teamInvitation.clear()} />
    </TeamDialog>
  }
  async function exit() {
    setBusy(true); setFailed(false)
    try { const result = await logout(); if (!result.success) { setFailed(true); setBusy(false) } }
    catch { setFailed(true); setBusy(false) }
  }
  return <TeamDialog title={t('acceptInvitation')} onClose={() => { if (!busy) teamInvitation.clear() }} actions={<>
    <Button disabled={busy} onClick={() => teamInvitation.clear()}>{t('cancel')}</Button>
    {invitation.pending && teamOffered && <Button variant="primary" disabled={busy} onClick={() => { void exit() }}>{t('accountSwitch')}</Button>}
  </>}><p>{t(invitation.invalid ? 'invitationInvalid' : teamOffered ? 'invitationSwitchHint' : 'teamUnavailable')}</p>{failed && <p role="alert">{t('updateFailed')}</p>}</TeamDialog>
}
