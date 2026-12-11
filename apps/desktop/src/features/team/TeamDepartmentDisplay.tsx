import { useTranslation } from 'react-i18next'
import { Tooltip, TooltipContent } from '@/components/ui/Tooltip'
import { readDepartmentDisplay } from '../../session/shared/team/departmentMemberships'
import type { ActiveSeat, Department } from '../../session/shared/team/organization'

type MembershipDisplay = { member: ActiveSeat; nodes: Department[] }

export function MemberDepartmentSummary({ member, nodes }: MembershipDisplay) {
  const { t } = useTranslation('team')
  const departments = readDepartmentDisplay(member, nodes)
  if (!departments) return <span>—</span>
  if (!departments.length) return <span>{t('unassignedDepartment')}</span>
  const first = departments[0]
  if (departments.length === 1) return <span className="gg-team-cell-ell" title={[...first.ancestors, first.name].join(' › ')}>{first.name}</span>
  return <Tooltip.Root>
    <Tooltip.Trigger render={<span className="gg-team-department-summary" tabIndex={0}>
      <span className="gg-team-cell-ell">{first.name}</span><small>+{departments.length - 1}</small>
    </span>} />
    <TooltipContent role="tooltip" side="top">
      {departments.map(item => <div key={item.id}>{[...item.ancestors, item.name].join(' › ')}</div>)}
    </TooltipContent>
  </Tooltip.Root>
}

export function MultipleMemberDepartments({ member, nodes }: MembershipDisplay) {
  const { t } = useTranslation('team')
  const departments = readDepartmentDisplay(member, nodes)
  return <div className="gg-team-value-row gg-team-member-department-block">
    <span>{t('department')}</span>
    {departments ? <span className="gg-team-member-departments" role="list">
      {departments.map(({ id, name, ancestors }) => <span key={id} role="listitem">
        {!!ancestors.length && <small>{ancestors.join(' › ')} › </small>}<span>{name}</span>
      </span>)}
    </span> : <span>—</span>}
  </div>
}
