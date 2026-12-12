import { useCallback, useId, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import { platform } from '@/platform'
import { activityDepartmentPathLabel, type ActivityDepartmentPathState, type ActivityDepartmentPreview } from './useActivityDepartmentPath'

function DepartmentIdentity({ id }: { id: string }) {
  const { t } = useTranslation('teamWorkspace')
  const idPanel = useId()
  const [expanded, expand] = useState(false)
  const [copy, setCopy] = useState<'copiedActivityDepartmentId' | 'copyActivityDepartmentIdFailed'>()
  async function copyId() {
    try { await platform.writeClipboardText(id); setCopy('copiedActivityDepartmentId') }
    catch { setCopy('copyActivityDepartmentIdFailed') }
  }
  return <div>
    <Button size="sm" variant="ghost" aria-expanded={expanded} aria-controls={idPanel} onClick={() => expand(!expanded)}>
      {t('expandActivityDepartmentId')}
    </Button>
    <div id={idPanel} hidden={!expanded}>
      <p><code className="break-all select-text">{id}</code></p>
      <Button size="sm" variant="ghost" onClick={copyId}>{t('copyActivityDepartmentId')}</Button>
      {copy && <p role="status">{t(copy)}</p>}
    </div>
  </div>
}

export function ActivityDepartmentPath({ preview }: {
  preview: ActivityDepartmentPreview
}) {
  const { t } = useTranslation('teamWorkspace')
  const { title, state, observed, back, retry, restart, apply } = preview
  const parkFocus = useCallback(() => title.current?.focus({ preventScroll: true }), [title])
  const versionChanged = state.kind === 'error' && state.code === 'version_conflict'
  return <section className="gg-team-workspace-branch">
    <h3 ref={title} tabIndex={-1}>{t('verifyActivityDepartment')}</h3>
    <Button size="sm" variant="ghost" onClick={back}>{t('activityDepartmentBackSearch')}</Button>
    <PathBody state={state} checking={observed === 'checking'} stale={observed === 'changed' || versionChanged}
      retry={retry} restart={restart} apply={apply} parkFocus={parkFocus} />
  </section>
}

function PathBody({ state, checking, stale, retry, restart, apply, parkFocus }: {
  state: ActivityDepartmentPathState; checking: boolean; stale: boolean; retry: () => void; restart: () => void; apply: () => void; parkFocus: () => void
}) {
  const { t } = useTranslation('teamWorkspace')
  if (stale) return <>
    <p role="alert">{t('movedActivityDepartment')}</p>
    <Button size="sm" onClick={restart}>{t('refreshActivityDepartmentSearch')}</Button>
  </>
  if (checking || state.kind === 'loading') return <p role="status">{t('loading')}</p>
  if (state.kind === 'error') return <>
    <p role="alert">{t(state.code === 'workspace_unsupported' ? 'unsupported' : 'readFailed')}</p>
    {state.code !== 'workspace_unsupported' && <Button size="sm" onClick={retry}>{t('retry')}</Button>}
  </>
  return <ConfirmedDepartmentPath rows={state.rows} apply={apply} parkFocus={parkFocus} />
}

function ConfirmedDepartmentPath({ rows, apply, parkFocus }: {
  rows: Extract<ActivityDepartmentPathState, { kind: 'ready' }>['rows']; apply: () => void; parkFocus: () => void
}) {
  const { t } = useTranslation('teamWorkspace')
  const controls = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const ready = controls.current
    return () => {
      // When these affordances are replaced, only move a focus actually being removed.
      // In particular the independent Back button is not part of this region.
      if (ready?.contains(document.activeElement)) parkFocus()
    }
  }, [parkFocus])
  const unit = rows.at(-1)
  if (!unit) return null
  return <div ref={controls} className="gg-team-workspace-branch">
    <ol className="gg-team-workspace-path" aria-label={t('departmentPath')}>
      <li>{t('organizationRoot')}</li>{rows.map(row => <li className="break-all" key={row.id}>{row.name}</li>)}
    </ol>
    <DepartmentIdentity key={unit.id} id={unit.id} />
    <Button size="sm" aria-label={t('applyActivityDepartmentPath', { path: activityDepartmentPathLabel(rows) })} onClick={apply}>
      {t('applyActivityDepartment')}
    </Button>
  </div>
}
