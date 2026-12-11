import { useDeferredValue, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Avatar } from '@/components/Avatar'
import { Button } from '@/components/ui/Button'
import { DropdownMenu } from '@/components/ui/Menu'
import { RefreshFailed } from '@/components/ui/RefreshFailed'
import { SearchField } from '@/components/ui/SearchField'
import { Switch } from '@/components/ui/Switch'
import { ChevronDown } from '@/lib/icons'
import { notify } from '@/lib/notices'
import { refreshTag, useReplica, valueOf } from '@/lib/replica'
import { TeamApiError } from '../../session/shared/team/errors'
import { readDepartmentDisplay } from '../../session/shared/team/departmentMemberships'
import type { ActiveSeat, DepartmentSettings, DepartmentTree } from '../../session/shared/team/organization'
import type { CurrentTeamContext } from '../../session/shared/team/types'
import { useTeamApi, useTeamSession } from './context'
import { teamErrorCopy } from './copy'
import { useTeamCommandKey } from './operations'
import { TEAM, teamDepartments, teamRosterPage } from './replicas'
import { TeamDialog, TeamReadingState } from './TeamPrimitives'
import { RosterPager } from './TeamRosterParts'

const LIST_PAGE = 6
/** People in more than one department, `size` at a time. */
function useMultipleDepartmentMembers(context: CurrentTeamContext, query: string, page: number, size: number) {
  return useReplica(teamRosterPage, [context.team_id, context.membership_revision,
    { tab: 'active', filter: query ? { query } : {}, page, pageSize: size, viewer: context.role, multipleDepartments: true }])
}

export function TeamInformation({ openMember }: { openMember: (member: ActiveSeat) => void }) {
  const { t, i18n } = useTranslation('team'), context = useTeamSession().context!
  const reading = useReplica(teamDepartments, [context.team_id, context.membership_revision]), tree = valueOf(reading)
  if (!tree) return <TeamReadingState reading={reading} />
  return <div className="gg-team-information">
    <RefreshFailed reading={reading} />
    <section><h3>{t('teamProfile')}</h3>
      <div className="gg-team-info-profile"><span className="gg-team-head-mark" aria-hidden="true">{Array.from(context.team_name.trim())[0]?.toUpperCase()}</span>
        <div><strong>{context.team_name}</strong><small>{t('teamHeadCount', { number: new Intl.NumberFormat(i18n.resolvedLanguage).format(tree.memberCount) })}</small></div>
      </div>
    </section>
    <TeamRules context={context} tree={tree} openMember={openMember} />
  </div>
}

function TeamRules({ context, tree, openMember }: { context: CurrentTeamContext; tree: DepartmentTree; openMember: (member: ActiveSeat) => void }) {
  const { t } = useTranslation('team'), api = useTeamApi(), key = useTeamCommandKey()
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [list, setList] = useState<'turn-off' | 'view' | null>(null)
  const { settings } = tree, editable = context.role === 'superadmin'
  async function change(next: Partial<DepartmentSettings>, done: string) {
    if (busy) return
    setBusy(true); setError('')
    try {
      const result = await api.setDepartmentSettings(next, tree.organization_revision, key([tree.organization_revision, next]))
      if (result.team_id !== context.team_id) throw new TeamApiError('team_identity_required')
      setList(null)
      notify({ title: done, tier: 'success' })
      await refreshTag(TEAM)
    } catch (cause) {
      setError(teamErrorCopy(cause, t))
      if (cause instanceof TeamApiError && cause.code === 'version_conflict') await refreshTag(TEAM)
    } finally { setBusy(false) }
  }
  const root = settings.admins_create_root_units ? 'admins' : 'superadmin'
  return <section><h3>{t('teamRules')}</h3>
    <div className="gg-team-value-row"><span>{t('departmentRootAccess')}</span>
      {editable ? <DropdownMenu.Root>
        <DropdownMenu.Trigger render={<Button size="sm" variant="secondary" disabled={busy}>{t(`departmentRoot_${root}`)}<ChevronDown size={14} /></Button>} />
        <DropdownMenu.Content align="end"><DropdownMenu.RadioGroup value={root} onValueChange={value => {
          if (value !== root) void change({ admins_create_root_units: value === 'admins' }, t(`departmentRootSaved_${value as typeof root}`))
        }}>
          {(['superadmin', 'admins'] as const).map(value => <DropdownMenu.RadioItem key={value} value={value}>{t(`departmentRoot_${value}`)}</DropdownMenu.RadioItem>)}
        </DropdownMenu.RadioGroup></DropdownMenu.Content>
      </DropdownMenu.Root> : <span>{t(`departmentRoot_${root}`)}</span>}
    </div>
    <div className="gg-team-value-row">
      <div><span>{t('departmentMultipleAllowed')}</span>{!settings.allow_multiple_units && <OutstandingMembers context={context} view={() => { setError(''); setList('view') }} />}</div>
      {editable ? <Switch checked={settings.allow_multiple_units} disabled={busy} aria-label={t('departmentMultipleAllowed')} onCheckedChange={value => {
        if (value) void change({ allow_multiple_units: true }, t('departmentMultipleTurnedOn')); else { setError(''); setList('turn-off') }
      }} /> : <span>{t(settings.allow_multiple_units ? 'departmentMultipleOn' : 'departmentMultipleOff')}</span>}
    </div>
    {error && !list && <p className="gg-team-error" role="alert">{error}</p>}
    {list && <MultipleDepartmentsDialog context={context} tree={tree} busy={busy} error={error} openMember={openMember} onClose={() => setList(null)}
      turnOff={list === 'turn-off' ? () => void change({ allow_multiple_units: false }, t('departmentMultipleTurnedOff')) : undefined} />}
  </section>
}

function OutstandingMembers({ context, view }: { context: CurrentTeamContext; view: () => void }) {
  const { t } = useTranslation('team'), reading = useMultipleDepartmentMembers(context, '', 1, LIST_PAGE), total = valueOf(reading)?.total_count
  if (!total) return <RefreshFailed reading={reading} />
  return <p>{t('departmentMultipleOutstanding', { count: total })}<Button size="sm" variant="ghost" onClick={view}>{t('departmentViewMembers')}</Button></p>
}

/** Turning the rule off leaves everyone where they are, so it first shows who is in several departments; a person opens their details. */
function MultipleDepartmentsDialog({ context, tree, busy, error, turnOff, openMember, onClose }: {
  context: CurrentTeamContext; tree: DepartmentTree; busy: boolean; error: string; turnOff?: () => void
  openMember: (member: ActiveSeat) => void; onClose: () => void
}) {
  const { t } = useTranslation('team')
  const [query, setQuery] = useState(''), [page, setPage] = useState(1), search = useDeferredValue(query.trim().normalize())
  const everyone = valueOf(useMultipleDepartmentMembers(context, '', 1, LIST_PAGE))
  const reading = useMultipleDepartmentMembers(context, search, page, LIST_PAGE), data = valueOf(reading)
  const total = everyone?.total_count
  return <TeamDialog title={turnOff ? t('departmentTurnOffTitle') : t('departmentMultipleMembers', { count: total ?? 0 })} onClose={() => { if (!busy) onClose() }}
    actions={turnOff ? <><Button disabled={busy} onClick={onClose}>{t('cancel')}</Button><Button variant="primary" disabled={busy || total === undefined} onClick={turnOff}>{t('departmentTurnOff')}</Button></>
      : <Button onClick={onClose}>{t('close')}</Button>}>
    {turnOff && total !== undefined && <p>{t(total ? 'departmentTurnOffHint' : 'departmentTurnOffHintNone', { count: total })}</p>}
    {total !== 0 && <>
      <SearchField placeholder={t('searchName')} value={query} maxLength={254} onChange={event => { setQuery(event.target.value); setPage(1) }} />
      <RefreshFailed reading={reading} />
      {!data ? <TeamReadingState reading={reading} /> : <>
        <div className="gg-team-department-people">{data.rows.map(member => member.state === 'active' && <Button key={member.id} variant="ghost" disabled={busy} onClick={() => openMember(member)}>
          <Avatar name={member.name} avatarUrl={member.avatar} seed={member.identity_id} isAgent={false} size="sm" /><strong>{member.name}</strong>
          <span>{readDepartmentDisplay(member, tree.nodes)?.map(item => item.name).join(t('nameSeparator')) ?? '—'}</span>
        </Button>)}
        {!data.rows.length && <p className="gg-team-filter-empty">{t('departmentPeopleNotFound', { query: search })}</p>}</div>
        {data.total_count > LIST_PAGE && <RosterPager page={page} size={LIST_PAGE} total={data.total_count} onPage={setPage} />}
      </>}
    </>}
    {error && <p role="alert" className="gg-team-error">{error}</p>}
  </TeamDialog>
}
