import { useCallback, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useAuth } from '@/store/auth'
import { useSettingsDetail } from '@/components/settings/SettingsDetailNavigation'
import { useTeamSession } from './context'
import { TeamPage } from './TeamPage'
import type { RosterArrival } from './TeamPanel'
import { OrganizationViewTabs, TeamOrganization, type OrganizationView } from './TeamOrganization'
import { TeamPhoneNavigation } from './TeamPhoneNavigation'
import { TeamUsageCredits } from './TeamUsageCredits'
import { TeamInformation } from './TeamInformation'
import { TeamPanelStyle } from './TeamPrimitives'
import { teamSectionLabel, useTeamNavigation, type TeamSection } from './navigation'
import './team.css'
import './team-phone.css'

export function TeamMobilePage() {
  const { user } = useAuth(), session = useTeamSession()
  if (session.status !== 'ready' || !session.context) return null
  return <MobileTeamContent key={`${user?.id}:${session.context.team_id}:${session.context.role}`} />
}
/** The organization is the team's first page, under the team's own name; every other page opens from it and goes back to it. */
function MobileTeamContent() {
  const { t } = useTranslation('team'), context = useTeamSession().context!
  const admin = context.role !== 'member'
  const [section, setSection] = useState<TeamSection>('organization'), [arrival, setArrival] = useState<RosterArrival>({})
  const [view, setView] = useState<OrganizationView>('sky')
  const [closeDrawer, setCloseDrawer] = useState<(() => void) | null>(null)
  const onDrawerChange = useCallback((close: (() => void) | null) => setCloseDrawer(() => close), [])
  const select = useCallback((page: TeamSection, roster: RosterArrival = {}) => { setArrival(roster); setSection(!admin && page === 'credits' ? 'members' : page) }, [admin])
  useTeamNavigation(select)
  const first = section === 'organization'
  useSettingsDetail(closeDrawer ? 'team-member-drawer' : first ? null : `team-${section}`, first ? context.team_name : t(teamSectionLabel(section)),
    closeDrawer ?? (() => select('organization')))
  return <TeamPanelStyle.Provider value><div className="gg-team-mobile" data-section={section}>
    {section === 'usage' ? <div className="gg-team-usage-scroll"><TeamUsageCredits panel /></div>
      : section === 'information' ? <TeamInformation openMember={member => select('members', { member })} />
        : first ? <>
          <OrganizationViewTabs view={view} onChange={setView} />
          <TeamOrganization view={view} phone onDrawerChange={onDrawerChange} openMembers={filter => select('members', { filter })} />
          {!closeDrawer && <TeamPhoneNavigation admin={admin} select={select} />}
        </> : <TeamPage phone section={section} {...arrival} onDrawerChange={onDrawerChange} />}
  </div></TeamPanelStyle.Provider>
}
