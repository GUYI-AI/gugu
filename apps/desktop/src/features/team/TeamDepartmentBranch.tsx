import { useCallback, useId, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import { useBackLayer } from '@/components/ui/sheetStack'
import { useMobileShell } from '@/hooks/useMobileShell'
import { Folder } from '@/lib/icons'
import { isImeComposing } from '@/lib/platform/ime'
import { refreshFailure, useReplica, type Reading } from '@/lib/replica'
import { orgDepartments, refreshOrgPath, refreshOrgRoot, workspaceScope, type OrgDepartment, type OrgPage } from './teamWorkspaceApi'
import { WorkspacePager, WorkspaceRead, WorkspaceRemoteSearch } from './TeamWorkspaceUi'
import { teamWorkspaceValue, useWorkspacePager, useWorkspaceSearch, workspaceErrorCode } from './teamWorkspaceUiModels'
import type { CurrentTeamContext } from '../../session/shared/team/types'

type BranchProps = {
  context: CurrentTeamContext
  requested: OrgDepartment | null
  revisionHint?: number
  selected?: OrgDepartment
  revision?: number
  path: Reading<OrgPage<OrgDepartment>>
  resetScope: string
  scope: 'people' | RootScope
  onChoose: (unit: OrgDepartment, revision: number | undefined, focusDetails: boolean) => void
  onRoot: (scope: RootScope) => void
}
type RootScope = 'directory' | 'unassigned'
type BranchLevel = 'peers' | 'children'
type PageRequest = { context: CurrentTeamContext; parent: string | null; search: string; revision?: number; enabled: boolean }

function useBranchReading(request: PageRequest, pager: ReturnType<typeof useWorkspacePager>) {
  const { context, parent, search, revision, enabled } = request
  return useReplica(orgDepartments, enabled ? [...workspaceScope(context), 'units', parent, search,
    revision ?? pager.expectedRevision, pager.cursor] : null)
}

function usePeerReading(request: PageRequest, pager: ReturnType<typeof useWorkspacePager>, ready: boolean) {
  const key = JSON.stringify([request.parent, request.revision ?? pager.expectedRevision, pager.cursor])
  const [previouslyResolved, setPreviouslyResolved] = useState<string>()
  if (ready && request.enabled && previouslyResolved !== key) setPreviouslyResolved(key)
  // Keep the exact previously verified peer reader attached on a same-parent sibling transition.
  // Never start a new key until the new canonical path settles, and never paint its rows while waiting.
  return useBranchReading({ ...request, enabled: request.enabled && (ready || previouslyResolved === key) }, pager)
}

function useBranchRevision(revision: number | undefined) {
  const [observed, setObserved] = useState(revision)
  if (revision !== undefined && observed !== revision) setObserved(revision)
  // Retain the key while waiting for the next path. A different proven version resets cursors.
  return revision ?? observed
}

function departmentButton(holder: HTMLDivElement | null, id: string | null) {
  return [...(holder?.querySelectorAll<HTMLButtonElement>('[data-org-unit]') ?? [])]
    .find(button => button.dataset.orgUnit === id)
}

function useChooser(mobile: boolean, unitId: string | null) {
  const [open, setOpen] = useState(false)
  const [steppedIn, setSteppedIn] = useState(false)
  const holder = useRef<HTMLDivElement>(null), heading = useRef<HTMLHeadingElement>(null)
  const launcher = useRef<HTMLButtonElement>(null), attempted = useRef<string | null>(null)
  const [focus, setFocus] = useState<{ row: string | null } | null>(null)
  const active = open && mobile
  function show() {
    setOpen(true)
    setFocus({ row: attempted.current })
  }
  const hide = useCallback((restoreLauncher: boolean) => {
    setSteppedIn(false)
    setOpen(false)
    setFocus(null)
    if (restoreLauncher) launcher.current?.focus()
  }, [])
  const lastUnit = useRef(unitId)
  useLayoutEffect(() => {
    if (lastUnit.current === unitId) return
    lastUnit.current = unitId
    if (active) hide(true)
  }, [active, hide, unitId])
  function back() {
    if (!steppedIn) { hide(true); return }
    setSteppedIn(false)
    setFocus({ row: attempted.current })
  }
  function showChildren(row: string) {
    attempted.current = row
    setSteppedIn(true)
    setFocus({ row: null })
  }
  const top = useBackLayer(back, active)
  useLayoutEffect(() => {
    if (!focus || !active) return
    const row = departmentButton(holder.current, focus.row)
    if (row) row.focus()
    else heading.current?.focus()
    setFocus(null)
  }, [focus, active])
  return { active, steppedIn, show, hide, back, top, showChildren, heading, holder, attempted, launcher }
}

function useDesktopUnitFocus({ holder, heading }: Pick<ReturnType<typeof useChooser>, 'holder' | 'heading'>,
  requested: string | undefined, current: string | undefined, peer: Reading<OrgPage<OrgDepartment>>) {
  const pending = useRef<string | null>(null)
  useLayoutEffect(() => {
    const target = pending.current
    if (!target) return
    if (target !== requested || document.activeElement !== heading.current) {
      pending.current = null
      return
    }
    if (current !== target) return
    const row = departmentButton(holder.current, target)
    if (row) row.focus({ preventScroll: true })
    if (row || refreshFailure(peer) || teamWorkspaceValue(peer)) pending.current = null
  }, [current, heading, holder, peer, requested])
  return (id: string) => {
    if (id === requested) return
    pending.current = id
    heading.current?.focus({ preventScroll: true })
  }
}

function BranchRootActions({ scope, onChoose }: { scope: BranchProps['scope']; onChoose: (scope: RootScope) => void }) {
  const { t } = useTranslation('teamWorkspace')
  return (['directory', 'unassigned'] as const).map(next => <Button key={next} size="sm" variant="ghost"
    aria-pressed={scope === next} onClick={() => onChoose(next)}>{t(next)}</Button>)
}

function BranchPath({ value, onRoot, onChoose }: {
  value: OrgPage<OrgDepartment>; onRoot: () => void
  onChoose: (unit: OrgDepartment, revision: number | undefined) => void
}) {
  const { t } = useTranslation('teamWorkspace')
  return <nav aria-label={t('departmentPath')}>
    <ol className="gg-team-workspace-path">
      <li><Button size="sm" variant="ghost" onClick={onRoot}>{t('organizationRoot')}</Button></li>
      {value.rows.map((unit, index) => <li key={unit.id}>{index === value.rows.length - 1 ? <span>{unit.name}</span> :
        <Button size="sm" variant="ghost" onClick={() => onChoose({ ...unit, has_children: true }, value.revision)}>{unit.name}</Button>}</li>)}
    </ol>
  </nav>
}

function DepartmentNode({ unit, current, onPick, pinned = false }: {
  unit: OrgDepartment; current: boolean; onPick: (unit: OrgDepartment) => void; pinned?: boolean
}) {
  const { t } = useTranslation('teamWorkspace')
  return <li><Button size="sm" variant="ghost" data-org-unit={unit.id} aria-current={current ? 'location' : undefined}
    className={current ? 'gg-team-workspace-current-unit' : undefined} onClick={() => onPick(unit)}>
    <Folder aria-hidden="true" size={16} />
    <span className="gg-team-workspace-label">{unit.name}{pinned && <small>{t('selectedDepartment')}</small>}</span>
  </Button></li>
}

function BranchRows({ page, selected, onChoose, childPage }: {
  page: OrgPage<OrgDepartment>; selected?: OrgDepartment; childPage?: boolean
  onChoose: (unit: OrgDepartment, revision: number | undefined) => void
}) {
  const { t } = useTranslation('teamWorkspace')
  const pick = (unit: OrgDepartment) => onChoose(unit, page.revision)
  const pinned = selected && !page.rows.some(row => row.id === selected.id)
  return <>
    <ul className="gg-team-workspace-list">
      {pinned && <DepartmentNode unit={selected} current onPick={pick} pinned />}
      {page.rows.map(unit => <DepartmentNode key={unit.id} unit={unit} current={unit.id === selected?.id} onPick={pick} />)}
    </ul>
    {page.rows.length === 0 && <p className="gg-team-workspace-state" role="status">{t(childPage ? 'emptySubdepartments' : 'emptyDepartments')}</p>}
  </>
}

function BranchPage({ reading, pager, selected, onChoose, onRevisionConflict, childPage }: {
  reading: Reading<OrgPage<OrgDepartment>>; pager: ReturnType<typeof useWorkspacePager>; selected?: OrgDepartment
  onChoose: (unit: OrgDepartment, revision: number | undefined) => void; onRevisionConflict?: () => void; childPage?: boolean
}) {
  const code = workspaceErrorCode(refreshFailure(reading))
  const conflict = code === 'version_conflict' || code === 'invalid_cursor'
  const restart = () => { onRevisionConflict?.(); pager.reset() }
  return <>
    <WorkspaceRead reading={reading} reset={conflict ? restart : undefined}>
      {value => <BranchRows page={value} selected={selected} onChoose={onChoose} childPage={childPage} />}
    </WorkspaceRead>
    <WorkspacePager pager={pager} value={teamWorkspaceValue(reading)} />
  </>
}

function currentBranchUnit(selected: OrgDepartment | undefined, peers: OrgPage<OrgDepartment> | undefined,
  requested: OrgDepartment | null, revision?: number, revisionHint?: number) {
  if (!selected) return
  const listed = peers?.rows.find(unit => unit.id === selected.id)?.has_children
  const hasChildren = listed ?? (revision !== undefined && revision === revisionHint ? requested?.has_children : undefined)
  return { ...selected, has_children: hasChildren }
}

export function TeamDepartmentBranch(props: BranchProps) {
  const { requested, path } = props
  const { t } = useTranslation('teamWorkspace')
  const mobile = useMobileShell(), chooser = useChooser(mobile, requested?.id ?? null)
  const query = useWorkspaceSearch(), { search } = query
  const group = useId(), childrenPanel = useId()
  const [expanded, setExpanded] = useState<string | null>(null)
  const mode: BranchLevel = mobile && chooser.steppedIn && requested ? 'children' : 'peers'
  const visible = !mobile || chooser.active
  const { current, childEvidence, expandedHere, showChildren, pathReady, searchPage, peerPage, childPage } =
    useBranchPages(props, { mode, visible, mobile, search, expanded })
  const preserveDesktopFocus = useDesktopUnitFocus(chooser, requested?.id, current?.id, peerPage.reading)

  function choose(unit: OrgDepartment, observed: number | undefined) {
    chooser.attempted.current = unit.id
    if (unit.id !== requested?.id) setExpanded(null)
    query.clear()
    if (!mobile) preserveDesktopFocus(unit.id)
    chooser.hide(mobile)
    props.onChoose(unit, observed, mobile)
  }
  function root(scope: RootScope) {
    setExpanded(null)
    query.clear()
    chooser.hide(chooser.active)
    props.onRoot(scope)
  }
  function toggleChildren() {
    if (!current) return
    if (mobile) { chooser.showChildren(current.id); return }
    setExpanded(expandedHere ? null : current.id)
  }
  return <div ref={chooser.holder} onKeyDown={event => {
    if (event.key !== 'Escape' || isImeComposing(event) || !chooser.active || !chooser.top()) return
    event.stopPropagation()
    chooser.back()
  }}>
    {requested && <WorkspaceRead reading={path}>{value => <BranchPath value={value} onRoot={() => root('directory')} onChoose={choose} />}</WorkspaceRead>}
    <div className="gg-team-workspace-actions">
      <BranchRootActions scope={props.scope} onChoose={root} />
      {mobile && <Button ref={chooser.launcher} size="sm" variant="secondary" aria-expanded={chooser.active} aria-controls={group}
        onClick={chooser.active ? () => chooser.hide(true) : chooser.show}>{t('changeDepartment')}</Button>}
    </div>
    <div id={group} hidden={!visible}>
      {visible && <div className="gg-team-workspace-branch">
        <h3 ref={chooser.heading} tabIndex={-1}>{t(mode === 'children' ? 'subdepartments' : 'departmentChoices')}</h3>
        {mode === 'peers' ? <WorkspaceRemoteSearch state={query} placeholder={t('departmentSearch')} /> :
          <Button size="sm" variant="ghost" onClick={chooser.back}>{t('back')}</Button>}
        <BranchLists searching={!!search} mobile={mobile} showPeers={mode === 'peers'} pathReady={pathReady} childrenPanel={childrenPanel}
          searchPage={searchPage} peerPage={peerPage} childPage={childPage} onChoose={choose}
          expanded={expandedHere} childEvidence={childEvidence} showChildren={showChildren} toggleChildren={toggleChildren} />
      </div>}
    </div>
  </div>
}

function useBranchPages(props: BranchProps, { mode, visible, mobile, search, expanded }: {
  mode: BranchLevel; visible: boolean; mobile: boolean; search: string; expanded: string | null
}) {
  const { context, requested, selected, revision, resetScope } = props
  const lastRevision = useBranchRevision(revision)
  const parent = (selected ?? requested)?.parent_id ?? null
  const peerPager = useWorkspacePager(JSON.stringify([parent, lastRevision, resetScope]))
  const childrenPager = useWorkspacePager(JSON.stringify([requested?.id, lastRevision, resetScope]))
  const searchPager = useWorkspacePager(JSON.stringify([lastRevision, search, resetScope]))
  const pathReady = !requested || selected !== undefined
  const peer = usePeerReading({ context, parent, search: '', revision: requested ? lastRevision : undefined,
    enabled: visible && mode === 'peers' && !search }, peerPager, pathReady)
  const peers = teamWorkspaceValue(peer)
  const current = currentBranchUnit(selected, peers, requested, revision, props.revisionHint)
  const childEvidence = childDisclosure(current, peers !== undefined || refreshFailure(peer) != null)
  const expandedHere = !!current && expanded === current.id
  const showChildren = childBranchVisible(mode, mobile, expandedHere, childEvidence)
  const child = useBranchReading({ context, parent: selected?.id ?? null, search: '', revision,
    enabled: visible && showChildren && !!selected && !search && pathReady }, childrenPager)
  const matches = useBranchReading({ context, parent: null, search, revision,
    enabled: visible && Boolean(search) && pathReady }, searchPager)
  const recover = revisionRecovery(context, requested, props.scope, revision)
  return { current, childEvidence, expandedHere, showChildren, pathReady,
    searchPage: { reading: matches, pager: searchPager, onRevisionConflict: recover },
    peerPage: { reading: peer, pager: peerPager, selected: current, onRevisionConflict: requested ? recover : undefined },
    childPage: { reading: child, pager: childrenPager, onRevisionConflict: recover } }
}

function revisionRecovery(context: CurrentTeamContext, requested: OrgDepartment | null, scope: BranchProps['scope'], revision?: number) {
  if (revision === undefined) return undefined
  if (requested) return () => { void refreshOrgPath(context, requested.id) }
  return () => { void refreshOrgRoot(context, scope === 'unassigned' ? 'unassigned' : 'directory') }
}

type ChildEvidence = 'none' | 'known' | 'unknown'
function childBranchVisible(mode: BranchLevel, mobile: boolean, expanded: boolean, evidence: ChildEvidence) {
  return mode === 'children' || (!mobile && expanded && evidence !== 'none')
}
function childDisclosure(current: OrgDepartment | undefined, peerSettled: boolean): ChildEvidence {
  if (current?.has_children === true) return 'known'
  if (current && current.has_children === undefined && peerSettled) return 'unknown'
  return 'none'
}
function disclosureLabel(expanded: boolean, evidence: ChildEvidence) {
  if (expanded) return 'hideSubdepartments'
  return evidence === 'unknown' ? 'checkSubdepartments' : 'showSubdepartments'
}

type PageResult = Omit<Parameters<typeof BranchPage>[0], 'onChoose'>
function BranchLists({ searching, mobile, showPeers, pathReady, childrenPanel, searchPage, peerPage, childPage, onChoose,
  expanded, childEvidence, showChildren, toggleChildren }: {
  searching: boolean; mobile: boolean; showPeers: boolean; pathReady: boolean; childrenPanel: string
  searchPage: PageResult; peerPage: PageResult; childPage: PageResult
  onChoose: (unit: OrgDepartment, revision: number | undefined) => void
  expanded: boolean; childEvidence: ChildEvidence; showChildren: boolean; toggleChildren: () => void
}) {
  const { t } = useTranslation('teamWorkspace')
  if (searching) return <BranchPage {...searchPage} onChoose={onChoose} />
  return <>
    {showPeers && pathReady && <BranchPage {...peerPage} onChoose={onChoose} />}
    {showPeers && childEvidence !== 'none' && <Button size="sm" variant="ghost" className="self-start"
      aria-expanded={expanded} aria-controls={childrenPanel} onClick={toggleChildren}>
      {t(disclosureLabel(expanded, childEvidence))}
    </Button>}
    <div id={childrenPanel} hidden={!showChildren || !pathReady}>
      {showChildren && pathReady && <div className={mobile ? undefined : 'gg-team-workspace-child-branch'}>
        {!mobile && <h3>{t('subdepartments')}</h3>}
        <BranchPage {...childPage} onChoose={onChoose} childPage />
      </div>}
    </div>
  </>
}
