import { useMemo, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@gugu/edition-api/components/ui/Button'
import { Popover, PopoverContent, PopoverTrigger } from '@gugu/edition-api/components/ui/Popover'
import { SearchField } from '@gugu/edition-api/components/ui/SearchField'
import { Sheet } from '@gugu/edition-api/components/ui/Sheet'
import { ModalClose } from '@gugu/edition-api/components/ui/ModalClose'
import { ChevronDown, ChevronRight } from '@gugu/edition-api/lib/icons'
import { TeamCheckbox } from './TeamPrimitives'
import { teamRoleLabel } from './copy'
import { orderedDepartments } from '../domain/departmentMemberships'
import type { Department, RosterFilter } from '../domain/organization'
import type { TeamRole } from '../domain/types'

const ROLES: TeamRole[] = ['superadmin', 'admin', 'member']
const NONE = ''
/** `filter` ticks a department with everything under it; `independent` ticks exactly one department each; `single` picks one. */
export function DepartmentChoices({ nodes, selection, onPick, mode = 'filter', disabled = false, unassigned }: {
  nodes: Department[]; selection: string[]; onPick: (key: string, checked: boolean) => void; mode?: 'filter' | 'independent' | 'single'; disabled?: boolean; unassigned?: number
}) {
  const { t } = useTranslation('team'), [query, setQuery] = useState(''), single = mode === 'single'
  const entries = useMemo(() => orderedDepartments(nodes), [nodes])
  const [expanded, setExpanded] = useState<Set<string>>(() => {
    const set = new Set<string>()
    for (const item of entries) if (selection.includes(item.node.id)) for (const key of item.ancestors) set.add(key)
    return set
  })
  const size = (count?: number) => count !== undefined && <small>{t('departmentPeople', { count })}</small>
  const needle = query.trim().normalize().toLowerCase()
  const visible = needle ? entries.filter(({ node }) => node.name.normalize().toLowerCase().includes(needle)) : entries.filter(({ ancestors }) => ancestors.every(key => expanded.has(key)))
  const pick = (key: string, name: string, inherited: boolean, count?: number) => single
    ? <Button variant="ghost" size="sm" className="gg-team-filter-choice" aria-pressed={selection.includes(key)} disabled={disabled} onClick={() => onPick(key, true)} title={name}><span>{name}</span>{size(count)}</Button>
    : <div className="gg-team-filter-check" data-inherited={inherited || undefined}>
      <TeamCheckbox checked={inherited || selection.includes(key)} onChange={checked => onPick(key, checked)} label={name} disabled={inherited || disabled} />
      <Button variant="ghost" size="sm" disabled={inherited || disabled} onClick={() => onPick(key, !selection.includes(key))} title={name}><span>{name}</span>{size(count)}</Button></div>
  return <>
    <SearchField value={query} maxLength={254} onChange={event => setQuery(event.target.value)} placeholder={t('searchDepartment')} />
    <div className="gg-team-filter-options">
      {!needle && mode !== 'independent' && <div className="gg-team-dept-option">{pick(NONE, t('unassignedDepartment'), false, unassigned)}</div>}
      {visible.map(({ node, depth, ancestors }) => <div className="gg-team-dept-option" key={node.id} data-depth={depth}>
        {!needle && node.has_children && <Button variant="ghost" size="sm" className="gg-team-dept-toggle" aria-expanded={expanded.has(node.id)}
          aria-label={t('toggleDepartment', { name: node.name })} onClick={() => setExpanded(old => {
            const next = new Set(old); if (!next.delete(node.id)) next.add(node.id); return next
          })}>{expanded.has(node.id) ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</Button>}
        {pick(node.id, node.name, mode === 'filter' && ancestors.some(key => selection.includes(key)), node.member_count)}
      </div>)}
      {needle && visible.length === 0 && <p className="gg-team-filter-empty">{t('noDepartments')}</p>}
    </div>
  </>
}

/** One roster picker: anchored to its button on desktop, a sheet on the phone. The button's own words name it unless they are only a value. */
export function RosterPicker({ phone, open, setOpen, label, valueTrigger = false, trigger, children, disabled, variant = 'secondary', className }: {
  phone: boolean; open: boolean; setOpen: (open: boolean) => void; label: string; valueTrigger?: boolean; trigger: ReactNode; children: ReactNode
  disabled?: boolean; variant?: 'secondary' | 'ghost'; className?: string
}) {
  const { t } = useTranslation('team')
  if (phone) return <>
    <Button variant={variant} size="sm" className={className} aria-label={valueTrigger ? label : undefined} aria-expanded={open} disabled={disabled} onClick={() => setOpen(true)}>{trigger}</Button>
    {open && <Sheet ariaLabel={label} onClose={() => setOpen(false)} mobileFitContent dimNested>
      <div className="gg-team-phone-filter"><header><h3>{label}</h3><ModalClose label={t('close')} onClose={() => setOpen(false)} /></header>{children}</div>
    </Sheet>}
  </>
  return <Popover.Root open={open} onOpenChange={setOpen}>
    <PopoverTrigger render={<Button variant={variant} size="sm" className={className} aria-label={valueTrigger ? label : undefined} disabled={disabled}>{trigger}</Button>} />
    <PopoverContent menu align="end" aria-label={label}>{children}</PopoverContent>
  </Popover.Root>
}

type Kind = 'department' | 'role'
export function RosterFilterControl({ kind, filter, nodes, onChange, phone, disabled }: {
  kind: Kind; filter: RosterFilter; nodes?: Department[]; onChange: (filter: RosterFilter) => void; phone: boolean; disabled?: boolean
}) {
  const { t } = useTranslation('team'), [open, setOpen] = useState(false)
  const [draft, setDraft] = useState<RosterFilter>(filter)
  const department = kind === 'department'
  const selection = (value: RosterFilter) => department ? [...(value.unit_ids ?? []), ...(value.include_unassigned ? [NONE] : [])] : value.roles ?? []
  const keys = selection(filter)
  const keyLabel = (key: string) => department ? (key === NONE ? t('unassignedDepartment') : nodes?.find(node => node.id === key)?.name ?? t('department')) : teamRoleLabel(key as TeamRole, t)
  const label = keys.length > 1 ? t('selectedFilters', { count: keys.length }) : keys.length === 1 ? keyLabel(keys[0]) : t(department ? 'allDepartments' : 'allRoles')
  const update = (value: RosterFilter, next: string[]) => department
    ? { ...value, unit_ids: next.filter(Boolean).sort(), include_unassigned: next.includes(NONE) }
    : { ...value, roles: next.sort() as TeamRole[] }
  const display = phone ? draft : filter
  const change = phone ? setDraft : onChange
  const toggle = (key: string, checked: boolean) => {
    let next = selection(display).filter(value => value !== key)
    if (checked) {
      // One selected parent already includes its entire subtree. Don't retain redundant descendants.
      const covered = department ? orderedDepartments(nodes ?? []).filter(item => item.ancestors.includes(key)).map(item => item.node.id) : []
      next = [...next.filter(id => !covered.includes(id)), key]
    }
    change(update(display, next))
  }
  const content = <div className="gg-team-filter-inner">
    {department ? <DepartmentChoices nodes={nodes ?? []} selection={selection(display)} onPick={toggle} /> :
      <div className="gg-team-filter-options">{ROLES.map(role => <div key={role} className="gg-team-filter-check">
        <TeamCheckbox label={teamRoleLabel(role, t)} checked={selection(display).includes(role)} onChange={checked => toggle(role, checked)} />
        <Button variant="ghost" size="sm" onClick={() => toggle(role, !selection(display).includes(role))}>{teamRoleLabel(role, t)}</Button>
      </div>)}</div>}
    <div className="gg-team-filter-actions">
      {phone && <span>{t('selectedFilters', { count: selection(display).length })}</span>}
      <Button variant="ghost" size="sm" onClick={() => change(update(display, []))}>{t('clearFilters')}</Button>
      {phone && <Button variant="primary" size="sm" onClick={() => { onChange(draft); setOpen(false) }}>{t('filtersDone')}</Button>}
    </div>
  </div>
  const ariaLabel = t(department ? 'departmentFilter' : 'roleFilter')
  return <RosterPicker phone={phone} open={open} setOpen={next => { if (next) setDraft(filter); setOpen(next) }} label={ariaLabel} valueTrigger disabled={disabled}
    className="gg-team-filter-trigger" trigger={<><span title={label}>{label}</span><ChevronDown size={14} /></>}>{content}</RosterPicker>
}
