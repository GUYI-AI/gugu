import { useId, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Avatar } from '@/components/Avatar'
import { Button } from '@/components/ui/Button'
import { ChevronRight } from '@/lib/icons'
import { teamMapLabels } from './teamMapLabels'
import { teamRoleLabel } from './copy'
import type { TeamAgentDirectory } from './teamAgentDirectory'

export type MapDirectory = TeamAgentDirectory
export type MapMember = MapDirectory['members'][number]
export type MapAgent = MapMember['agents'][number]
const AGENT_BATCH = 20

/** A single expanded owner keeps large trees navigable; children are not mounted while the branch is closed. */
export function TeamMapTree({ name, members, onAgent }: { name: string; members: MapDirectory['members']; onAgent: (agent: MapAgent) => void }) {
  const { t } = useTranslation('teamMap'), { t: team } = useTranslation('team')
  const [expanded, setExpanded] = useState<string | null>(null)
  const [limit, setLimit] = useState(AGENT_BATCH)
  const treeId = useId()
  const memberLabels = useMemo(() => teamMapLabels(members, t('unnamedMember')), [members, t])
  const expandedAgents = members.find(member => member.id === expanded)?.agents
  const agentLabels = useMemo(() => teamMapLabels(expandedAgents ?? [], t('unnamedAgent')), [expandedAgents, t])
  return <div className="gg-team-map-tree">
    <h3 className="gg-team-map-root">{name}</h3>
    <ul className="gg-team-map-branches">
      {members.map(member => {
        const open = expanded === member.id
        const branchId = treeId + member.id
        return <li key={member.id}>
          <Button variant="ghost" className="gg-team-map-row" aria-expanded={open} aria-controls={open ? branchId : undefined}
            onClick={() => { setExpanded(open ? null : member.id); setLimit(AGENT_BATCH) }}>
            <Avatar size="sm" name={member.name} seed={member.id} avatarUrl={member.avatar} isAgent={false} />
            <span className="gg-team-map-identity"><strong>{memberLabels.get(member.id)}</strong><small>{teamRoleLabel(member.role, team)}</small></span>
            <small>{t('agentCount', { count: member.agents.length })}</small>
            <ChevronRight aria-hidden="true" size={14} className={open ? 'rotate-90' : undefined} />
          </Button>
          {open && <div className="gg-team-map-children" id={branchId}>
            {member.agents.length === 0 ? <p className="gg-team-map-note">{t('noAgents')}</p> : <>
              <ul>{member.agents.slice(0, limit).map(agent => <li key={agent.id}>
                <Button variant="ghost" className="gg-team-map-row" aria-label={t('openAgent', { name: agentLabels.get(agent.id) })} onClick={() => onAgent(agent)}>
                  <Avatar size="sm" name={agent.name} seed={agent.id} avatarUrl={agent.avatar} isAgent />
                  <span className="gg-team-map-identity"><strong>{agentLabels.get(agent.id)}</strong></span>
                  <small>{t('groupCount', { count: agent.groupIds.length })}</small><ChevronRight aria-hidden="true" size={14} />
                </Button>
              </li>)}</ul>
              {member.agents.length > limit && <Button size="sm" variant="ghost" onClick={() => setLimit(n => n + AGENT_BATCH)}>{t('moreAgents')}</Button>}
            </>}
          </div>}
        </li>
      })}
    </ul>
  </div>
}
