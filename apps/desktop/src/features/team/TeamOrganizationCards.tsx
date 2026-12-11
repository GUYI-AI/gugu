/* eslint-disable react-refresh/only-export-components -- the card words are shared by the canvas and the phone list. */
import { useTranslation } from 'react-i18next'
import type { ActiveSeat, DepartmentTree, DisclosedAgents } from '../../session/shared/team/organization'
import type { BranchCard } from '../../session/shared/team/organizationTree'
import type { CurrentTeamContext } from '../../session/shared/team/types'
import type { OrganizationState } from './TeamOrganization'
import { teamRoleLabel } from './copy'
import type { SeatTarget } from './seatLookup'
import { AgentStatusBar } from './TeamRosterParts'

export type OrganizationViewProps = { context: CurrentTeamContext; tree: DepartmentTree; organization: OrganizationState
  openPerson: (target: SeatTarget) => void; openMore: (unitId: string | null) => void }

export function useBranchName() {
  const { t } = useTranslation('team')
  return (card: BranchCard) => card.kind === 'unassigned' ? t('unassignedDepartment') : card.name
}

export function BranchName({ card }: { card: BranchCard }) {
  const { t } = useTranslation('team'), name = useBranchName()(card), leader = card.department?.leader
  return <span className="gg-team-branch-name"><strong title={name}>{name}</strong>
    {card.department && <small>{leader ? t('departmentLeader', { name: leader.name }) : t('departmentNoLeader')}</small>}</span>
}

export function BranchSize({ card }: { card: BranchCard }) {
  const { t, i18n } = useTranslation('team'), fmt = new Intl.NumberFormat(i18n.resolvedLanguage)
  return <span className="gg-team-branch-size">{t('departmentPeople', { count: card.counts.member_count })}{t('listSeparator')}{t('agentCount', { number: fmt.format(card.counts.agents.agent_count) })}</span>
}

export function PersonName({ seat }: { seat: ActiveSeat }) {
  const { t } = useTranslation('team')
  return <span className="gg-team-branch-name"><strong title={seat.name}>{seat.name}</strong>
    {seat.role !== 'member' && <span className="gg-team-role" data-role={seat.role}>{teamRoleLabel(seat.role, t)}</span>}</span>
}

const DOTS = 8
/** A dot per agent while they can be counted at a glance, then their proportions. */
export function PersonAgents({ agents }: { agents: DisclosedAgents }) {
  const { t, i18n } = useTranslation('team')
  if (typeof agents === 'string') return <span className="gg-team-person-agents">{t(`agentBucket_${agents}`)}</span>
  if (!agents.agent_count) return <span className="gg-team-person-agents">{t('noAgentsYet')}</span>
  const states = (['working', 'waiting', 'idle'] as const).filter(state => agents[state])
  if (agents.agent_count > DOTS) return <span className="gg-team-person-agents"><AgentStatusBar counts={agents} />
    {t('agentCount', { number: new Intl.NumberFormat(i18n.resolvedLanguage).format(agents.agent_count) })}</span>
  return <span className="gg-team-person-agents" role="img" aria-label={states.map(state => `${t(state)} ${agents[state]}`).join(t('listSeparator'))}>
    {states.flatMap(state => Array.from({ length: agents[state] }, (_, index) => <i key={`${state}-${index}`} data-state={state} />))}</span>
}
