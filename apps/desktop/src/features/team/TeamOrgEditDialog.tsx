import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import { useBackLayer } from '@/components/ui/sheetStack'
import { WorkspaceRemoteSearch } from './TeamWorkspaceUi'
import { useWorkspaceSearch, workspaceErrorCode } from './teamWorkspaceUiModels'
import { Departments } from './TeamWorkspaceDepartments'
import { TeamDialog } from './TeamPrimitives'
import { mutateOrg, type OrgAction, type OrgDepartment, type OrgEdit } from './teamWorkspaceApi'
import type { CurrentTeamContext } from '../../session/shared/team/types'

export interface WorkspaceEditTarget { action: OrgAction; target?: string; parent?: string; label?: string; originalParent?: string | null }

function editError(code: string | undefined) {
  switch (code) {
    case 'version_conflict': return 'changed'
    case 'workspace_duplicate_unit_name': return 'duplicateUnit'
    case 'workspace_unit_not_empty': return 'unitNotEmpty'
    case 'workspace_cycle':
    case 'workspace_depth_limit': return 'badMove'
    case 'workspace_no_change': return 'nothingChanged'
    case 'workspace_unsupported': return 'unsupported'
    default: return 'editFailed'
  }
}
function editFields(action: OrgAction) {
  return { wantsName: action === 'create' || action === 'rename', wantsDestination: action === 'move' || action === 'assign' }
}
function editHint(action: OrgAction) {
  if (action === 'archive') return 'archiveHint'
  if (action === 'unassign') return 'unassignHint'
  return 'orgEditHint'
}
export function TeamOrgEditDialog({ context, edit, openedRevision, revision, revisionUnavailable, onClose, onSaved, onRetryRevision }: {
  context: CurrentTeamContext; edit: WorkspaceEditTarget; openedRevision: number; revision?: number
  revisionUnavailable: boolean; onClose: () => void; onSaved: () => void; onRetryRevision: () => void
}) {
  const { t } = useTranslation('teamWorkspace')
  const [name, setName] = useState(edit.action === 'rename' ? edit.label ?? '' : '')
  const [destination, setDestination] = useState<OrgDepartment | null | undefined>(undefined)
  const [saving, setSaving] = useState(false), [error, setError] = useState<string | undefined>()
  const [revisionChanged, setRevisionChanged] = useState(false)
  const request = useRef<{ stamp: string; id: string } | null>(null)
  const busy = useRef(false)
  const checking = revision === undefined
  if (!checking && revision !== openedRevision && !revisionChanged) setRevisionChanged(true)
  const conflict = error === 'version_conflict' || revisionChanged
  const writable = !checking && !conflict
  const { wantsName, wantsDestination } = editFields(edit.action)
  const canSave = !saving && writable && (!wantsName || !!name.trim()) && (!wantsDestination || destination !== undefined)

  async function save() {
    if (!canSave || busy.current) return
    busy.current = true
    setSaving(true)
    setError(undefined)
    const payload: Omit<OrgEdit, 'requestId'> = { expectedRevision: openedRevision, action: edit.action, target: edit.target,
      parentOrUnit: edit.action === 'create' ? edit.parent : destination?.id,
      name: wantsName ? name.trim() : undefined }
    const stamp = JSON.stringify(payload)
    if (request.current?.stamp !== stamp) request.current = { stamp, id: crypto.randomUUID() }
    try {
      await mutateOrg(context, { ...payload, requestId: request.current.id })
      onSaved()
    } catch (cause) {
      const code = workspaceErrorCode(cause) ?? 'unavailable'
      setError(code)
      if (code === 'version_conflict') onRetryRevision()
    } finally {
      busy.current = false
      setSaving(false)
    }
  }
  const close = () => { if (!busy.current) onClose() }
  useBackLayer(close)
  return <TeamDialog title={t(edit.action)} onClose={close} actions={<>
    <Button variant="ghost" size="sm" disabled={saving} onClick={close}>{t('cancel')}</Button>
    <Button variant={edit.action === 'archive' ? 'danger' : 'primary'} size="sm" disabled={!canSave} aria-busy={saving}
      onClick={() => { void save() }}>{t(saving ? 'saving' : 'save')}</Button></>}>
    {edit.label && <strong>{edit.label}</strong>}
    <p>{t(editHint(edit.action))}</p>
    {wantsName && <label>{t('unitName')}<input className="gg-team-workspace-input" value={name} maxLength={80} disabled={saving}
      onChange={event => setName(event.target.value)} /></label>}
    {wantsDestination && <UnitDestination context={context} edit={edit} selected={destination} onPick={setDestination} />}
    <EditRevisionStatus checking={checking} conflict={conflict} unavailable={revisionUnavailable} error={error} onRetry={onRetryRevision} />
  </TeamDialog>
}

function EditRevisionStatus({ checking, conflict, unavailable, error, onRetry }: {
  checking: boolean; conflict: boolean; unavailable: boolean; error?: string; onRetry: () => void
}) {
  const { t } = useTranslation('teamWorkspace')
  if (conflict) return <p className="gg-team-error" role="alert">{t('editRevisionChanged')}</p>
  if (checking && unavailable) return <div>
    <p className="gg-team-error" role="alert">{t('organizationRevisionUnavailable')}</p>
    <Button size="sm" variant="ghost" onClick={onRetry}>{t('retry')}</Button>
  </div>
  if (checking) return <p role="status">{t('checkingOrganization')}</p>
  return error ? <p className="gg-team-error" role="alert">{t(editError(error))}</p> : null
}

function UnitDestination({ context, edit, selected, onPick }: {
  context: CurrentTeamContext; edit: WorkspaceEditTarget; selected: OrgDepartment | null | undefined; onPick: (unit: OrgDepartment | null) => void
}) {
  const { t } = useTranslation('teamWorkspace')
  const [parents, setParents] = useState<OrgDepartment[]>([])
  const query = useWorkspaceSearch(), { search } = query
  const parent = parents.at(-1)
  const eligible = (candidate: string | null) => candidate !== edit.originalParent && !(edit.action === 'move' && candidate === edit.target)
  return <>
    <p>{selected !== undefined ? t('destination', { name: selected?.name ?? t('root') }) : t('chooseUnit')}</p>
    <WorkspaceRemoteSearch state={query} placeholder={t('departmentSearch')} />
    <div className="gg-team-workspace-actions">
      {parent && <Button size="sm" variant="ghost" onClick={() => setParents(value => value.slice(0, -1))}>{t('back')}</Button>}
      {!parent && edit.action === 'move' && eligible(null) &&
        <Button size="sm" variant="ghost" aria-pressed={selected === null} onClick={() => onPick(null)}>{t('root')}</Button>}
      {parent && <span>{parent.name}</span>}
    </div>
    <Departments key={JSON.stringify([parent?.id, search])} context={context} parent={search ? null : parent?.id ?? null} search={search}
      onOpen={item => { setParents(value => [...value, item]); query.clear() }} renderEnd={item =>
        <Button size="sm" variant="ghost" disabled={!eligible(item.id)} aria-pressed={selected?.id === item.id}
          onClick={() => onPick(item)}>{t('placeHere')}</Button>} />
  </>
}
