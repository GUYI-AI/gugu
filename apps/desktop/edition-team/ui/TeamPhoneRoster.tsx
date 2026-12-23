import { useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Avatar } from '@gugu/edition-api/components/Avatar'
import { Button } from '@gugu/edition-api/components/ui/Button'
import { Unknown } from '@gugu/edition-api/components/ui/Unknown'
import { useLongPress } from '@gugu/edition-api/hooks/useLongPress'
import { Mail } from '@gugu/edition-api/lib/icons'
import { formatCredits } from '@gugu/edition-api/lib/billing/spendingPowerCopy'
import { readDepartmentDisplay } from '../domain/departmentMemberships'
import type { ActiveSeat, RosterSeat } from '../domain/organization'
import type { TeamMemberUsage } from '../domain/types'
import { teamRoleLabel } from './copy'
import { TeamCheckbox } from './TeamPrimitives'
import { CAP_LIMIT, MemberUsage, usePhoneAgentWords, useSeatProgress } from './TeamRosterParts'
import type { RosterRowActions, RosterSurfaceProps } from './TeamRoster'

/** A person in the phone's roster. Holding one starts picking several; from then on a tap picks, until the last one is let go. */
export function TeamPhoneRosterRow(props: RosterRowActions & { row: ActiveSeat }) {
  const { t } = useTranslation('team'), { row, view, selection, drawer } = props
  const { admin, nodes, canSelect, context } = view, words = usePhoneAgentWords()
  const picking = selection.selectCount > 0, picked = selection.all !== null || selection.selected.has(row.id)
  const longPress = useLongPress(() => { if (!picking) selection.select([row], true) })
  const placed = view.tree && readDepartmentDisplay(row, nodes), where = placed && (placed.map(item => item.name).join(t('nameSeparator')) || t('unassignedDepartment'))
  const open = (line: HTMLTableRowElement) => { if (picking) selection.select([row], !picked); else drawer.show(line, row.id) }
  return <tr className="gg-team-member gg-team-phone-person" data-person="" data-picked={picked || undefined} tabIndex={0} {...longPress}
    onClick={event => { if (!(event.target as HTMLElement).closest('button')) open(event.currentTarget) }}
    onKeyDown={event => { if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); open(event.currentTarget) } }}>
    {picking && <td><TeamCheckbox checked={picked} disabled={!canSelect} label={t('selectMember', { name: row.name })} onChange={checked => selection.select([row], checked)} /></td>}
    <td className="gg-team-phone-who"><Avatar name={row.name} avatarUrl={row.avatar} seed={row.identity_id} isAgent={false} size="md" /><div>
      <div><strong>{row.name}{row.id === context.member_id && t('selfMarker')}</strong>
        {row.role !== 'member' && <span className="gg-team-role" data-role={row.role}>{teamRoleLabel(row.role, t, true)}</span>}</div>
      <PhoneMembership department={where} agents={words(row.agents)} />
    </div></td>
    {admin && <td><PhoneUsage row={row} view={view} /></td>}
  </tr>
}

// Keep the separator attached to the last visible glyph. A clipped flex item leaves part of a glyph's width before it.
function PhoneMembership({ department, agents }: { department?: string; agents: string }) {
  const { t } = useTranslation('team'), label = useRef<HTMLElement>(null)
  const [shown, setShown] = useState(department)
  const suffix = department ? t('listSeparator') + agents : agents
  useLayoutEffect(() => {
    const node = label.current!
    if (!department) { setShown(undefined); return }
    const canvas = document.createElement('canvas').getContext('2d')!
    const fit = () => {
      canvas.font = getComputedStyle(node).font
      const width = node.clientWidth
      if (canvas.measureText(department + suffix).width <= width) { setShown(department); return }
      const glyphs = Array.from(new Intl.Segmenter().segment(department), part => part.segment)
      let low = 0, high = glyphs.length
      while (low < high) {
        const n = Math.ceil((low + high) / 2)
        if (canvas.measureText(glyphs.slice(0, n).join('') + '…' + suffix).width <= width) low = n
        else high = n - 1
      }
      setShown(glyphs.slice(0, low).join('').trimEnd() + '…')
    }
    const observer = new ResizeObserver(fit)
    fit(); observer.observe(node)
    return () => observer.disconnect()
  }, [department, suffix])
  return <small ref={label} title={department} aria-label={(department ?? '') + suffix}>{shown}{suffix}</small>
}

function PhoneUsage({ row, view }: { row: ActiveSeat } & Pick<RosterSurfaceProps, 'view'>) {
  const { t } = useTranslation('team'), usage: TeamMemberUsage | undefined = view.memberUsage(row)
  if (!usage) return view.usageReading.state === 'unknown' ? <Unknown className="h-4 w-16" /> : '—'
  if (usage.cap_credits === null) return <span className="gg-team-member-usage"><span>{t('monthUsage', { used: formatCredits(usage.used_credits) })}</span></span>
  return <MemberUsage member={{ ...usage, name: row.name }} />
}

/** Someone invited or disabled: who, and where that stands. Their commands stay on the row's menu. */
export function TeamPhoneSeatCells({ row }: { row: Exclude<RosterSeat, ActiveSeat> }) {
  const { state, detail } = useSeatProgress()(row), disabled = row.state === 'disabled'
  return <td className="gg-team-phone-who">
    {disabled ? <Avatar name={row.name} avatarUrl={row.avatar} seed={row.identity_id ?? row.id} isAgent={false} size="md" /> : <span className="gg-team-mail-icon"><Mail size={18} /></span>}
    <div><div><strong>{disabled ? row.name : row.email}</strong></div><small>{detail ?? state}</small></div>
  </td>
}

/** What the picked people can be given at once. */
export function TeamPhoneSelectionBar({ view, selection, dialogs }: RosterSurfaceProps) {
  const { t } = useTranslation('team'), { selected, selectCount, clear } = selection
  if (selectCount === 0) return null
  return <div className="gg-team-phone-selection" role="group" aria-label={t('memberActions')}>
    <strong>{t('selectedCount', { count: selectCount })}</strong>
    {selectCount > CAP_LIMIT ? <span>{t('bulkTooMany')}</span>
      : <Button variant="ghost" disabled={!view.canSelect} onClick={() => dialogs.setEditing([...selected.values()])}>{t('setCapShort')}</Button>}
    <Button variant="ghost" aria-label={t('clearSelection')} onClick={clear}>{t('cancel')}</Button>
  </div>
}
