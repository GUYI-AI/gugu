import { useDeferredValue, useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import { RefreshFailed } from '@/components/ui/RefreshFailed'
import { SearchField } from '@/components/ui/SearchField'
import { SegmentedTabs } from '@/components/ui/SegmentedTabs'
import { useReplica } from '@/lib/replica'
import { teamDirectoryPage } from './replicas'
import { TeamReadingState } from './TeamPrimitives'
import { TeamMapTree, type MapAgent } from './TeamMapTree'
import { TeamMapActivity } from './TeamMapActivity'
import type { CurrentTeamContext, TeamDirectoryMember } from './types'
import { teamMapSelectionVisible } from './teamAgentDirectory'
import { useTeamAgentDirectory } from './useTeamAgentDirectory'
import './teamMap.css'

type Tab = 'members' | 'activity'

/** Page/search changes discard selection before the next roster or room can paint; no fans of per-agent reads. */
export function TeamMapPanel({ context }: { context: CurrentTeamContext }) {
  const { t } = useTranslation('teamMap')
  const [query, setQuery] = useState('')
  const search = useDeferredValue(query.trim())
  return <>
    <p className="gg-team-map-note">{t('scope')}</p>
    <SearchField value={query} placeholder={t('search')} clearLabel={t('clear')} onClear={() => setQuery('')} onChange={e => setQuery(e.target.value)} />
    {search !== query.trim() ? <p role="status">{t('loading')}</p> : <MapResults key={search} context={context} search={search} />}
  </>
}

function MapResults({ context, search }: { context: CurrentTeamContext; search: string }) {
  const { t } = useTranslation('teamMap')
  const [cursors, setCursors] = useState<(string | null)[]>([null])
  const cursor = cursors[cursors.length - 1] ?? null
  const reading = useReplica(teamDirectoryPage, [context.team_id, context.membership_revision, context.role, search, cursor])
  // A retained value with a failed directory refresh is NOT permission evidence. Don't project its old members.
  const page = reading.state === 'value' && !reading.error && !reading.previous ? reading.value : null
  return <>
    {reading.state !== 'value' ? <TeamReadingState reading={reading} /> : reading.error ? <RefreshFailed reading={reading} />
      : !page ? <p role="status">{t('loading')}</p>
      : !page.members.length ? <p role="status">{t(cursor ? 'emptyPage' : search ? 'noResults' : 'noMembers')}</p>
      : <MapPage key={JSON.stringify([search, cursor])} teamName={context.team_name} members={page.members} />}
    {(cursors.length > 1 || page?.next_cursor) && <nav className="gg-team-map-pager" aria-label={t('title')}>
      <Button size="sm" variant="ghost" disabled={cursors.length === 1} onClick={() => setCursors(prev => prev.slice(0, -1))}>{t('prev')}</Button>
      <span>{t('page', { number: cursors.length })}</span>
      <Button size="sm" disabled={!page?.next_cursor || cursors.includes(page.next_cursor)} onClick={() => {
        const next = page?.next_cursor
        if (next) setCursors(prev => prev.includes(next) ? prev : [...prev, next])
      }}>{t('next')}</Button>
    </nav>}
  </>
}

function MapPage({ teamName, members }: { teamName: string; members: readonly TeamDirectoryMember[] }) {
  const { t } = useTranslation('teamMap')
  const panel = useId(), panelRef = useRef<HTMLDivElement>(null), focusAfterDrill = useRef(false)
  const [tab, setTab] = useState<Tab>('members')
  const [selection, select] = useState<{ groupId: string | null; agentId: string | null }>({ groupId: null, agentId: null })
  const [visibilityNotice, setVisibilityNotice] = useState(false)
  const { directory, activity, directoryState, retryDirectory } = useTeamAgentDirectory(members, tab === 'activity' ? selection.groupId : null, tab === 'activity' ? selection.agentId : null)
  useEffect(() => {
    if (directoryState !== 'ready' || (!selection.groupId && !selection.agentId)) return
    if (!activity.membershipLost && teamMapSelectionVisible(directory, selection.groupId, selection.agentId)) return
    // Forget a revoked edge, even if it comes back later. A transient read failure alone doesn't clear the picker.
    select({ groupId: null, agentId: null })
    setVisibilityNotice(true)
  }, [directoryState, directory, selection, activity.membershipLost])
  useEffect(() => {
    if (tab !== 'activity' || !focusAfterDrill.current || !panelRef.current) return
    focusAfterDrill.current = false
    const target = panelRef.current.querySelector('select') ?? panelRef.current
    target.focus()
  }, [tab, directoryState])
  function changeTab(next: Tab) {
    if (next === 'members' && tab !== next) {
      select({ groupId: null, agentId: null })
      setVisibilityNotice(false)
    }
    setTab(next)
  }
  function pickAgent(agent: MapAgent) {
    focusAfterDrill.current = true
    setVisibilityNotice(false)
    select({ agentId: agent.id, groupId: agent.groupIds.length === 1 ? agent.groupIds[0]! : null })
    setTab('activity')
  }
  if (directoryState === 'loading') return <p role="status">{t('loading')}</p>
  if (directoryState === 'error') return <div role="alert">{t('groupsFailed')} <Button size="sm" onClick={retryDirectory}>{t('retry')}</Button></div>
  return <>
    <SegmentedTabs<Tab> ariaLabel={t('title')} value={tab} onChange={changeTab} items={(['members', 'activity'] as const).map(value => ({ value, label: t(value), panelId: panel }))} />
    {visibilityNotice && <p role="status" className="gg-team-map-note">{t('visibilityChanged')}</p>}
    <div id={panel} ref={panelRef} tabIndex={-1} role="tabpanel" aria-label={t(tab)}>
      {tab === 'members' ? <TeamMapTree name={teamName} members={directory.members} onAgent={pickAgent} />
        : <TeamMapActivity directory={directory} activity={activity} groupId={selection.groupId} agentId={selection.agentId}
            onGroup={groupId => { setVisibilityNotice(false); select(s => ({ ...s, groupId })) }} onAll={() => select(s => ({ ...s, agentId: null }))} />}
    </div>
  </>
}
