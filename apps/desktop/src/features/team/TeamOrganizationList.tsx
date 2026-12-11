import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import { IconButton } from '@/components/ui/IconButton'
import { ChevronRight, MoreHorizontal, Users } from '@/lib/icons'
import { LoadingIndicator } from '@/lib/loading/LoadingIndicator'
import { Avatar } from '@/components/Avatar'
import { isBranch, type BranchCard } from '../../session/shared/team/organizationTree'
import type { OrganizationViewProps } from './TeamOrganizationCards'
import { BranchName, BranchSize, PersonAgents, PersonName, useBranchName, useBranchSize } from './TeamOrganizationCards'
import { canManageCard } from './organizationCommand'
import { DepartmentActionSheet, DepartmentDeleteDialog, DepartmentLeaderPicker, DepartmentMoveSheet, DepartmentNameDialog, type DepartmentAction } from './TeamDepartmentCommands'
import { AgentStatusBar } from './TeamRosterParts'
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
        <Avatar name={item.seat.name} avatarUrl={item.seat.avatar} seed={item.seat.identity_id} isAgent={false} size="sm" /><PersonName seat={item.seat} /><PersonAgents agents={item.agents} />
      </Button> : item.kind === 'more' ? <Button variant="ghost" onClick={() => openMore(item.unitId)}>
        <span className="gg-team-mail-icon"><Users size={14} /></span><strong>{t('organizationMore', { count: item.count })}</strong><small>{size.agents(item.agents)}</small><ChevronRight size={14} />
      </Button> : <LoadingIndicator size="inline" ariaLabel={t('loading')} />}
    </div>)}</div>
    {target && !command?.action && <DepartmentActionSheet card={card} onClose={close} onAction={action => setCommand({ key: card.key, action })} />}
    {target && (command?.action === 'create' || command?.action === 'rename') && <DepartmentNameDialog target={target} action={command.action} onClose={close} />}
    {target && unit && command?.action === 'leader' && <DepartmentLeaderPicker target={target} unit={unit} onClose={close} />}
    {target && unit && command?.action === 'move' && <DepartmentMoveSheet target={target} unit={unit} onClose={close} />}
    {target && unit && command?.action === 'delete' && <DepartmentDeleteDialog target={target} unit={unit} onClose={close} />}
  </>
}
