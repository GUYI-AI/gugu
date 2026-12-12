import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Avatar } from '@/components/Avatar'
import { Button } from '@/components/ui/Button'
import { useReplica, refreshFailure, type Reading } from '@/lib/replica'
import { Users } from '@/lib/icons'
import { teamRoleLabel } from './copy'
import type { CurrentTeamContext } from '../../session/shared/team/types'
import { orgDepartmentPath, orgDepartments, orgInactiveAssignments, orgPeople, orgPathArgs, refreshOrgPath, refreshOrgRoot, workspaceScope, type OrgDepartment, type OrgPerson, type OrgPage } from './teamWorkspaceApi'
import { TeamDepartmentBranch } from './TeamDepartmentBranch'
import { TeamOrgEditDialog, type WorkspaceEditTarget } from './TeamOrgEditDialog'
import { WorkspacePager, WorkspacePanel, WorkspaceRead, WorkspaceRemoteSearch } from './TeamWorkspaceUi'
import { teamWorkspaceValue, useOrgAuthorityReading, useWorkspacePager, useWorkspaceSearch, workspaceErrorCode, type OrgAuthorityArgs } from './teamWorkspaceUiModels'

const rootFocusKey = Symbol('organization-root')
type EditIntent = WorkspaceEditTarget & { openedRevision: number }

export interface WorkspaceAgentFilter { unitId?: string; ownerId?: string; unassigned?: boolean; label: string }
export type WorkspaceOrganizationScope = { kind: 'directory' | 'unassigned' } | { kind: 'people'; department: OrgDepartment; revisionHint?: number }

export function TeamWorkspaceOrganization({ context, scope, setScope, showAgents, restoreFocus }: { context: CurrentTeamContext; scope: WorkspaceOrganizationScope;
  setScope: (scope: WorkspaceOrganizationScope) => void; showAgents: (scope: WorkspaceAgentFilter) => void; restoreFocus: boolean }) {
  const { t } = useTranslation('teamWorkspace')
  const [edit, setEdit] = useState<EditIntent | null>(null), [saved, setSaved] = useState(false)
  const [mutationCount, countMutation] = useState(0)
  const resetScope = String(mutationCount)
  const { current, requested, selected, path, orgVersion, revisionHint, revisionUnavailable } = useWorkspaceLocation(context, scope)
  const focusDestination = requested ? selected?.id : rootFocusKey
  const { heading: departmentHeading, request: requestFocus } = useDepartmentFocus(restoreFocus ? current : null, focusDestination, saved)
  const admin = context.role !== 'member'
  const canEdit = orgVersion !== undefined && admin
  const unitReady = !requested || !!selected
  const scopeLabel = selected?.name ?? t(organizationScopeLabel(scope))

  function open(department: OrgDepartment, revisionHint: number | undefined, focusDetails: boolean) {
    requestFocus(focusDetails ? department.id : null, true)
    setScope({ kind: 'people', department, revisionHint })
    setSaved(false)
  }
  const showRoot = (kind: 'directory' | 'unassigned') => { setScope({ kind }); setSaved(false) }
  function beginEdit(target: WorkspaceEditTarget) {
    if (orgVersion !== undefined && admin) setEdit({ ...target, openedRevision: orgVersion })
  }
  function onEditSaved(intent: EditIntent) {
    const archived = intent.action === 'archive'
    if (archived) showRoot('directory')
    requestFocus(archived ? rootFocusKey : current ?? rootFocusKey)
    setSaved(true)
    setEdit(null)
    countMutation(count => count + 1)
    const placementChanged = intent.action === 'assign' || intent.action === 'unassign'
    const nextScope = archived ? { kind: 'directory' } as const : scope
    void refreshOrganizationLocation(context, nextScope, placementChanged)
  }
  useEffect(() => {
    if (workspaceErrorCode(refreshFailure(path)) === 'workspace_unit_unavailable') {
      requestFocus(null)
      setScope({ kind: 'directory' })
      setEdit(null)
    }
  }, [path, setScope, requestFocus])

  return <div className="gg-team-workspace-panes">
    <WorkspacePanel title={t('departments')} detail={t('origin')} actions={canEdit &&
      <Button size="sm" onClick={() => beginEdit({ action: 'create', parent: current ?? undefined, label: selected?.name })}>
        {t(selected ? 'addChild' : 'create')}
      </Button>}>
      <TeamDepartmentBranch context={context} requested={requested} revisionHint={revisionHint}
        selected={selected} revision={orgVersion} path={path} resetScope={resetScope} onChoose={open} onRoot={showRoot} scope={scope.kind} />
    </WorkspacePanel>
    <WorkspacePanel headingRef={departmentHeading} focusTitle={restoreFocus && !requested} title={scopeLabel}
      detail={orgVersion === undefined ? undefined : t('revision', { version: orgVersion })} actions={unitReady && <>
        <Button size="sm" variant="secondary" onClick={() => showAgents({ label: scopeLabel, unitId: current ?? undefined, unassigned: scope.kind === 'unassigned' })}>{t('viewAgents')}</Button>
        {selected && canEdit && <DepartmentCommands department={selected} onEdit={beginEdit} />}
      </>}>
      {saved && <p role="status">{t('saved')}</p>}
      {unitReady ? <WorkspaceOrganizationPeople key={JSON.stringify([scope.kind, current])} context={context} scope={scope} canEdit={canEdit} resetScope={resetScope}
        revision={selected ? orgVersion : undefined} onAgent={person => showAgents({ label: person.name, ownerId: person.id })} onEdit={beginEdit} /> :
        <WorkspaceRead reading={path}>{() => null}</WorkspaceRead>}
    </WorkspacePanel>
    {edit && <TeamOrgEditDialog key={edit.action + (edit.target ?? '')} context={context} edit={edit}
      openedRevision={edit.openedRevision} revision={orgVersion} revisionUnavailable={revisionUnavailable} onClose={() => setEdit(null)}
      onRetryRevision={() => { void refreshOrganizationLocation(context, scope) }} onSaved={() => onEditSaved(edit)} />}
  </div>
}

function refreshOrganizationLocation(context: CurrentTeamContext, scope: WorkspaceOrganizationScope, placementChanged = false) {
  return scope.kind === 'people' ? refreshOrgPath(context, scope.department.id) : refreshOrgRoot(context, scope.kind, placementChanged)
}

type DepartmentFocusTarget = string | symbol
function useDepartmentFocus(initial: string | null, destination: DepartmentFocusTarget | undefined, saved: boolean) {
  const heading = useRef<HTMLHeadingElement>(null)
  const pending = useRef<DepartmentFocusTarget | null>(initial)
  const current = useRef(destination)
  current.current = destination
  const request = useCallback((target: DepartmentFocusTarget | null, immediate = false) => {
    if (immediate && target && target === current.current) {
      pending.current = null
      heading.current?.focus()
    } else pending.current = target
  }, [])
  useLayoutEffect(() => {
    if (!destination || pending.current !== destination) return
    pending.current = null
    heading.current?.focus()
  }, [destination, saved])
  return { heading, request }
}

function organizationScopeLabel(scope: WorkspaceOrganizationScope) {
  if (scope.kind === 'people') return 'departmentDetails'
  return scope.kind === 'unassigned' ? 'unassigned' : 'directory'
}

function useWorkspaceLocation(context: CurrentTeamContext, scope: WorkspaceOrganizationScope) {
  const peopleScope = scope.kind === 'people' ? scope : null
  const requested = peopleScope?.department ?? null
  const current = requested?.id ?? null
  const pathArgs = useMemo(() => current ? orgPathArgs(context, current) : null, [context, current])
  const rootArgs = useMemo<OrgAuthorityArgs | null>(() =>
    current ? null : [...workspaceScope(context), 'units', null, '', null, null], [context, current])
  const path = useOrgAuthorityReading(orgDepartmentPath, pathArgs)
  const root = useOrgAuthorityReading(orgDepartments, rootArgs)
  const value = teamWorkspaceValue(path)
  const canonical = value?.rows.at(-1)
  const selected = canonical?.id === current && value?.revision !== undefined ? canonical : undefined
  const revisionUnavailable = !!refreshFailure(current ? path : root)
  return { current, requested, selected, path, revisionHint: peopleScope?.revisionHint, revisionUnavailable,
    orgVersion: selected ? value?.revision : teamWorkspaceValue(root)?.revision }
}
function DepartmentCommands({ department, onEdit }: { department: OrgDepartment; onEdit: (edit: WorkspaceEditTarget) => void }) {
  const { t } = useTranslation('teamWorkspace')
  return (['rename', 'move', 'archive'] as const).map(action => <Button key={action} size="sm" variant="ghost" onClick={() =>
    onEdit({ action, target: department.id, label: department.name, originalParent: department.parent_id })}>{t(action)}</Button>)
}

function InactiveAssignments({ context, unit, onEdit, resetScope, revision }: {
  context: CurrentTeamContext; unit: OrgDepartment; onEdit: (edit: WorkspaceEditTarget) => void; resetScope: string; revision?: number
}) {
  const { t } = useTranslation('teamWorkspace'), { t: team } = useTranslation('team')
  const pager = useWorkspacePager(JSON.stringify([resetScope, revision]))
  const reading = useReplica(orgInactiveAssignments, [...workspaceScope(context), 'inactive_assignments', unit.id, '',
    revision ?? pager.expectedRevision, pager.cursor])
  return <>
    <WorkspaceRead reading={reading} empty={t('noInactiveAssignments')} reset={scopeReread(reading, pager, context, unit.id)}>
      {page => <ul className="gg-team-workspace-list">{page.rows.map(row => <li key={row.id}>
        <span className="gg-team-workspace-label"><strong>{row.name || t('systemLabel')}</strong>
          <small>{row.state === 'provisioning' ? t('inactiveAssignment') : team(row.state)}</small></span>
        <Button size="sm" variant="ghost" onClick={() => onEdit({ action: 'unassign', target: row.id, label: row.name || t('systemLabel') })}>{t('unassign')}</Button>
      </li>)}</ul>}
    </WorkspaceRead>
    <WorkspacePager pager={pager} value={teamWorkspaceValue(reading)} />
  </>
}

function WorkspaceOrganizationPeople({ context, scope, canEdit, onEdit, onAgent, resetScope, revision }: {
  context: CurrentTeamContext; scope: WorkspaceOrganizationScope; canEdit: boolean; resetScope: string; revision?: number;
  onEdit: (edit: WorkspaceEditTarget) => void; onAgent: (person: OrgPerson) => void
}) {
  const { t } = useTranslation('teamWorkspace')
  const [inactive, setInactive] = useState(false)
  const dept = scope.kind === 'people' ? scope.department : null
  const canInspect = dept && canEdit
  return <>
    {canInspect && <Button size="sm" className="self-start" variant="ghost" aria-pressed={inactive}
      onClick={() => setInactive(value => !value)}>{t('inactiveAssignments')}</Button>}
    {inactive && canInspect ? <InactiveAssignments context={context} unit={dept} onEdit={onEdit} resetScope={resetScope} revision={revision} /> :
      <DepartmentPeople context={context} scope={scope} onAgent={onAgent} onEdit={canEdit ? onEdit : undefined} resetScope={resetScope} revision={revision} />}
  </>
}

function DepartmentPeople({ context, scope, onAgent, onEdit, resetScope, revision }: {
  context: CurrentTeamContext; scope: WorkspaceOrganizationScope; onAgent: (person: OrgPerson) => void; onEdit?: (edit: WorkspaceEditTarget) => void; resetScope: string; revision?: number
}) {
  const { t } = useTranslation('teamWorkspace')
  const query = useWorkspaceSearch(), { search } = query
  return <>
    <WorkspaceRemoteSearch state={query} placeholder={t('memberSearch')} />
    <PeopleResults key={search} context={context} scope={scope} search={search} onAgent={onAgent} onEdit={onEdit} resetScope={resetScope} revision={revision} />
  </>
}

function PeopleResults({ context, scope, search, onAgent, onEdit, resetScope, revision }: {
  context: CurrentTeamContext; scope: WorkspaceOrganizationScope; search: string; onAgent: (person: OrgPerson) => void; onEdit?: (edit: WorkspaceEditTarget) => void; resetScope: string; revision?: number
}) {
  const { t } = useTranslation('teamWorkspace'), { t: team } = useTranslation('team')
  const pager = useWorkspacePager(JSON.stringify([resetScope, revision]))
  const unitId = scope.kind === 'people' ? scope.department.id : null
  const reading = useReplica(orgPeople, [...workspaceScope(context), scope.kind, unitId, search, revision ?? pager.expectedRevision, pager.cursor])
  return <>
    <WorkspaceRead reading={reading} empty={t('emptyPeople')} reset={scopeReread(reading, pager, context, unitId)}>
      {page => <ul className="gg-team-workspace-list">{page.rows.map(person => <li key={person.id}>
        <div className="gg-team-workspace-person"><Avatar size="sm" seed={person.identity_id} avatarUrl={person.avatar} name={person.name} isAgent={false} />
          <span className="gg-team-workspace-label"><strong>{person.name}</strong>
            <small>{teamRoleLabel(person.role, team)}{person.gugu_number !== null && ' · ' + person.gugu_number}</small></span>
        </div>
        <div className="gg-team-workspace-actions">
          <Button size="sm" variant="ghost" onClick={() => onAgent(person)}><Users aria-hidden="true" size={14} />{t('viewAgents')}</Button>
          {onEdit && <Button size="sm" variant="ghost" onClick={() => onEdit({ action: 'assign', target: person.id, label: person.name, originalParent: person.unit_id })}>{t('assign')}</Button>}
          {onEdit && person.unit_id && <Button size="sm" variant="ghost" onClick={() => onEdit({ action: 'unassign', target: person.id, label: person.name })}>{t('unassign')}</Button>}
        </div>
      </li>)}</ul>}
    </WorkspaceRead>
    <WorkspacePager pager={pager} value={teamWorkspaceValue(reading)} />
  </>
}

function scopeReread<T>(reading: Reading<OrgPage<T>>, pager: ReturnType<typeof useWorkspacePager>, context: CurrentTeamContext, unitId: string | null) {
  const code = workspaceErrorCode(refreshFailure(reading))
  if (unitId && (code === 'version_conflict' || code === 'invalid_cursor')) {
    return () => { void refreshOrgPath(context, unitId); pager.reset() }
  }
  return pager.page > 1 ? pager.reset : undefined
}
