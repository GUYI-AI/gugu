import { useDeferredValue, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import { Field } from '@/components/ui/Field'
import { MenuItem, MenuSeparator, MenuSubmenu, useMenuSearch } from '@/components/ui/Menu'
import { Popover, PopoverContent } from '@/components/ui/Popover'
import { RefreshFailed } from '@/components/ui/RefreshFailed'
import { SearchField } from '@/components/ui/SearchField'
import { Sheet } from '@/components/ui/Sheet'
import { ModalClose } from '@/components/ui/ModalClose'
import { Check, Folder, Pencil, Plus, Trash, User } from '@/lib/icons'
import { useReplicas, valueOf } from '@/lib/replica'
import { departmentSubtree, type BranchCard } from '../../session/shared/team/organizationTree'
import type { Department } from '../../session/shared/team/organization'
import { departmentDestinations, useDepartmentChange, type DepartmentTarget } from './organizationCommand'
import { teamRosterPage } from './replicas'
import { TeamDialog, TeamReadingState } from './TeamPrimitives'

export type DepartmentAction = 'create' | 'rename' | 'leader' | 'move' | 'delete'

/** The desktop menu of a department card: its ⋯ and its right click show the same rows. */
export function DepartmentMenuItems({ target, onAction, onMove }: {
  target: DepartmentTarget; onAction: (action: DepartmentAction) => void; onMove: (parentId: string | null) => void
}) {
  const { t } = useTranslation('team'), unit = target.card.department
  const destinations = useMenuSearch(unit ? departmentDestinations(target, unit, t('departmentTopLevel')) : [], row => row.name)
  return <>
    <MenuItem icon={<Plus size={16} />} onClick={() => onAction('create')}>{t('departmentCreate')}</MenuItem>
    {unit && <>
      <MenuItem icon={<Pencil size={16} />} onClick={() => onAction('rename')}>{t('departmentRename')}</MenuItem>
      <MenuItem icon={<User size={16} />} onClick={() => onAction('leader')}>{t('departmentSetLeader')}</MenuItem>
      <MenuSubmenu icon={<Folder size={16} />} label={t('departmentMove')} search={destinations.search}>
        {destinations.shown.map(row => <MenuItem key={row.id ?? ''} onClick={() => onMove(row.id)}>
          <span className="gg-team-move-row" data-depth={destinations.search?.value ? 0 : row.depth}>{row.name}</span>
        </MenuItem>)}
      </MenuSubmenu>
      <MenuSeparator />
      <MenuItem icon={<Trash size={16} />} danger onClick={() => onAction('delete')}>{t('departmentDelete')}</MenuItem>
    </>}
  </>
}

/** The same commands on the phone: a sheet from the bottom. */
export function DepartmentActionSheet({ card, onAction, onClose }: { card: BranchCard; onAction: (action: DepartmentAction) => void; onClose: () => void }) {
  const { t } = useTranslation('team')
  const row = (action: DepartmentAction, label: string) => <Button variant="ghost" data-danger={action === 'delete' || undefined} onClick={() => onAction(action)}>{label}</Button>
  return <Sheet ariaLabel={card.name} onClose={onClose} mobileFitContent dimNested>
    <div className="gg-team-phone-filter gg-team-phone-actions"><header><h3>{card.name}</h3><ModalClose label={t('close')} onClose={onClose} /></header>
      {row('create', t('departmentCreate'))}
      {card.department && <>{row('rename', t('departmentRename'))}{row('leader', t('departmentSetLeader'))}{row('move', t('departmentMove'))}{row('delete', t('departmentDelete'))}</>}
    </div>
  </Sheet>
}

export function DepartmentDeleteDialog({ target, unit, onClose }: { target: DepartmentTarget; unit: Department; onClose: () => void }) {
  const { t } = useTranslation('team'), { busy, error, remove } = useDepartmentChange(target)
  const people = unit.member_count, departments = target.tree.nodes.filter(node => node.parent_id === unit.id).length
  const parent = target.tree.nodes.find(node => node.id === unit.parent_id)
  // People under a top-level department go nowhere else to; its departments become top-level ones.
  const lines = parent
    ? [people || departments ? t(!departments ? 'departmentDeletePeople' : !people ? 'departmentDeleteDepartments' : 'departmentDeleteBoth',
      { people, departments, parent: parent.name }) : t('departmentDeleteEmpty')]
    : [people ? t('departmentDeleteTopPeople', { people }) : t('departmentDeleteEmpty'), ...(departments ? [t('departmentDeleteTopDepartments', { departments })] : [])]
  return <TeamDialog title={t('departmentDeleteTitle', { name: unit.name })} onClose={() => { if (!busy) onClose() }} actions={<>
    <Button disabled={busy} onClick={onClose}>{t('cancel')}</Button>
    <Button variant="danger" disabled={busy} onClick={async () => { if (await remove(unit)) onClose() }}>{t('departmentDeleteButton')}</Button>
  </>}>
    {lines.map(line => <p key={line}>{line}</p>)}
    {error && <p role="alert" className="gg-team-error">{error}</p>}
  </TeamDialog>
}

/** Naming a department on the phone; the desktop names it in its own card. */
export function DepartmentNameDialog({ target, action, onClose }: { target: DepartmentTarget; action: 'create' | 'rename'; onClose: () => void }) {
  const { t } = useTranslation('team'), change = useDepartmentChange(target), { card } = target, unit = card.department
  const [name, setName] = useState(action === 'rename' ? card.name : ''), value = name.trim().normalize()
  async function save() {
    if (action === 'rename' && value === card.name) { onClose(); return }
    if (await (action === 'rename' && unit ? change.rename(unit, value) : change.create(unit?.id ?? null, value))) onClose()
  }
  return <TeamDialog title={action === 'create' ? t('departmentCreateUnder', { name: card.name }) : t('departmentRenameTitle')} onClose={() => { if (!change.busy) onClose() }} actions={<>
    <Button disabled={change.busy} onClick={onClose}>{t('cancel')}</Button>
    <Button variant="primary" disabled={change.busy || !value} onClick={() => { void save() }}>{t(action === 'create' ? 'departmentCreateButton' : 'save')}</Button>
  </>}>
    <form onSubmit={event => { event.preventDefault(); if (value) void save() }}><Field.Root>
      <Field.Input aria-label={t('departmentName')} placeholder={t('departmentName')} maxLength={80} autoFocus value={name} onChange={event => setName(event.target.value)} />
    </Field.Root></form>
    {change.error && <p role="alert" className="gg-team-error">{change.error}</p>}
  </TeamDialog>
}

export function DepartmentMoveSheet({ target, unit, onClose }: { target: DepartmentTarget; unit: Department; onClose: () => void }) {
  const { t } = useTranslation('team'), { busy, error, move } = useDepartmentChange(target), [query, setQuery] = useState('')
  const needle = query.trim().normalize().toLowerCase()
  const rows = departmentDestinations(target, unit, t('departmentTopLevel')).filter(row => row.name.normalize().toLowerCase().includes(needle))
  const label = t('departmentMoveTitle', { name: unit.name })
  return <Sheet ariaLabel={label} onClose={() => { if (!busy) onClose() }} mobileFitContent dimNested>
    <div className="gg-team-phone-filter"><header><h3>{label}</h3><ModalClose label={t('close')} onClose={onClose} /></header>
      <SearchField value={query} maxLength={254} placeholder={t('searchDepartment')} onChange={event => setQuery(event.target.value)} />
      <div className="gg-team-filter-options">{rows.map(row => <div className="gg-team-dept-option" key={row.id ?? ''} data-depth={needle ? 0 : row.depth}>
        <Button variant="ghost" size="sm" className="gg-team-filter-choice" disabled={busy} onClick={async () => { if (await move(unit, row.id)) onClose() }}><span>{row.name}</span></Button>
      </div>)}{!rows.length && <p className="gg-team-filter-empty">{t('noDepartments')}</p>}</div>
      {error && <small role="alert">{error}</small>}
    </div>
  </Sheet>
}

const LEADERS_READ = 50
/** Everyone in the department and under it, or nobody: searched, or scrolled to, the next ones read as the end comes near. */
export function DepartmentLeaderList({ target, unit, change, onDone }: {
  target: DepartmentTarget; unit: Department; change: ReturnType<typeof useDepartmentChange>; onDone: () => void
}) {
  const { t } = useTranslation('team'), { context } = target, { busy, error, setLeader } = change
  const [query, setQuery] = useState(''), [pages, setPages] = useState(1), search = useDeferredValue(query.trim().normalize())
  const readings = useReplicas(teamRosterPage, Array.from({ length: pages }, (_, index) => [context.team_id, context.membership_revision,
    { tab: 'active' as const, filter: { unit_ids: [unit.id], ...(search ? { query: search } : {}) }, page: index + 1, pageSize: LEADERS_READ, viewer: context.role }]))
  const read = readings.map(valueOf), people = read.flatMap(page => page?.rows ?? []), last = read.at(-1), current = unit.leader?.member_id ?? null
  const unread = readings.find(reading => reading.state !== 'value'), stale = readings.find(reading => reading.state === 'value' && reading.error)
  const subtree = departmentSubtree(target.tree.nodes, unit.id), under = target.tree.nodes.filter(node => subtree.has(node.id))
  async function pick(leader: { id: string; name: string } | null) {
    if ((leader?.id ?? null) === current || await setLeader(unit, leader)) onDone()
  }
  const choice = (id: string | null, name: string, department: string | undefined, onPick: () => void) => <Button key={id ?? ''} variant="ghost" size="sm" className="gg-team-filter-choice"
    aria-pressed={id === current} disabled={busy} onClick={onPick}><span>{name}</span>{department && <small>{department}</small>}{id === current && <Check size={14} />}</Button>
  return <div className="gg-team-filter-inner gg-team-leader-picker">
    <SearchField value={query} maxLength={254} placeholder={t('departmentLeaderSearch')} onChange={event => { setQuery(event.target.value); setPages(1) }} />
    <div className="gg-team-filter-options" onScroll={({ currentTarget: list }) => {
      if (last?.has_next && list.scrollHeight - list.scrollTop - list.clientHeight < list.clientHeight) setPages(pages + 1)
    }}>
      {!search && choice(null, t('departmentNoLeaderChoice'), undefined, () => { void pick(null) })}
      {people.map(person => choice(person.id, person.name, 'unit_ids' in person ? under.find(node => person.unit_ids.includes(node.id))?.name : undefined, () => { void pick(person) }))}
      {unread ? <TeamReadingState reading={unread} /> : stale && <RefreshFailed reading={stale} />}
      {last && !people.length && search && <p className="gg-team-filter-empty">{t('departmentPeopleNotFound', { query: search })}</p>}
    </div>
    {error && <small role="alert">{error}</small>}
  </div>
}

/** Beside the card on desktop, a sheet on the phone. */
export function DepartmentLeaderPicker({ target, unit, anchor, onClose }: { target: DepartmentTarget; unit: Department; anchor?: Element; onClose: () => void }) {
  const { t } = useTranslation('team'), change = useDepartmentChange(target), label = t('departmentLeaderOf', { name: unit.name })
  const content = <DepartmentLeaderList target={target} unit={unit} change={change} onDone={onClose} />, close = () => { if (!change.busy) onClose() }
  if (!anchor) return <Sheet ariaLabel={label} onClose={close} mobileFitContent dimNested>
    <div className="gg-team-phone-filter"><header><h3>{label}</h3><ModalClose label={t('close')} onClose={close} /></header>{content}</div>
  </Sheet>
  return <Popover.Root open onOpenChange={open => { if (!open) close() }}>
    <PopoverContent menu align="start" anchor={anchor} aria-label={label}>{content}</PopoverContent>
  </Popover.Root>
}
