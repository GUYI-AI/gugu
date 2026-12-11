import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/Popover'
import { SearchField } from '@/components/ui/SearchField'
import { Sheet } from '@/components/ui/Sheet'
import { ModalClose } from '@/components/ui/ModalClose'
import { ChevronDown, ChevronRight } from '@/lib/icons'
import { TeamCheckbox } from './TeamPrimitives'
import { teamRoleLabel } from './copy'
import type { Department, RosterFilter } from '../../session/shared/team/organization'
import type { TeamRole } from '../../session/shared/team/types'

const ROLES: TeamRole[] = ['superadmin', 'admin', 'member']
const NONE = ''
function orderedDepartments(nodes: Department[]) {
  const children = new Map<string | null, Department[]>()
  for (const node of nodes) children.set(node.parent_id, [...(children.get(node.parent_id) ?? []), node])
  const results: { node: Department; depth: number; ancestors: string[] }[] = []
  function walk(parent: string | null, ancestors: string[]) {
    for (const node of children.get(parent) ?? []) {
      results.push({ node, depth: ancestors.length, ancestors })
      walk(node.id, [...ancestors, node.id])
    }
  }
  walk(null, [])
  return results
}

export function DepartmentChoices({ nodes, selection, onPick, single = false, disabled = false }: {
  nodes: Department[]; selection: string[]; onPick: (key: string, checked: boolean) => void; single?: boolean; disabled?: boolean
}) {
  const { t } = useTranslation('team'), [query, setQuery] = useState('')
  const entries = useMemo(() => orderedDepartments(nodes), [nodes])
  const [expanded, setExpanded] = useState<Set<string>>(() => {
    const set = new Set<string>()
    for (const item of entries) if (selection.includes(item.node.id)) for (const key of item.ancestors) set.add(key)
    return set
  })
  const needle = query.trim().normalize().toLowerCase()
  const visible = needle ? entries.filter(({ node }) => node.name.normalize().toLowerCase().includes(needle)) : entries.filter(({ ancestors }) => ancestors.every(key => expanded.has(key)))
  const pick = (key: string, name: string, inherited: boolean) => single
    ? <Button variant="ghost" size="sm" className="gg-team-filter-choice" aria-pressed={selection.includes(key)} disabled={disabled} onClick={() => onPick(key, true)} title={name}><span>{name}</span></Button>
    : <div className="gg-team-filter-check" data-inherited={inherited || undefined}>
      <TeamCheckbox checked={inherited || selection.includes(key)} onChange={checked => onPick(key, checked)} label={name} disabled={inherited || disabled} />
      <Button variant="ghost" size="sm" disabled={inherited || disabled} onClick={() => onPick(key, !selection.includes(key))} title={name}><span>{name}</span></Button></div>
  return <>
    <SearchField value={query} maxLength={254} onChange={event => setQuery(event.target.value)} placeholder={t('searchDepartment')} />
    <div className="gg-team-filter-options">
      {!needle && <div className="gg-team-dept-option">{pick(NONE, t('unassignedDepartment'), false)}</div>}
      {visible.map(({ node, depth, ancestors }) => <div className="gg-team-dept-option" key={node.id} data-depth={depth}>
        {!needle && node.has_children && <Button variant="ghost" size="sm" className="gg-team-dept-toggle" aria-expanded={expanded.has(node.id)}
          aria-label={t('toggleDepartment', { name: node.name })} onClick={() => setExpanded(old => {
            const next = new Set(old); if (!next.delete(node.id)) next.add(node.id); return next
          })}>{expanded.has(node.id) ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</Button>}
        {pick(node.id, node.name, !single && ancestors.some(key => selection.includes(key)))}
      </div>)}
      {needle && visible.length === 0 && <p className="gg-team-filter-empty">{t('noDepartments')}</p>}
    </div>
  </>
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
  const triggerChildren = <><span title={label}>{label}</span><ChevronDown size={14} /></>
  if (phone) return <>
    <Button variant="secondary" size="sm" className="gg-team-filter-trigger" aria-label={ariaLabel} aria-expanded={open}
      disabled={disabled} onClick={() => { setDraft(filter); setOpen(true) }}>{triggerChildren}</Button>
    {open && <Sheet ariaLabel={ariaLabel} onClose={() => setOpen(false)} mobileFitContent dimNested>
      <div className="gg-team-phone-filter"><header><h3>{ariaLabel}</h3><ModalClose label={t('close')} onClose={() => setOpen(false)} /></header>{content}</div>
    </Sheet>}
  </>
  return <Popover.Root open={open} onOpenChange={setOpen}>
    <PopoverTrigger render={<Button variant="secondary" size="sm" className="gg-team-filter-trigger" aria-label={ariaLabel} disabled={disabled}>{triggerChildren}</Button>} />
    <PopoverContent menu align="end" aria-label={ariaLabel}>{content}</PopoverContent>
  </Popover.Root>
}
