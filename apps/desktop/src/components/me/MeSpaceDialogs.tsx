import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import { Field } from '@/components/ui/Field'
import { IconButton } from '@/components/ui/IconButton'
import { X } from '@/lib/icons'
import { useAuth } from '@/store/auth'
import { TeamDialog } from '@/features/team/TeamPrimitives'
import { TeamAuthPane } from '@/features/team/TeamAuthPane'
import { teamInvitation } from '@/features/team/invitation'
import { useTeamSession } from '@/features/team/context'
import type { Space } from '@/features/accounts/spaces'
import { LoginPage } from '@/pages/LoginPage'

export type SpaceDialog = { kind: 'create' } | { kind: 'join' } | { kind: 'sign-in'; space: Space }

/**
 * What my menu's space rows open (@@@me-spaces): creating a team, joining one with a pasted invitation link, signing an
 * account in again. Each signs in a new identity the way the sign-in pages do (sessionCoordinator's interactive sign-in),
 * so the account shown before stays signed in, kept for a switch back; the dialog closes once another account shows.
 */
export function MeSpaceDialogs({ dialog, onClose }: { dialog: SpaceDialog; onClose: () => void }) {
  const { user } = useAuth()
  const shownAtOpen = useRef(user?.id ?? null)
  const [personal, setPersonal] = useState(dialog.kind === 'sign-in' && dialog.space.kind === 'personal')
  useEffect(() => { if (user && user.id !== shownAtOpen.current) onClose() }, [user, onClose])
  if (dialog.kind === 'join') return <JoinDialog onClose={onClose} />
  if (personal) return <PersonalSignIn onClose={onClose} />
  return <TeamSignIn initialMode={dialog.kind === 'create' ? 'create' : 'sign_in'} onPersonal={() => setPersonal(true)} onClose={onClose} />
}

function TeamSignIn({ initialMode, onPersonal, onClose }: { initialMode: 'sign_in' | 'create'; onPersonal: () => void; onClose: () => void }) {
  const { t } = useTranslation('team')
  // shuxue msg:6f5aae9c: the admin is most often me, so my personal account's email is filled in, to keep or change.
  // ❌ A team's own sign-in address (a team shown): it is no one's mailbox.
  const { user } = useAuth(), personal = useTeamSession().status === 'personal'
  return <TeamDialog title={t(initialMode === 'create' ? 'create' : 'signIn')} onClose={onClose}>
    <TeamAuthPane googleEnabled={false} initialMode={initialMode} initialEmail={personal ? user?.email ?? '' : ''} onPersonal={onPersonal} />
  </TeamDialog>
}

/** A personal account signs in on the sign-in page, over the window: the account shown stays signed in underneath. */
function PersonalSignIn({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation('team')
  return <div className="gg-me-sign-in-again" data-testid="me-personal-sign-in">
    <IconButton className="gg-me-sign-in-again-close" aria-label={t('close')} onClick={onClose}><X size={18} /></IconButton>
    <LoginPage />
  </div>
}

/** 「加入团队」: the link pasted here goes to the app's one invitation inbox, as an opened link does (invitation.ts). */
export function JoinDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation('team')
  const { t: tMain } = useTranslation('main')
  const [link, setLink] = useState(''), [invalid, setInvalid] = useState(false)
  const submit = () => {
    if (!teamInvitation.receive(link.trim())) { setInvalid(true); return }
    onClose()
  }
  return <TeamDialog title={t('acceptInvitation')} onClose={onClose} actions={<>
    <Button onClick={onClose}>{t('cancel')}</Button>
    <Button variant="primary" disabled={!link.trim()} onClick={submit} data-testid="me-space-join-continue">{t('continue')}</Button>
  </>}>
    <form onSubmit={event => { event.preventDefault(); submit() }}>
      <Field.Root invalid={invalid}>
        <Field.Label>{tMain('shell.spaceJoinLink')}</Field.Label>
        <Field.Input value={link} autoFocus data-testid="me-space-join-link" onChange={event => { setLink(event.target.value); setInvalid(false) }} />
        {invalid && <Field.Error match>{t('invitationInvalid')}</Field.Error>}
      </Field.Root>
    </form>
  </TeamDialog>
}
