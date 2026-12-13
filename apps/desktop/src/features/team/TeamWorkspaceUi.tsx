import { useId, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import { SearchField } from '@/components/ui/SearchField'
import { LoadingIndicator } from '@/lib/loading/LoadingIndicator'
import { refreshFailure, retryOf, type Reading } from '@/lib/replica'
import type { OrgPage } from './teamWorkspaceApi'
import { teamWorkspaceValue, workspaceErrorCode, type useWorkspacePager, type useWorkspaceSearch } from './teamWorkspaceUiModels'

export function WorkspacePanel({ title, detail, actions, children, focusTitle = false, headingRef }: {
  title: ReactNode; detail?: ReactNode; actions?: ReactNode; children: ReactNode; focusTitle?: boolean; headingRef?: RefObject<HTMLHeadingElement | null>
}) {
  const id = useId(), ownHeading = useRef<HTMLHeadingElement>(null)
  const heading = headingRef ?? ownHeading
  useLayoutEffect(() => { if (focusTitle) heading.current?.focus() }, [focusTitle, heading])
  return <section className="gg-team-workspace-panel" aria-labelledby={id}>
    <header className="gg-team-workspace-panel-head">
      <div><h2 id={id} ref={heading} tabIndex={focusTitle || headingRef ? -1 : undefined}>{title}</h2>{detail && <p>{detail}</p>}</div>
      {actions && <div className="gg-team-workspace-actions">{actions}</div>}
    </header>
    {children}
  </section>
}

export function WorkspaceRead<T>({ reading, empty, children, reset }: {
  reading: Reading<OrgPage<T>>; empty?: string; children: (page: OrgPage<T>) => ReactNode; reset?: () => void
}) {
  const { t } = useTranslation('teamWorkspace')
  const failure = refreshFailure(reading), code = workspaceErrorCode(failure)
  if (failure) return <div className="gg-team-workspace-state" role="alert">
    <p>{t(code === 'workspace_unsupported' ? 'unsupported' : code === 'version_conflict' || code === 'invalid_cursor' ? 'changed' : 'readFailed')}</p>
    {code !== 'workspace_unsupported' && <Button size="sm" onClick={reset ?? retryOf(reading)}>{t('retry')}</Button>}
  </div>
  const value = teamWorkspaceValue(reading)
  if (!value) return <div className="gg-team-workspace-state" role="status"><LoadingIndicator size="inline" ariaLabel={t('loading')} /></div>
  return value.rows.length || !empty ? children(value) : <p className="gg-team-workspace-state" role="status">{empty}</p>
}

export function WorkspacePager({ pager, value, paused = false }: {
  pager: ReturnType<typeof useWorkspacePager>; value: OrgPage<unknown> | undefined; paused?: boolean
}) {
  const { t } = useTranslation('teamWorkspace')
  const next = value?.next_cursor
  if (pager.page === 1 && !next) return null
  return <nav className="gg-team-workspace-pager" aria-label={t('pagination')}>
    <Button size="sm" variant="ghost" disabled={paused || pager.page === 1} onClick={() => { if (!paused) pager.previous() }}>{t('previous')}</Button>
    <span>{t('page', { number: pager.page })}</span>
    <Button size="sm" variant="ghost" disabled={paused || !next} onClick={() => { if (!paused && next) pager.next(next, value?.revision) }}>{t('next')}</Button>
  </nav>
}

export function WorkspaceSearch({ query, onQuery, placeholder }: { query: string; onQuery: (next: string) => void; placeholder: string }) {
  const { t } = useTranslation('teamWorkspace')
  return <SearchField value={query} placeholder={placeholder} maxLength={80} clearLabel={t('clearSearch')} onClear={() => onQuery('')}
    onChange={event => onQuery(event.target.value)} />
}

export function WorkspaceRemoteSearch({ state, placeholder }: { state: ReturnType<typeof useWorkspaceSearch>; placeholder: string }) {
  const { t } = useTranslation('teamWorkspace')
  return <div className="gg-team-workspace-search">
    <SearchField value={state.query} placeholder={placeholder} maxLength={80} clearLabel={t('clearSearch')} onClear={state.clear}
      onChange={event => state.setQuery(event.target.value)} onCompositionStart={() => state.setComposing(true)}
      onCompositionEnd={event => { state.setQuery(event.currentTarget.value); state.setComposing(false) }} />
    <span role="status">{state.pending ? t('searchUpdating') : null}</span>
  </div>
}
