import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { SpaceDialogRequest } from '@gugu/edition-api/contract/renderer'
import { Button } from '@gugu/edition-api/components/ui/Button'
import { Field } from '@gugu/edition-api/components/ui/Field'
import { useAuth } from '@gugu/edition-api/store/auth'
import { TeamAuthPane } from './TeamAuthPane'
import { TeamDialog } from './TeamPrimitives'
import { useTeamSession } from './context'
import { teamInvitation } from './invitation'

export function TeamSpaceDialog({ request, onPersonal, onClose }: { request: SpaceDialogRequest; onPersonal: () => void; onClose: () => void }) {
  return request.kind === 'join' ? <JoinDialog onClose={onClose} />
    : <TeamSignIn initialMode={request.kind === 'create' ? 'create' : 'sign_in'} onPersonal={onPersonal} onClose={onClose} />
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

/** 「加入团队」: the link pasted here goes to the app's one invitation inbox, as an opened link does (invitation.ts). */
function JoinDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation('team')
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
        <Field.Label>{t('joinLink')}</Field.Label>
        <Field.Input value={link} autoFocus data-testid="me-space-join-link" onChange={event => { setLink(event.target.value); setInvalid(false) }} />
        {invalid && <Field.Error match>{t('invitationInvalid')}</Field.Error>}
      </Field.Root>
    </form>
  </TeamDialog>
}
