import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react'
import { useBackLayer } from '@/components/ui/sheetStack'
import { orgDepartments, readActivityDepartmentPath, WorkspaceError, type OrgDepartment } from './teamWorkspaceApi'
import { teamWorkspaceValue } from './teamWorkspaceUiModels'
import type { CurrentTeamContext } from '../../session/shared/team/types'

export interface ActivityDepartmentOrigin {
  unit: OrgDepartment
  revision: number
  args: Parameters<typeof orgDepartments.key>
  trigger: HTMLButtonElement
  restartSearch: () => void
}
export interface ActivityDepartmentSelection { unit: OrgDepartment; checkedPath?: string }
export type ActivityDepartmentPathState = { kind: 'loading' } | { kind: 'error'; code: string } | { kind: 'ready'; rows: OrgDepartment[] }
type Source = 'checking' | 'current' | 'changed'
type Conflict = { scope: string; revision: number }
type Intent = {
  origin: ActivityDepartmentOrigin; scope: string
  dialog: HTMLElement | null; scrollTop: number
  attempt: AbortController | null; state: ActivityDepartmentPathState; invalidated: boolean
}

function scopeKey(context: CurrentTeamContext) {
  return JSON.stringify([context.member_identity_id, context.team_id, context.member_id, context.membership_revision, context.role])
}

function sourceState(origin: ActivityDepartmentOrigin): Source {
  if (orgDepartments.isFetching(...origin.args)) return 'checking'
  const page = teamWorkspaceValue(orgDepartments.peek(...origin.args))
  if (page?.revision !== origin.revision) return 'changed'
  return page.rows.some(unit => unit.id === origin.unit.id) ? 'current' : 'changed'
}

function useOriginState(origin: ActivityDepartmentOrigin | undefined) {
  const snapshot = useCallback(() => origin ? sourceState(origin) : 'changed', [origin])
  const subscribe = useCallback((notify: () => void) => {
    if (!origin) return () => undefined
    let live = true, queued = false, shown = snapshot()
    const unsubscribe = orgDepartments.subscribe(origin.args, () => {
      if (queued) return
      queued = true
      // A cache read during render may synchronously notify. Observe after that render.
      queueMicrotask(() => {
        queued = false
        if (!live) return
        const current = snapshot()
        if (current === shown) return
        shown = current
        notify()
      })
    })
    return () => { live = false; unsubscribe() }
  }, [origin, snapshot])
  return useSyncExternalStore(subscribe, snapshot, snapshot)
}

function currentIntent(intent: Intent | null, scope: string): intent is Intent {
  return intent !== null && intent.scope === scope
}

function restoreOrigin(intent: Intent, fallback: HTMLHeadingElement | null) {
  const { trigger } = intent.origin
  if (intent.dialog?.isConnected) intent.dialog.scrollTop = intent.scrollTop
  const target = intent.invalidated || !trigger.isConnected || trigger.disabled ? fallback : trigger
  target?.focus({ preventScroll: true })
}

function verifiedLeaf(state: ActivityDepartmentPathState) {
  if (state.kind !== 'ready') return
  return state.rows.at(-1)
}

export function activityDepartmentPathLabel(rows: OrgDepartment[]) {
  return rows.map(unit => unit.name).join(' › ')
}

export function useActivityDepartmentPath(context: CurrentTeamContext, fallback: RefObject<HTMLHeadingElement | null>,
  onChoose: (value: ActivityDepartmentSelection) => void) {
  const active = useRef<Intent | null>(null), returnFocus = useRef<Intent | 'results' | null>(null)
  const title = useRef<HTMLHeadingElement>(null)
  const conflict = useRef<Conflict | null>(null), [lastConflict, setLastConflict] = useState<Conflict | null>(null)
  const [visible, show] = useState<{ intent: Intent; state: ActivityDepartmentPathState } | null>(null)
  const scope = scopeKey(context), current = useRef(scope)
  const origin = visible?.intent.origin
  const observed = useOriginState(origin)
  function draw(intent: Intent) { show({ intent, state: intent.state }) }
  useLayoutEffect(() => {
    current.current = scope
    return () => { active.current?.attempt?.abort(); active.current = null }
  }, [scope])
  useLayoutEffect(() => {
    if (origin) { title.current?.focus(); return }
    if (returnFocus.current === 'results') fallback.current?.focus()
    else if (returnFocus.current) restoreOrigin(returnFocus.current, fallback.current)
    returnFocus.current = null
  }, [fallback, origin])

  useLayoutEffect(() => {
    if (visible && observed === 'changed') visible.intent.invalidated = true
  }, [observed, visible])

  function recordConflict(intent: Intent) {
    intent.invalidated = true
    const previous = conflict.current
    const revision = previous?.scope === intent.scope ? Math.max(previous.revision, intent.origin.revision) : intent.origin.revision
    // The server has confirmed that this team's organization revision is obsolete, not just one row.
    const known = { scope: intent.scope, revision }
    conflict.current = known
    setLastConflict(known)
  }
  function owns(intent: Intent) { return active.current === intent && current.current === intent.scope }
  async function load(intent: Intent) {
    if (!owns(intent) || intent.invalidated || intent.attempt || sourceState(intent.origin) !== 'current') return
    const attempt = new AbortController()
    intent.attempt = attempt
    intent.state = { kind: 'loading' }
    draw(intent)
    try {
      const rows = await readActivityDepartmentPath(context, intent.origin.unit.id, intent.origin.revision, attempt.signal)
      if (owns(intent) && intent.attempt === attempt) intent.state = { kind: 'ready', rows }
    } catch (error) {
      if (owns(intent) && intent.attempt === attempt) {
        const code = error instanceof WorkspaceError ? error.code : 'unavailable'
        if (code === 'version_conflict') recordConflict(intent)
        intent.state = { kind: 'error', code }
      }
    } finally {
      if (owns(intent) && intent.attempt === attempt) {
        intent.attempt = null
        draw(intent)
      }
    }
  }

  function inspect(origin: ActivityDepartmentOrigin) {
    if (active.current || sourceState(origin) !== 'current') return
    const known = conflict.current
    if (known?.scope === scope && origin.revision <= known.revision) return
    const dialog = origin.trigger.closest<HTMLElement>('.gg-team-dialog')
    const intent: Intent = { origin, dialog, scrollTop: dialog?.scrollTop ?? 0, scope, state: { kind: 'loading' }, attempt: null, invalidated: false }
    // Reserve the intent synchronously, including when two clicks precede React's paint.
    active.current = intent
    void load(intent)
  }
  function close(restore: boolean) {
    const intent = active.current
    if (!currentIntent(intent, scope)) return
    active.current = null
    intent.attempt?.abort()
    returnFocus.current = restore ? intent : null
    show(null)
  }
  function back() { close(true) }
  useBackLayer(back, visible !== null)
  function retry() {
    const intent = active.current
    if (!currentIntent(intent, scope) || intent.state.kind !== 'error') return
    title.current?.focus({ preventScroll: true })
    void load(intent)
  }
  function restart() {
    const intent = active.current
    if (!currentIntent(intent, scope)) return
    close(false)
    returnFocus.current = 'results'
    intent.origin.restartSearch()
  }
  function apply() {
    const intent = active.current
    if (!currentIntent(intent, scope) || intent.invalidated || sourceState(intent.origin) !== 'current' || intent.state.kind !== 'ready') return
    const unit = verifiedLeaf(intent.state)
    if (!unit || unit.id !== intent.origin.unit.id) return
    const checkedPath = activityDepartmentPathLabel(intent.state.rows)
    close(false)
    onChoose({ unit, checkedPath })
  }
  const preview = visible && currentIntent(visible.intent, scope)
    ? { title, state: visible.state, observed: visible.intent.invalidated ? 'changed' as const : observed, back, retry, restart, apply }
    : null
  const obsoleteRevision = lastConflict?.scope === scope ? lastConflict.revision : undefined
  return { inspect, preview, obsoleteRevision }
}

export type ActivityDepartmentPreview = NonNullable<ReturnType<typeof useActivityDepartmentPath>['preview']>
