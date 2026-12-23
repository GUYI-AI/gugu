/* eslint-disable react-refresh/only-export-components -- The edition is one object of hooks and components. */
import { useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { DirectoryMembers, ManagedMenu, RendererEdition, SpaceDialogRequest } from '@gugu/edition-api/contract/renderer'
import { AuthAccountLink } from '@gugu/edition-api/pages/login/AuthAccountLink'
import { type AuthUser } from '@gugu/edition-api/store/auth'
import { useCapability, useCapabilityAnswer } from '@gugu/edition-api/lib/installationCapabilities'
import { AccountIdentityMigration } from './AccountIdentityMigration'
import { ColleaguesFailed } from './ColleaguesFailed'
import { TeamAccountMembership, TeamAccountMethods } from './TeamAccount'
import { TeamAuthPane } from './TeamAuthPane'
import { TeamInvitationHandoff } from './TeamInvitationHandoff'
import { TeamMobilePage } from './TeamMobilePage'
import { TeamPanelHost } from './TeamPanel'
import { TeamSpaceDialog } from './TeamSpaceDialog'
import { TeamUsageCredits } from './TeamUsageCredits'
import { hasTeamAccountMarker } from './accountKind'
import { useTeamColleagues } from './colleagues'
import { TeamAccessGate, TeamProvider, useTeamAccount, useTeamSession } from './context'
import { teamInvitation } from './invitation'
import { useTeamMenuCredits } from './menuCredits'
import { openTeamPage, useTeamNavigation } from './navigation'
import './team.css'

function TeamFrame({ user, aside, children }: { user: AuthUser; aside: ReactNode; children: ReactNode }) {
  return <TeamProvider user={user}><TeamAccessGate>{children}</TeamAccessGate>{aside}</TeamProvider>
}

function useNavigation({ mobile, openSettings }: Parameters<RendererEdition['shell']['useNavigation']>[0]) {
  const session = useTeamSession()
  useTeamNavigation(useMemo(() => (section) => {
    if (mobile && session.status === 'ready') openSettings(section === 'usage' ? 'usage' : 'organization')
  }, [mobile, session.status, openSettings]))
}

// Team sign-in exists only where the installation offers team organization; an invitation elsewhere says so.
function useSignIn({ busy, googleAvailable, brand }: Parameters<RendererEdition['login']['useSignIn']>[0]) {
  const { t } = useTranslation('team')
  const invitation = useSyncExternalStore(teamInvitation.subscribe, teamInvitation.getSnapshot)
  const [chosen, setChosen] = useState(false)
  const offered = useCapabilityAnswer('team_org')
  const show = offered === true && (chosen || (invitation.pending && !busy))
  return {
    pane: show ? <TeamAuthPane key={invitation.version} googleEnabled={googleAvailable} phoneSignInBrand={brand}
      invitationLink={teamInvitation.readLink()} onPersonal={() => { teamInvitation.clear(); setChosen(false) }} /> : null,
    footer: <>
      {invitation.invalid && <p role="alert" className="gugu-auth-error">{t('invitationInvalid')}</p>}
      {invitation.pending && offered === false && <p role="alert" className="gugu-auth-error">{t('teamUnavailable')}</p>}
      {invitation.pending && offered && busy && <p role="status" className="gugu-auth-status">{t('finishCurrentLogin')}</p>}
      {offered && <AuthAccountLink label={t('loginEntry')} disabled={busy} onClick={() => setChosen(true)} />}
    </>,
  }
}

function Migration({ user }: { user: AuthUser }) {
  return useCapability('team_org') ? <AccountIdentityMigration key={`${user.id}:${user.accountKind}`} user={user} /> : null
}

function useMenu(open: boolean): ManagedMenu | null {
  const { t } = useTranslation('team')
  const credits = useTeamMenuCredits(open)
  return credits && { ...credits, openUsage: () => openTeamPage('usage'), entry: { label: t('title'), open: () => openTeamPage() } }
}

function useShownSpace() {
  const session = useTeamSession()
  const name = session.status === 'personal' ? null : session.context?.team_name
  return useMemo(() => session.status === 'personal' ? { kind: 'personal' as const, name: null }
    : name === undefined ? null : { kind: 'organization' as const, name }, [session.status, name])
}

function useJoinOptions() {
  const { t } = useTranslation('team')
  return {
    label: t('createOrJoin'),
    rows: [
      { kind: 'create' as const, title: t('create'), subtitle: t('menuCreateHint') },
      { kind: 'join' as const, title: t('acceptInvitation'), subtitle: t('joinHint') },
    ],
  }
}

function SpaceDialog(props: { request: SpaceDialogRequest; onPersonal: () => void; onClose: () => void }) {
  return <TeamSpaceDialog {...props} />
}

function useMembers(): DirectoryMembers {
  const { t } = useTranslation('team')
  const managed = useTeamAccount()
  const { people, reading, count } = useTeamColleagues()
  const title = t('title')
  const section = useMemo(() => managed ? { title, count } : null, [managed, title, count])
  return { people, section, notice: <ColleaguesFailed reading={reading} /> }
}

export const edition: RendererEdition = {
  id: 'team',
  shell: {
    start: () => teamInvitation.start(),
    Overlays: TeamInvitationHandoff,
    LayoutPages: TeamPanelHost,
    accountFrame: (user) => hasTeamAccountMarker(user) ? TeamFrame : null,
    useNavigation,
  },
  login: { useSignIn },
  account: {
    isManaged: hasTeamAccountMarker,
    useManaged: () => useTeamAccount(),
    Membership: TeamAccountMembership,
    SignInMethods: TeamAccountMethods,
    Migration,
  },
  settings: {
    organizationLabelKey: 'team:title',
    OrganizationPage: TeamMobilePage,
    useOrganizationName: () => useTeamSession().context?.team_name,
  },
  me: { useMenu, useShownSpace, useJoinOptions, SpaceDialog },
  directory: { useMembers },
  usage: { Credits: TeamUsageCredits },
  links: { open: (link) => { teamInvitation.receive(link) } },
}
