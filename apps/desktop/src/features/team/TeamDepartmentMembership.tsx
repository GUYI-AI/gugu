import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import { Tooltip, TooltipContent } from '@/components/ui/Tooltip'
import { useReplica, valueOf } from '@/lib/replica'
import { departmentMembershipPick, readDepartmentDisplay } from '../../session/shared/team/departmentMemberships'
import type { ActiveSeat, Department, DepartmentSettings, RosterFilter } from '../../session/shared/team/organization'
import type { CurrentTeamContext } from '../../session/shared/team/types'
import { useDepartmentAssignment } from './organizationCommand'
import { teamRosterPage } from './replicas'
import { TeamDialog, TeamReadingState } from './TeamPrimitives'
import { DepartmentChoices, RosterPicker } from './TeamRosterFilters'

type MembershipDisplay = { member: ActiveSeat; nodes: Department[] }
export type DepartmentEditing = { context: CurrentTeamContext; revision: number; settings: DepartmentSettings; phone: boolean }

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

/** Which departments a person is in. Someone in one department of a one-department team is moved; otherwise each tick joins or leaves. */
export function MemberDepartments({ member, nodes, editing }: MembershipDisplay & { editing?: DepartmentEditing }) {
  const { t } = useTranslation('team')
  const departments = readDepartmentDisplay(member, nodes)
  const multiple = departments !== undefined && departments.length > 1
  const value = multiple
    ? <span className="gg-team-member-departments" role="list">{departments.map(({ id, name, ancestors }) => <span key={id} role="listitem">
      {!!ancestors.length && <small>{ancestors.join(' › ')} › </small>}<span>{name}</span>
    </span>)}</span>
    : <span>{departments?.[0]?.name ?? (departments ? t('unassignedDepartment') : '—')}</span>
  return <div className="gg-team-value-row gg-team-member-department-block" data-multiple={multiple || undefined}>
    <span>{t('department')}</span>
    {editing && departments ? <MemberDepartmentPicker member={member} nodes={nodes} editing={editing} value={value} /> : value}
  </div>
}

function MemberDepartmentPicker({ member, nodes, editing, value }: MembershipDisplay & { editing: DepartmentEditing; value: React.ReactElement }) {
  const { t } = useTranslation('team'), { busy, error, setError, assign } = useDepartmentAssignment(editing)
  const [open, setOpen] = useState(false)
  const allowed = editing.settings.allow_multiple_units, single = !allowed && member.unit_ids.length <= 1
  async function pick(key: string) {
    const action = departmentMembershipPick(member.unit_ids, allowed, key || null)
    if (action === 'unchanged') { if (single) setOpen(false); return }
    if (action === 'blocked') { setError(t('departmentMembershipBlocked')); return }
    const department = nodes.find(node => node.id === key)?.name ?? t('unassignedDepartment'), person = member.name
    const done = action === 'move' ? t('departmentMoved', { person, department }) : action === 'join' ? t('departmentJoined', { person, department })
      : t(member.unit_ids.length === 1 ? 'departmentLeftLast' : 'departmentLeft', { person, department })
    if (await assign({ action, unit_id: key || null, member_ids: [member.id] }, done) && single) setOpen(false)
  }
  return <RosterPicker phone={editing.phone} open={open} setOpen={next => { if (!busy) { setOpen(next); setError('') } }}
    label={t(single ? 'departmentMoveTo' : 'departmentMemberPicker', { name: member.name })} valueTrigger trigger={value} variant="ghost">
    <div className="gg-team-filter-inner">
      <DepartmentChoices nodes={nodes} selection={single && !member.unit_ids.length ? [''] : member.unit_ids} mode={single ? 'single' : 'independent'}
        disabled={busy} onPick={key => { void pick(key) }} />
      {(error || !single) && <small role={error ? 'alert' : 'status'}>{error || t('departmentMembershipCount', { count: member.unit_ids.length })}</small>}
    </div>
  </RosterPicker>
}

type BulkTarget = { member_ids: string[] } | { filter: RosterFilter; expected_count: number }
/** Moves the chosen people, or everyone the filters match, to one department; `several`: how many of the chosen are in more than one. */
export function BulkDepartmentPicker({ nodes, target, count, several, editing, onMoved }: {
  nodes: Department[]; target: BulkTarget; count: number; several: number; editing: DepartmentEditing; onMoved: () => void
}) {
  const { t } = useTranslation('team'), [open, setOpen] = useState(false), [unit, setUnit] = useState<{ id: string | null; name: string } | null>(null)
  return <>
    <RosterPicker phone={editing.phone} open={open} setOpen={setOpen} label={t('departmentMoveTo')} trigger={t('assignDepartment')} variant="ghost">
      <div className="gg-team-filter-inner">
        <DepartmentChoices nodes={nodes} selection={[]} mode="single" onPick={key => {
          setOpen(false); setUnit({ id: key || null, name: nodes.find(node => node.id === key)?.name ?? t('unassignedDepartment') })
        }} />
      </div>
    </RosterPicker>
    {unit && <BulkMoveDialog unit={unit} target={target} count={count} several={several} editing={editing} onClose={() => setUnit(null)} onMoved={onMoved} />}
  </>
}

/** A move leaves every department someone is in, so it says how many would leave more than the one on screen. */
function BulkMoveDialog({ unit, target, count, several, editing, onClose, onMoved }: {
  unit: { id: string | null; name: string }; target: BulkTarget; count: number; several: number; editing: DepartmentEditing; onClose: () => void; onMoved: () => void
}) {
  const { t } = useTranslation('team'), { context } = editing, { busy, error, assign } = useDepartmentAssignment(editing)
  const reading = useReplica(teamRosterPage, 'filter' in target ? [context.team_id, context.membership_revision,
    { tab: 'active', filter: target.filter, page: 1, pageSize: 1, viewer: context.role, multipleDepartments: true }] : null)
  const leaving = 'filter' in target ? valueOf(reading)?.total_count : several
  async function move() {
    if (await assign({ action: 'move', unit_id: unit.id, ...target }, t('departmentBulkMoved', { count, department: unit.name }))) { onClose(); onMoved() }
  }
  return <TeamDialog title={t('departmentBulkMoveTitle', { count, department: unit.name })} onClose={() => { if (!busy) onClose() }} actions={<>
    <Button disabled={busy} onClick={onClose}>{t('cancel')}</Button>
    <Button variant="primary" disabled={busy || leaving === undefined} onClick={() => { void move() }}>{t('departmentBulkMoveButton')}</Button>
  </>}>
    {leaving === undefined ? <TeamReadingState reading={reading} /> : leaving > 0 ? <p>{t('departmentBulkLeaving', { count: leaving })}</p> : null}
    {error && <p role="alert" className="gg-team-error">{error}</p>}
  </TeamDialog>
}
