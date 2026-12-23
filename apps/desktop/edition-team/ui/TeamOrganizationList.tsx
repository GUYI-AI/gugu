import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@gugu/edition-api/components/ui/Button'
import { IconButton } from '@gugu/edition-api/components/ui/IconButton'
import { ChevronRight, MoreHorizontal, Users } from '@gugu/edition-api/lib/icons'
import { LoadingIndicator } from '@gugu/edition-api/lib/loading/LoadingIndicator'
import { Avatar } from '@gugu/edition-api/components/Avatar'
import type { ActiveSeat, DisclosedAgents } from '../domain/organization'
import { isBranch, type BranchCard } from '../domain/organizationTree'
import type { OrganizationViewProps } from './TeamOrganizationCards'
import { BranchName, BranchSize, PersonName, useBranchName, useBranchSize } from './TeamOrganizationCards'
import { canManageCard } from './organizationCommand'
import { DepartmentActionSheet, DepartmentDeleteDialog, DepartmentLeaderPicker, DepartmentMoveSheet, DepartmentNameDialog, type DepartmentAction } from './TeamDepartmentCommands'
import { AgentStatusBar, usePhoneAgentWords } from './TeamRosterParts'
import { seatTarget } from './seatLookup'

/** The phone's organization: the desktop's cards as an indented list. */
export function TeamOrganizationList({ context, tree, organization, openPerson, openMore, search }: OrganizationViewProps & { search: ReactNode }) {
  const { t } = useTranslation('team'), name = useBranchName(), size = useBranchSize()
  const [command, setCommand] = useState<{ key: string; action?: DepartmentAction } | null>(null), close = () => setCommand(null)
  // The card is read from the tree on screen, so a command always starts from the latest revision.
  const card = organization.cards.find((item): item is BranchCard => item.key === command?.key && isBranch(item))
  const target = card && { context, tree, card }, unit = card?.department
  return <>
    {search}
    <div className="gg-team-organization-list">{organization.cards.map(item => <div key={item.key} className="gg-team-organization-row" data-kind={item.kind} data-depth={item.depth}>
      {isBranch(item) ? <>
        <Button variant="ghost" aria-expanded={item.open} aria-label={name(item)} onClick={() => organization.toggle(item.key)}>
          <ChevronRight size={14} /><span><BranchName card={item} /><BranchSize card={item} /></span><AgentStatusBar counts={item.counts.agents} />
        </Button>
        {canManageCard({ context, tree, card: item }) && <IconButton size="sm" aria-label={t('departmentManage', { name: item.name })} onClick={() => setCommand({ key: item.key })}><MoreHorizontal /></IconButton>}
      </> : item.kind === 'person' ? <Button variant="ghost" onClick={() => openPerson(seatTarget(item.seat))}>
        <Avatar name={item.seat.name} avatarUrl={item.seat.avatar} seed={item.seat.identity_id} isAgent={false} size={30} />
        <PhonePerson seat={item.seat} agents={item.agents} />
      </Button> : item.kind === 'more' ? <Button variant="ghost" onClick={() => openMore(item.unitId)}>
        <span className="gg-team-mail-icon"><Users size={16} /></span><strong>{t('organizationMore', { count: item.count })}</strong><small>{size.agents(item.agents)}</small><ChevronRight size={16} />
      </Button> : <LoadingIndicator size="inline" ariaLabel={t('loading')} />}
    </div>)}</div>
    {target && !command?.action && <DepartmentActionSheet card={card} onClose={close} onAction={action => setCommand({ key: card.key, action })} />}
    {target && (command?.action === 'create' || command?.action === 'rename') && <DepartmentNameDialog target={target} action={command.action} onClose={close} />}
    {target && unit && command?.action === 'leader' && <DepartmentLeaderPicker target={target} unit={unit} onClose={close} />}
    {target && unit && command?.action === 'move' && <DepartmentMoveSheet target={target} unit={unit} onClose={close} />}
    {target && unit && command?.action === 'delete' && <DepartmentDeleteDialog target={target} unit={unit} onClose={close} />}
  </>
}

const DOTS = 8
/** A dot for each agent while they can be counted at a glance; more than that, how many are at work, how many wait, and how many there are. */
function PhonePerson({ seat, agents }: { seat: ActiveSeat; agents: DisclosedAgents }) {
  const name = <PersonName seat={seat} phone />
  const { t, i18n } = useTranslation('team'), words = usePhoneAgentWords()(agents), number = new Intl.NumberFormat(i18n.resolvedLanguage)
  const total = <span className="gg-team-person-agents">{words}</span>
  if (typeof agents === 'string') return <>{name}{total}</>
  const states = (['working', 'waiting', 'idle'] as const).filter(state => agents[state])
  if (agents.agent_count <= DOTS) return <>
    {name}
    <span className="gg-team-person-agents" role="img" aria-label={states.map(state => `${t(state)} ${agents[state]}`).join(t('listSeparator')) || words}>
      {states.flatMap(state => Array.from({ length: agents[state] }, (_, index) => <i key={`${state}-${index}`} data-state={state} />))}
    </span>
  </>
  const busy = states.filter(state => state !== 'idle')
  return <>
    <span className="gg-team-phone-identity">
      {name}
      <span className="gg-team-phone-breakdown">
        {busy.map(state => <span key={state} aria-label={`${t(state)} ${agents[state]}`}><i data-state={state} />{number.format(agents[state])}</span>)}
        {!busy.length && <span>{t('agentsAllIdle')}</span>}
      </span>
    </span>
    {total}
  </>
}
