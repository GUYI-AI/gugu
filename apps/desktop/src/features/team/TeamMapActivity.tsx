import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import { SearchField } from '@/components/ui/SearchField'
import { teamMapLabels } from './teamMapLabels'
import type { MapDirectory } from './TeamMapTree'
import type { useTeamAgentDirectory } from './useTeamAgentDirectory'

interface ActivityProps {
  directory: MapDirectory
  activity: ReturnType<typeof useTeamAgentDirectory>['activity']
  groupId: string | null
  agentId: string | null
  onGroup: (groupId: string | null) => void
  onAll: () => void
}

export function TeamMapActivity({ directory, activity, groupId, agentId, onGroup, onAll }: ActivityProps) {
  const { t, i18n } = useTranslation('teamMap')
  const agents = useMemo(() => new Map(directory.members.flatMap(member => member.agents.map(agent => [agent.id, agent] as const))), [directory.members])
  const agentLabels = useMemo(() => teamMapLabels([...agents.values()], t('unnamedAgent')), [agents, t])
  const agent = agentId ? agents.get(agentId) : null
  const groups = useMemo(() => {
    if (!agentId) return directory.groups
    const linked = new Set(agent?.groupIds)
    return directory.groups.filter(item => linked.has(item.id))
  }, [agentId, agent, directory.groups])
  const group = groups.find(item => item.id === groupId)
  const time = useMemo(() => new Intl.DateTimeFormat(i18n.resolvedLanguage, { dateStyle: 'medium', timeStyle: 'short' }), [i18n.resolvedLanguage])
  const events = activity.events.filter(event => agents.has(event.agentId) && (!agentId || agentId === event.agentId))
  return <div className="gg-team-map-activity">
    <p className="gg-team-map-note">{t('activityScope')}</p>
    {agentId && <div className="gg-team-map-filter"><span>{agent ? t('forAgent', { name: agentLabels.get(agent.id) }) : t('agentGone')}</span>
      <Button size="sm" variant="ghost" onClick={onAll}>{t('allAgents')}</Button></div>}
    {groups.length === 0 ? <p role="status">{t('noGroups')}</p> : <>
      <GroupPicker key={agentId ?? ''} groups={groups} chosen={group} onGroup={onGroup} />
      {group && activity.state === 'ready' && <RefreshActivity key={JSON.stringify([groupId, agentId])} refresh={activity.retry} />}
      {!group || activity.state === 'unselected' ? <p className="gg-team-map-note" role="status">{t('chooseHint')}</p>
        : activity.state === 'loading' ? <p role="status">{t('loading')}</p>
        : activity.state === 'error' ? <div role="alert">{t('failed')} <Button size="sm" onClick={activity.retry}>{t('retry')}</Button></div>
        : events.length === 0 ? <p role="status">{t('noEvents')}</p>
        : <ol className="gg-team-map-events">{events.map(event => <li key={event.id}>
          <span><strong>{agentLabels.get(event.agentId)}</strong>
            <small>{event.kind === 'agent-active' ? t('activeEvent') : t('taskEvent')}{event.kind === 'task-update' && event.taskStatus && ' · ' + t(`status_${event.taskStatus}`)}</small>
          </span>
          <time dateTime={event.at}>{time.format(new Date(event.at))}</time>
        </li>)}</ol>}
    </>}
  </div>
}

function RefreshActivity({ refresh }: { refresh: () => Promise<void> }) {
  const { t } = useTranslation('teamMap')
  const [busy, setBusy] = useState(false)
  return <Button className="justify-self-start" size="sm" variant="ghost" disabled={busy} aria-busy={busy} onClick={async () => {
    setBusy(true)
    try { await refresh() } finally { setBusy(false) }
  }}>{t(busy ? 'loading' : 'refresh')}</Button>
}

const GROUP_BATCH = 50

/** Account-wide group counts can be much larger than a member page. Never create an option for every group. */
function GroupPicker({ groups, chosen, onGroup }: {
  groups: MapDirectory['groups']; chosen: MapDirectory['groups'][number] | undefined; onGroup: (id: string | null) => void
}) {
  const { t } = useTranslation('teamMap')
  const labels = useMemo(() => teamMapLabels(groups, t('unnamed')), [groups, t])
  const [query, setQuery] = useState(''), [page, setPage] = useState(0)
  const matches = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase()
    return needle ? groups.filter(group => labels.get(group.id)?.toLocaleLowerCase().includes(needle)) : groups
  }, [query, groups, labels])
  const pages = Math.max(1, Math.ceil(matches.length / GROUP_BATCH)), current = Math.min(page, pages - 1)
  const batch = matches.slice(current * GROUP_BATCH, (current + 1) * GROUP_BATCH)
  if (chosen && !batch.some(group => group.id === chosen.id)) batch.unshift(chosen)
  return <div className="gg-team-map-picker">
    {groups.length > GROUP_BATCH && <SearchField value={query} placeholder={t('groupSearch')} onChange={event => {
      setQuery(event.target.value); setPage(0)
    }} />}
    <label className="gg-team-map-group">{t('groupLabel')}
      <select value={chosen?.id ?? ''} onChange={event => onGroup(event.target.value || null)}>
        <option value="">{t('choose')}</option>
        {batch.map(item => <option key={item.id} value={item.id}>{labels.get(item.id)}</option>)}
      </select>
    </label>
    {matches.length === 0 && <p role="status" className="gg-team-map-note">{t('noGroupMatches')}</p>}
    {pages > 1 && <nav className="gg-team-map-pager" aria-label={t('groupLabel')}>
      <Button size="sm" variant="ghost" disabled={current === 0} onClick={() => setPage(current - 1)}>{t('prevGroups')}</Button>
      <span>{t('groupsPage', { number: current + 1, total: pages })}</span>
      <Button size="sm" variant="ghost" disabled={current + 1 >= pages} onClick={() => setPage(current + 1)}>{t('nextGroups')}</Button>
    </nav>}
  </div>
}
