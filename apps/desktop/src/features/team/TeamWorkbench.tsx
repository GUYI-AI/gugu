import { lazy, Suspense, useCallback, useId, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { SegmentedTabs } from '@/components/ui/SegmentedTabs'
import { Button } from '@/components/ui/Button'
import { useBackLayer } from '@/components/ui/sheetStack'
import { useMobileShell } from '@/hooks/useMobileShell'
import { initialTeamSection, useTeamNavigation, type TeamSection } from './navigation'
import type { CurrentTeamContext } from '../../session/shared/team/types'
import type { WorkspaceAgentFilter, WorkspaceOrganizationScope } from './TeamWorkspaceOrganization'
import './workspaceCatalog'
import './workspace.css'

const TeamWorkspaceOrganization = lazy(() => import('./TeamWorkspaceOrganization').then(module => ({ default: module.TeamWorkspaceOrganization })))
const TeamWorkspaceAgents = lazy(() => import('./TeamWorkspaceAgents').then(module => ({ default: module.TeamWorkspaceAgents })))
const TeamWorkspaceRecentActivity = lazy(() => import('./TeamWorkspaceRecentActivity').then(module => ({ default: module.TeamWorkspaceRecentActivity })))
const TeamWorkspaceGovernance = lazy(() => import('./TeamWorkspaceGovernance').then(module => ({ default: module.TeamWorkspaceGovernance })))

const tabs = ['overview', 'organization', 'agents', 'recentActivity', 'governance'] as const
type Tab = typeof tabs[number]
function sectionFor(section: TeamSection): Tab {
  if (section === 'directory' || section === 'search') return 'organization'
  if (section === 'agents' || section === 'governance') return section
  return 'overview'
}

interface OverviewRoute { capReview: boolean; backToGovernance: () => void }
export function TeamWorkbench({ context, overview }: { context: CurrentTeamContext; overview: (route: OverviewRoute) => ReactNode }) {
  const { t } = useTranslation('teamWorkspace')
  const panel = useId(), mobile = useMobileShell()
  const [view, select] = useState<Tab>(() => sectionFor(initialTeamSection()))
  const [filter, setFilter] = useState<WorkspaceAgentFilter | null>(null)
  const [orgRoute, setOrgRoute] = useState<WorkspaceOrganizationScope>({ kind: 'directory' })
  const [restoreOrgFocus, setRestoreOrgFocus] = useState(false)
  const [capReview, setCapReview] = useState(false)
  const [restoreGovernanceFocus, setRestoreGovernanceFocus] = useState(false)
  useTeamNavigation(useCallback((section) => { setRestoreOrgFocus(false); setRestoreGovernanceFocus(false); setCapReview(false); setFilter(null); select(sectionFor(section)) }, []))

  function backToGovernance() { setCapReview(false); setRestoreGovernanceFocus(true); select('governance') }
  function reviewCaps() { setRestoreGovernanceFocus(false); setCapReview(true); select('overview') }
  const back = () => {
    if (view === 'overview' && capReview) { backToGovernance(); return }
    const returnToScope = view === 'agents' && filter !== null
    setRestoreOrgFocus(returnToScope)
    select(returnToScope ? 'organization' : 'overview')
    setFilter(null)
  }
  useBackLayer(back, mobile && (view !== 'overview' || capReview))

  function scopeAgents(scope: WorkspaceAgentFilter) { setFilter(scope); select('agents') }
  function switchTab(tab: Tab) {
    setRestoreOrgFocus(false)
    setRestoreGovernanceFocus(false)
    setCapReview(false)
    if (tab === 'agents') setFilter(null)
    select(tab)
  }
  return <div className="gg-team-workbench" data-testid="team-workbench">
    <header>
      <p>{t('workspaceScope', { name: context.team_name })}</p>
      <h1>{t('workspace')}</h1>
    </header>
    <SegmentedTabs<Tab> value={view} onChange={switchTab} items={tabs.map(value => ({ value, label: t(value), panelId: panel }))} ariaLabel={t('workspace')} />
    <section id={panel} role="tabpanel" tabIndex={0} aria-label={t(view)}>
      {view === 'overview' && overview({ capReview, backToGovernance })}
      <Suspense fallback={<p role="status" className="gg-team-workspace-state">{t('loading')}</p>}>
      {view === 'organization' && <TeamWorkspaceOrganization context={context} scope={orgRoute} setScope={setOrgRoute} showAgents={scopeAgents} restoreFocus={restoreOrgFocus} />}
      {view === 'agents' && <>
        {filter && <Button size="sm" variant="ghost" onClick={back}>{t('backToOrg')}</Button>}
        <TeamWorkspaceAgents context={context} filter={filter} onClear={() => setFilter(null)} />
      </>}
      {view === 'recentActivity' && <TeamWorkspaceRecentActivity context={context} />}
      {view === 'governance' && <TeamWorkspaceGovernance context={context} reviewCaps={reviewCaps} restoreFocus={restoreGovernanceFocus} />}
      </Suspense>
    </section>
  </div>
}
