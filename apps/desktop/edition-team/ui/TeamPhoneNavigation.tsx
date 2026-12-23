import { useRef, useState, type PointerEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@gugu/edition-api/components/ui/Button'
import { Sheet } from '@gugu/edition-api/components/ui/Sheet'
import { BarChart3, ChevronDown, ChevronRight, ChevronUp, Info, Users, WalletCards } from '@gugu/edition-api/lib/icons'
import { useReplica, valueOf } from '@gugu/edition-api/lib/replica'
import { useTeamSession } from './context'
import { teamSectionLabel, teamSectionOpen, type TeamSection } from './navigation'
import { useCapability } from '@gugu/edition-api/lib/installationCapabilities'
import { teamDepartments } from './replicas'

const PAGES = [
  { label: 'organization', pages: [{ section: 'members', icon: Users }] },
  { label: 'management', pages: [{ section: 'credits', icon: BarChart3 }] },
  { label: 'my', pages: [{ section: 'usage', icon: WalletCards }] },
  { label: 'title', pages: [{ section: 'information', icon: Info }] },
] as const
const PULL = 24

/** The team at the foot of its organization: tap it or pull it up for the team's other pages. */
export function TeamPhoneNavigation({ admin, select }: { admin: boolean; select: (page: TeamSection) => void }) {
  const { t } = useTranslation('team'), [open, setOpen] = useState(false), billing = useCapability('billing')
  const groups = PAGES.map(group => ({ ...group, pages: group.pages.filter(page => teamSectionOpen(page.section, admin, billing)) }))
    .filter(group => group.pages.length > 0)
  return <>
    <TeamPhoneHead open={false} toggle={() => setOpen(true)} />
    {open && <Sheet ariaLabel={t('otherPages')} onClose={() => setOpen(false)} mobileFitContent mobileHeight="74dvh" dimNested focusFrame>
      <div className="gg-team-phone-pages">
        <TeamPhoneHead open toggle={() => setOpen(false)} />
        <nav aria-label={t('otherPages')}>{groups.map(group => <section key={group.label}>
          <h3>{t(group.label)}</h3>
          {group.pages.map(page => <Button key={page.section} variant="ghost" onClick={() => select(page.section)}>
            <page.icon size={20} /><span>{t(teamSectionLabel(page.section))}</span><ChevronRight size={16} />
          </Button>)}
        </section>)}</nav>
      </div>
    </Sheet>}
  </>
}

function TeamPhoneHead({ open, toggle }: { open: boolean; toggle: () => void }) {
  const { t, i18n } = useTranslation('team'), context = useTeamSession().context!
  const tree = valueOf(useReplica(teamDepartments, [context.team_id, context.membership_revision]))
  const from = useRef<number | null>(null), pulled = useRef(false)
  const move = (event: PointerEvent) => {
    if (from.current === null || (event.clientY - from.current) * (open ? 1 : -1) < PULL) return
    from.current = null; pulled.current = true
    toggle()
  }
  const Chevron = open ? ChevronDown : ChevronUp
  return <Button variant="ghost" className="gg-team-phone-head" aria-label={t('otherPages')} aria-expanded={open}
    onPointerDown={event => { from.current = event.clientY; pulled.current = false; event.currentTarget.setPointerCapture(event.pointerId) }}
    onPointerMove={move} onPointerUp={() => { from.current = null }} onPointerCancel={() => { from.current = null }}
    // A pull already did it; the click some browsers send after one must not undo it. A key press has no detail.
    onClick={event => { if (!pulled.current || event.detail === 0) toggle() }}>
    <i aria-hidden="true" />
    <span className="gg-team-head-mark" aria-hidden="true">{Array.from(context.team_name.trim())[0]?.toUpperCase()}</span>
    <span><strong>{context.team_name}</strong>
      {tree && <small>{t('teamHeadCount', { number: new Intl.NumberFormat(i18n.resolvedLanguage).format(tree.total.member_count) })}</small>}</span>
    <Chevron size={20} />
  </Button>
}
