import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Sheet, PAGE_MODAL_FRAME } from '@/components/ui/Sheet'
import { Button } from '@/components/ui/Button'
import { ModalClose } from '@/components/ui/ModalClose'
import { Users, BarChart3, WalletCards } from '@/lib/icons'
import { useAuth } from '@/store/auth'
import { useTeamSession } from './context'
import { useTeamNavigation, type TeamSection } from './navigation'
import { TeamPanelStyle } from './TeamPrimitives'
import '@/components/usage/usage.css'
import { TeamPage } from './TeamPage'
import { TeamUsageCredits } from './TeamUsageCredits'
import './team.css'

export function TeamPanel({ initialSection = 'members', onClose }: { initialSection?: TeamSection; onClose: () => void }) {
  const { user } = useAuth(), session = useTeamSession()
  if (session.status !== 'ready' || !session.context) return null
  return <TeamPanelContent key={`${user?.id}:${session.context.team_id}:${session.context.role}`} initialSection={initialSection} onClose={onClose} />
}

function TeamPanelContent({ initialSection, onClose }: { initialSection: TeamSection; onClose: () => void }) {
  const { t } = useTranslation('team'), session = useTeamSession()
  const admin = session.context?.role !== 'member'
  const [requestedSection, setSection] = useState(initialSection)
  const section = !admin && requestedSection === 'credits' ? 'members' : requestedSection
  const [closeDrawer, setCloseDrawer] = useState<(() => void) | null>(null)
  const onDrawerChange = useCallback((close: (() => void) | null) => setCloseDrawer(() => close), [])
  // Sheet already intercepts keyboard Escape and native back; an inline drawer is its first close step.
  return <Sheet {...PAGE_MODAL_FRAME} onClose={onClose} onEscape={() => { if (!closeDrawer) return false; closeDrawer(); return true }}
    ariaLabel={t('title')} testId="team-panel">
    <TeamPanelStyle.Provider value><div className="gg-team-panel">
      <nav className="gg-team-nav" aria-label={t('title')}>
        <h2>{t('title')}</h2><div className="gg-team-name" title={session.context?.team_name}>{session.context?.team_name}</div>
        {(admin ? ['members', 'credits', 'usage'] as const : ['members', 'usage'] as const).map(value => <div key={value}>
          {value === 'usage' && <div className="gg-team-nav-label">{t('my')}</div>}
          <Button variant="ghost" aria-label={t(value === 'members' ? 'memberList' : value === 'credits' ? 'creditsUsage' : 'myUsage')}
            aria-current={section === value ? 'page' : undefined} onClick={() => setSection(value)}>
            {value === 'members' ? <Users size={18} /> : value === 'credits' ? <BarChart3 size={18} /> : <WalletCards size={18} />}
            <span>{t(value === 'members' ? 'memberList' : value === 'credits' ? 'creditsUsage' : 'myUsage')}</span>
          </Button>
        </div>)}
      </nav>
      <div className="gg-team-panel-content">
        <header className="gg-team-panel-heading" data-drawer-open={Boolean(closeDrawer) || undefined}>
          <h2>{t(section === 'members' ? 'memberList' : section === 'credits' ? 'creditsUsage' : 'myUsage')}</h2>
          {!closeDrawer && <ModalClose label={t('close')} onClose={onClose} />}
        </header>
        {section === 'usage' ? <div className="gg-team-usage-scroll"><TeamUsageCredits panel /></div>
          : <TeamPage key={section} section={section} onDrawerChange={onDrawerChange} />}
      </div>
    </div></TeamPanelStyle.Provider>
  </Sheet>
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
