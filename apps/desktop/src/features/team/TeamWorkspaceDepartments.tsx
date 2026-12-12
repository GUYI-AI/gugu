import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import { ChevronRight, Folder } from '@/lib/icons'
import { retryOf, useReplica } from '@/lib/replica'
import { orgDepartments, workspaceScope, type OrgDepartment, type OrgPage } from './teamWorkspaceApi'
import type { CurrentTeamContext } from '../../session/shared/team/types'
import { teamWorkspaceValue, useWorkspacePager, type WorkspacePagerHistory } from './teamWorkspaceUiModels'
import type { ActivityDepartmentOrigin } from './useActivityDepartmentPath'
import { WorkspacePager, WorkspaceRead } from './TeamWorkspaceUi'

interface DepartmentPickerControls {
  pick: (unit: OrgDepartment) => void
  initialPage?: WorkspacePagerHistory
  rowRef: (unit: OrgDepartment, button: HTMLButtonElement | null) => void
  focusBeforeRetry: () => void
  blocked?: boolean
  isSettled?: () => boolean
  inspect?: (origin: ActivityDepartmentOrigin) => void
  obsoleteRevision?: number
}

export function Departments({ context, parent, search, onOpen, renderEnd, resetScope, picker }: {
  context: CurrentTeamContext; parent: string | null; search: string
  onOpen: (row: OrgDepartment, page: WorkspacePagerHistory) => void
  renderEnd?: (row: OrgDepartment) => ReactNode; resetScope?: string; picker?: DepartmentPickerControls
}) {
  const { t } = useTranslation('teamWorkspace')
  const pager = useWorkspacePager(resetScope, picker?.initialPage)
  const args: ActivityDepartmentOrigin['args'] = [...workspaceScope(context), 'units', parent, search, pager.expectedRevision, pager.cursor]
  const reading = useReplica(orgDepartments, args)
  const value = teamWorkspaceValue(reading)
  const reset = pager.page > 1 ? pager.reset : undefined
  const retry = reset ?? retryOf(reading)
  const retryWithFocus = picker && retry ? () => { picker.focusBeforeRetry(); void retry() } : reset
  function restartSearch() {
    picker?.focusBeforeRetry()
    void orgDepartments.refresh(...workspaceScope(context), 'units', parent, search, null, null)
    pager.reset()
  }
  return <>
    <WorkspaceRead reading={reading} empty={t('emptyDepartments')} reset={retryWithFocus}>
      {page => picker?.inspect
        ? <SearchResultRows page={page} args={args} picker={picker} restartSearch={restartSearch} />
        : <ul className="gg-team-workspace-list">{page.rows.map(unit => {
        const selectDirectly = picker !== undefined && unit.has_children === false
        const label = picker ? t(selectDirectly ? 'selectActivityDepartment' : 'browseActivityDepartment', { name: unit.name }) : undefined
        return <li key={unit.id}>
          <Button ref={picker ? node => { picker.rowRef(unit, node) } : undefined} size="sm" variant="ghost" aria-label={label}
            disabled={picker?.blocked} onClick={() => {
              if (picker?.isSettled && !picker.isSettled()) return
              if (selectDirectly) picker.pick(unit)
              else onOpen(unit, pager.history)
            }}><Folder aria-hidden="true" size={16} />
            <span className="gg-team-workspace-label">{unit.name}</span>{(picker ? !selectDirectly : unit.has_children) && <ChevronRight aria-hidden="true" size={14} />}</Button>
          {!selectDirectly && renderEnd?.(unit)}
        </li>
      })}</ul>}
    </WorkspaceRead>
    <WorkspacePager pager={pager} value={value} paused={pauseSearchPaging(picker, value?.revision)} />
  </>
}

function obsoleteSearchRevision(revision: number, picker: DepartmentPickerControls) {
  return picker.obsoleteRevision !== undefined && revision <= picker.obsoleteRevision
}

function pauseSearchPaging(picker: DepartmentPickerControls | undefined, revision: number | undefined) {
  if (!picker?.inspect) return false
  return !!picker.blocked || revision === undefined || obsoleteSearchRevision(revision, picker)
}

function SearchResultRows({ page, args, picker, restartSearch }: {
  page: OrgPage<OrgDepartment>
  args: ActivityDepartmentOrigin['args']; picker: DepartmentPickerControls; restartSearch: () => void
}) {
  const { t } = useTranslation('teamWorkspace')
  const revision = page.revision
  if (revision === undefined) return <>
    <p role="status">{t('unverifiedActivityDepartment')}</p>
    <Button size="sm" disabled={picker.blocked} onClick={() => { if (picker.isSettled?.()) restartSearch() }}>
        {t('refreshActivityDepartmentSearch')}
      </Button>
  </>
  const obsolete = obsoleteSearchRevision(revision, picker)
  return <>
    {obsolete && <div className="gg-team-workspace-state sticky top-0 z-10 bg-[var(--bg)]">
      <p role="alert">{t('movedActivityDepartment')}</p>
      <Button size="sm" disabled={picker.blocked} onClick={() => { if (picker.isSettled?.()) restartSearch() }}>
        {t('refreshActivityDepartmentSearch')}
      </Button>
    </div>}
    <ul className="gg-team-workspace-list">{page.rows.map((unit, position) => {
    const index = position + 1
    return <li key={unit.id}>
      <Button size="sm" variant="ghost" disabled={picker.blocked || obsolete}
        aria-label={t('inspectActivityDepartment', { name: unit.name, index })}
        onClick={event => {
          if (obsolete || !picker.isSettled?.()) return
          picker.inspect?.({ unit, revision, args, trigger: event.currentTarget, restartSearch })
        }}><Folder aria-hidden="true" size={16} />
        <span className="gg-team-workspace-label">{unit.name}<small>{t('departmentResultPosition', { index })}</small></span>
        <ChevronRight aria-hidden="true" size={14} />
      </Button>
    </li>
    })}</ul>
  </>
}
