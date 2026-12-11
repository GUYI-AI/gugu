import { useCallback, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import { ModalClose } from '@/components/ui/ModalClose'
import { Sheet } from '@/components/ui/Sheet'
import { ChevronDown } from '@/lib/icons'
import { useAuth } from '@/store/auth'
import { useSettingsDetail } from '@/components/settings/SettingsDetailNavigation'
import { useTeamSession } from './context'
import { TeamPage } from './TeamPage'
import { TeamHeadCard, TeamNavItems, type RosterArrival } from './TeamPanel'
import { OrganizationViewTabs, TeamOrganization, type OrganizationView } from './TeamOrganization'
import { TeamUsageCredits } from './TeamUsageCredits'
import { TeamInformation } from './TeamInformation'
import { TeamPanelStyle } from './TeamPrimitives'
import { teamSectionLabel, useTeamNavigation, type TeamSection } from './navigation'
import './team.css'

export function TeamMobilePage() {
  const { user } = useAuth(), session = useTeamSession()
  if (session.status !== 'ready' || !session.context) return null
  return <MobileTeamContent key={`${user?.id}:${session.context.team_id}:${session.context.role}`} />
}
function MobileTeamContent() {
  const { t } = useTranslation('team'), context = useTeamSession().context!
  const admin = context.role !== 'member'
  const [section, setSection] = useState<TeamSection>('organization'), [navigation, setNavigation] = useState(false), [arrival, setArrival] = useState<RosterArrival>({})
  const [view, setView] = useState<OrganizationView>('sky')
  const [closeDrawer, setCloseDrawer] = useState<(() => void) | null>(null)
  const onDrawerChange = useCallback((close: (() => void) | null) => setCloseDrawer(() => close), [])
  const select = useCallback((page: TeamSection, roster: RosterArrival = {}) => { setNavigation(false); setArrival(roster); setSection(!admin && page === 'credits' ? 'members' : page) }, [admin])
  useTeamNavigation(select)
  useSettingsDetail(closeDrawer ? 'team-member-drawer' : null, t(teamSectionLabel(section)), () => { closeDrawer?.() })
  return <TeamPanelStyle.Provider value><div className="gg-team-mobile" data-section={section}>
    <TeamHeadCard selected={section === 'information'} select={() => select('information')} />
    <div className="gg-team-phone-title"><h2>{t(teamSectionLabel(section))}</h2>
      <Button size="sm" variant="ghost" onClick={() => setNavigation(true)}>{t('otherPages')}<ChevronDown size={15} /></Button>
    </div>
    {section === 'usage' ? <div className="gg-team-usage-scroll"><TeamUsageCredits panel /></div>
      : section === 'information' ? <TeamInformation openMember={member => select('members', { member })} />
        : section === 'organization' ? <><OrganizationViewTabs view={view} onChange={setView} /><TeamOrganization view={view} phone onDrawerChange={onDrawerChange} openMembers={filter => select('members', { filter })} /></>
          : <TeamPage phone section={section} {...arrival} onDrawerChange={onDrawerChange} />}
    {navigation && <Sheet ariaLabel={t('otherPages')} onClose={() => setNavigation(false)} mobileFitContent dimNested>
      <div className="gg-team-phone-navigation"><header><h3>{t('otherPages')}</h3><ModalClose label={t('close')} onClose={() => setNavigation(false)} /></header>
        <TeamNavItems admin={admin} section={section} select={select} />
      </div>
    </Sheet>}
  </div></TeamPanelStyle.Provider>
}
