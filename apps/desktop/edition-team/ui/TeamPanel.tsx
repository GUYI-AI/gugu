import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Sheet, PAGE_MODAL_FRAME } from '@gugu/edition-api/components/ui/Sheet'
import { Button } from '@gugu/edition-api/components/ui/Button'
import { ModalClose } from '@gugu/edition-api/components/ui/ModalClose'
import { Users, BarChart3, Network, ChevronRight, WalletCards } from '@gugu/edition-api/lib/icons'
import { useReplica, valueOf } from '@gugu/edition-api/lib/replica'
import { teamDepartments } from './replicas'
import { useAuth } from '@gugu/edition-api/store/auth'
import { useTeamSession } from './context'
import { teamSectionLabel, teamSectionOpen, useTeamNavigation, type TeamSection } from './navigation'
import { useCapability } from '@gugu/edition-api/lib/installationCapabilities'
import { TeamPanelStyle } from './TeamPrimitives'
import '@gugu/edition-api/usage-styles'
import { TeamPage } from './TeamPage'
import { TeamUsageCredits } from './TeamUsageCredits'
import { TeamInformation } from './TeamInformation'
import { OrganizationViewTabs, TeamOrganization, type OrganizationView } from './TeamOrganization'
import type { ActiveSeat, RosterFilter } from '../domain/organization'
import './team.css'

/** What another page opened the roster for. */
export type RosterArrival = { member?: ActiveSeat; filter?: RosterFilter }

export function TeamPanel({ initialSection = 'organization', onClose }: { initialSection?: TeamSection; onClose: () => void }) {
  const { user } = useAuth(), session = useTeamSession()
  if (session.status !== 'ready' || !session.context) return null
  return <TeamPanelContent key={`${user?.id}:${session.context.team_id}:${session.context.role}`} initialSection={initialSection} onClose={onClose} />
}

function TeamPanelContent({ initialSection, onClose }: { initialSection: TeamSection; onClose: () => void }) {
  const { t } = useTranslation('team'), session = useTeamSession()
  const admin = session.context?.role !== 'member'
  const [requestedSection, setSection] = useState(initialSection), [arrival, setArrival] = useState<RosterArrival>({})
  const select = (next: TeamSection, roster: RosterArrival = {}) => { setArrival(roster); setSection(next) }
  const billing = useCapability('billing')
  const section = teamSectionOpen(requestedSection, admin, billing) ? requestedSection : 'members'
  const [view, setView] = useState<OrganizationView>('sky')
  const [closeDrawer, setCloseDrawer] = useState<(() => void) | null>(null)
  const onDrawerChange = useCallback((close: (() => void) | null) => setCloseDrawer(() => close), [])
  // Sheet already intercepts keyboard Escape and native back; an inline drawer is its first close step.
  return <Sheet {...PAGE_MODAL_FRAME} desktopWidth="min(1176px, calc(100vw - 80px))" desktopHeight="828px" desktopMaxHeight="calc(100dvh - 80px)" onClose={onClose} onEscape={() => { if (!closeDrawer) return false; closeDrawer(); return true }}
    ariaLabel={t('title')} testId="team-panel">
    <TeamPanelStyle.Provider value><div className="gg-team-panel">
      <nav className="gg-team-nav" aria-label={t('title')}>
        <h2>{t('title')}</h2><TeamHeadCard selected={section === 'information'} select={() => select('information')} />
        <TeamNavItems admin={admin} section={section} select={select} />
      </nav>
      <div className="gg-team-panel-content">
        <header className="gg-team-panel-heading" data-drawer-open={Boolean(closeDrawer) || undefined}>
          <h2>{t(teamSectionLabel(section))}</h2>
          {section === 'organization' && <OrganizationViewTabs view={view} onChange={setView} />}
          {!closeDrawer && <ModalClose label={t('close')} onClose={onClose} />}
        </header>
        {section === 'usage' ? <div className="gg-team-usage-scroll"><TeamUsageCredits panel /></div>
          : section === 'information' ? <TeamInformation openMember={member => select('members', { member })} />
            : section === 'organization' ? <TeamOrganization view={view} onDrawerChange={onDrawerChange} openMembers={filter => select('members', { filter })} />
              : <TeamPage key={section} section={section} {...arrival} onDrawerChange={onDrawerChange} />}
      </div>
    </div></TeamPanelStyle.Provider>
  </Sheet>
}

const NAV = [
  { section: 'organization', icon: Network },
  { label: 'organization', section: 'members', icon: Users },
  { label: 'management', section: 'credits', icon: BarChart3 },
  { label: 'my', section: 'usage', icon: WalletCards },
] as const

function TeamNavItems({ admin, section, select }: { admin: boolean; section: TeamSection; select: (page: TeamSection) => void }) {
  const { t } = useTranslation('team'), billing = useCapability('billing')
  return NAV.filter(item => teamSectionOpen(item.section, admin, billing)).map(item => <div className="gg-team-nav-group" key={item.section}>
    {'label' in item && <div className="gg-team-nav-label">{t(item.label)}</div>}
    <Button variant="ghost" aria-label={t(teamSectionLabel(item.section))} aria-current={section === item.section ? 'page' : undefined}
      onClick={() => select(item.section)}><item.icon size={18} /><span>{t(teamSectionLabel(item.section))}</span></Button>
  </div>)
}

function TeamHeadCard({ selected, select }: { selected: boolean; select: () => void }) {
  const { t, i18n } = useTranslation('team'), context = useTeamSession().context
  const reading = useReplica(teamDepartments, context ? [context.team_id, context.membership_revision] : null)
  const tree = valueOf(reading)
  if (!context) return null
  const initial = Array.from(context.team_name.trim())[0]?.toUpperCase()
  return <Button variant="ghost" className="gg-team-head-card" aria-label={t('teamInformation')} aria-current={selected ? 'page' : undefined} onClick={select}>
    <span className="gg-team-head-mark" aria-hidden="true">{initial}</span>
    <div><strong title={context.team_name}>{context.team_name}</strong>
      {tree && <small>{t('teamHeadCount', { number: new Intl.NumberFormat(i18n.resolvedLanguage).format(tree.total.member_count) })}</small>}</div>
    <ChevronRight className="gg-team-head-chevron" size={16} />
  </Button>
}

/** Desktop owns one team surface. Mobile keeps its existing Settings page. Account changes unmount every local draft. */
export function TeamPanelHost() {
  const { user } = useAuth(), session = useTeamSession()
  const [request, setRequest] = useState<{ owner: string; section: TeamSection; sequence: number } | null>(null)
  useEffect(() => { setRequest(previous => previous?.owner === user?.id ? previous : null) }, [user?.id])
  useTeamNavigation(useCallback(section => {
    if (user && session.status === 'ready') setRequest(previous => ({ owner: user.id, section, sequence: (previous?.sequence ?? 0) + 1 }))
  }, [user, session.status]))
  return request && request.owner === user?.id && session.status === 'ready'
    ? <TeamPanel key={request.sequence} initialSection={request.section} onClose={() => setRequest(null)} /> : null
}
