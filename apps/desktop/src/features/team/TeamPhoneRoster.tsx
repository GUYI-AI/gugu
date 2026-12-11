import { useTranslation } from 'react-i18next'
import { Avatar } from '@/components/Avatar'
import { Button } from '@/components/ui/Button'
import { Unknown } from '@/components/ui/Unknown'
import { useLongPress } from '@/hooks/useLongPress'
import { Mail } from '@/lib/icons'
import { formatCredits } from '@/lib/billing/spendingPowerCopy'
import { readDepartmentDisplay } from '../../session/shared/team/departmentMemberships'
import type { ActiveSeat, DisclosedAgents, RosterSeat } from '../../session/shared/team/organization'
import type { TeamMemberUsage } from '../../session/shared/team/types'
import { teamRoleLabel } from './copy'
import { TeamCheckbox } from './TeamPrimitives'
import { CAP_LIMIT, MemberUsage, useSeatProgress } from './TeamRosterParts'
import type { RosterRowActions, RosterSurfaceProps } from './TeamRoster'

/** How many agents someone has in a line of words; only the rough size when they keep them private. */
export function usePhoneAgentWords() {
  const { t, i18n } = useTranslation('team')
  return (agents: DisclosedAgents) => typeof agents === 'string' ? t('agentSize', { size: t(`agentBucket_${agents}`) })
    : t('agentCount', { number: new Intl.NumberFormat(i18n.resolvedLanguage).format(agents.agent_count) })
}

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
        {row.role !== 'member' && <span className="gg-team-role" data-role={row.role}>{teamRoleLabel(row.role, t)}</span>}</div>
      <small>{where && where + t('listSeparator')}{words(row.agents)}</small>
    </div></td>
    {admin && <td><PhoneUsage row={row} view={view} /></td>}
  </tr>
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
