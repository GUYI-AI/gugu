import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { UNKNOWN, useReplica, type Reading } from '@/lib/replica'
import { WorkspaceError, type orgDepartmentPath, type OrgPage } from './teamWorkspaceApi'

export function teamWorkspaceValue<T>(reading: Reading<OrgPage<T>>): OrgPage<T> | undefined {
  return reading.state === 'value' && !reading.previous && !reading.error ? reading.value : undefined
}
export function workspaceErrorCode(error: unknown): string | undefined { return error instanceof WorkspaceError ? error.code : undefined }

type AuthorityReplica = typeof orgDepartmentPath
export type OrgAuthorityArgs = Parameters<AuthorityReplica['key']>

export function useOrgAuthorityReading(model: AuthorityReplica, args: OrgAuthorityArgs | null) {
  const reading = useReplica(model, args)
  const getSnapshot = useCallback(() => args !== null && model.isFetching(...args), [args, model])
  const subscribe = useCallback((notify: () => void) => {
    if (!args) return () => undefined
    let active = true, queued = false, shown = model.isFetching(...args)
    const unsubscribe = model.subscribe(args, ({ fetching }) => {
      if (queued || shown === fetching) return
      queued = true
      // Cache events may arrive inside another component's render. Recheck the real exact-read
      // snapshot after that stack exits, rather than notifying React before the child commits.
      queueMicrotask(() => {
        queued = false
        if (!active) return
        const next = model.isFetching(...args)
        if (next === shown) return
        shown = next
        notify()
      })
    })
    return () => { active = false; unsubscribe() }
  }, [args, model])
  return useSyncExternalStore(subscribe, getSnapshot, () => false) ? UNKNOWN : reading
}

type WorkspacePage = { cursor: string | null; revision: number | null }
export type WorkspacePagerHistory = readonly WorkspacePage[]
const firstPage: WorkspacePagerHistory = [{ cursor: null, revision: null }]

export function useWorkspacePager(scope?: string, initial: WorkspacePagerHistory = firstPage) {
  const [state, setState] = useState({ scope, stack: initial })
  // A new filter must not briefly send the old filter's cursor with its first request.
  if (state.scope !== scope) setState({ scope, stack: firstPage })
  const stack = state.scope === scope ? state.stack : firstPage
  const current = stack.at(-1)!
  const update = (next: (old: WorkspacePagerHistory) => WorkspacePagerHistory) => setState(prev => {
    if (prev.scope !== scope) return prev
    const updated = next(prev.stack)
    return updated === prev.stack ? prev : { scope, stack: updated }
  })
  return { page: stack.length, cursor: current.cursor, expectedRevision: current.revision, history: stack,
    previous: () => update(s => s.length > 1 ? s.slice(0, -1) : s),
    next: (cursor: string, revision?: number) => update(s => s.some(x => x.cursor === cursor) ? s : [...s, { cursor, revision: revision ?? null }]),
    reset: () => update(() => firstPage) }
}

const workspaceSearchDelay = 240
export function useWorkspaceSearch() {
  const [query, setInput] = useState('')
  const [search, setSearch] = useState('')
  const [composing, setComposition] = useState(false)
  const latest = useRef({ query: '', composing: false })
  const pending = !composing && query.trim() !== search

  useEffect(() => {
    if (!pending) return
    const timer = window.setTimeout(() => {
      const next = query.trim()
      if (latest.current.composing || latest.current.query.trim() !== next) return
      setSearch(next)
    }, workspaceSearchDelay)
    return () => window.clearTimeout(timer)
  }, [pending, query])

  function setQuery(value: string) {
    latest.current.query = value
    setInput(value)
  }
  function setComposing(value: boolean) {
    latest.current.composing = value
    setComposition(value)
  }
  function restore(value: string) {
    setComposing(false)
    setQuery(value)
    setSearch(value.trim())
  }

  return { query, setQuery, search, pending, composing, setComposing, clear: () => restore(''), restore,
    isSettled: () => !latest.current.composing && latest.current.query.trim() === search }
}
