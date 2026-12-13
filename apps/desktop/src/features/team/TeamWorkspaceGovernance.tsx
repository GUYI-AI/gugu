import { useDeferredValue, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { platformModelsEnabled } from '@gugu/core/cloud/optionalServices'
import { Button } from '@/components/ui/Button'
import { UI_EVENTS } from '@/lib/uiEvents'
import { platformModels } from '@/lib/agents/agentModelReplicas'
import { refreshFailure, retryOf, useReplica } from '@/lib/replica'
import type { CurrentTeamContext } from '../../session/shared/team/types'
import { orgGovernanceAudit, workspaceScope, type OrgAudit } from './teamWorkspaceApi'
import { WorkspacePanel, WorkspacePager, WorkspaceRead, WorkspaceSearch } from './TeamWorkspaceUi'
import { teamWorkspaceValue, useWorkspacePager } from './teamWorkspaceUiModels'

export function TeamWorkspaceGovernance({ context, reviewCaps, restoreFocus }: { context: CurrentTeamContext; reviewCaps: () => void; restoreFocus: boolean }) {
  const { t } = useTranslation('teamWorkspace')
  const review = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => { if (restoreFocus) review.current?.focus() }, [restoreFocus])
  const admin = context.role !== 'member'
  return <div className="gg-team-workspace-panes">
    <div>
      <WorkspacePanel title={t('overview')} detail={t('overviewHint')} actions={
        <Button ref={review} size="sm" variant="secondary" onClick={admin ? reviewCaps
          : () => window.dispatchEvent(new CustomEvent(UI_EVENTS.openSettings, { detail: { section: 'usage' } }))}>
          {t(admin ? 'reviewMemberCaps' : 'myCreditUsage')}</Button>
      }>{null}</WorkspacePanel>
      <OfficialModels />
    </div>
    {context.role !== 'member' && <OrganizationAudit context={context} />}
  </div>
}

function OfficialModels() {
  const { t } = useTranslation('teamWorkspace')
  const enabled = platformModelsEnabled()
  const reading = useReplica(platformModels, enabled ? [] : null)
  const [query, setQuery] = useState(''), search = useDeferredValue(query.trim().toLocaleLowerCase())
  const [visible, setVisible] = useState(20)
  const models = reading.state === 'value' ? reading.value.filter(model => model.enabled
    && (!search || model.displayName.toLocaleLowerCase().includes(search) || model.id.toLocaleLowerCase().includes(search))) : undefined
  const failed = refreshFailure(reading)
  return <WorkspacePanel title={t('models')} detail={t('modelScope')} actions={<Button size="sm" variant="ghost"
    onClick={() => window.dispatchEvent(new CustomEvent(UI_EVENTS.openSettings, { detail: { section: 'model' } }))}>{t('modelSettings')}</Button>}>
    {!enabled ? <p className="gg-team-workspace-state" role="status">{t('modelsUnsupported')}</p>
      : <><WorkspaceSearch query={query} onQuery={value => { setQuery(value); setVisible(20) }} placeholder={t('modelSearch')} />
        {failed ? <p className="gg-team-workspace-state" role="alert">{t('readFailed')} <Button size="sm" onClick={retryOf(reading)}>{t('retry')}</Button></p>
          : !models ? <p className="gg-team-workspace-state" role="status">{t('loading')}</p>
          : models.length === 0 ? <p className="gg-team-workspace-state" role="status">{t('noModels')}</p>
          : <ul className="gg-team-workspace-list">{models.slice(0, visible).map(model => <li key={model.id}>
            <span className="gg-team-workspace-label"><strong>{model.displayName}</strong><small>{model.protocols.join(' · ')}</small></span>
            <small>{t(model.requiresMembership ? 'modelLocked' : model.hidden ? 'modelHidden' : 'modelUsable')}</small>
          </li>)}</ul>}
        {!failed && models && models.length > visible && <Button size="sm" onClick={() => setVisible(n => n + 20)}>{t('moreModels')}</Button>}
      </>}
  </WorkspacePanel>
}

function OrganizationAudit({ context }: { context: CurrentTeamContext }) {
  const { t, i18n } = useTranslation('teamWorkspace')
  const pager = useWorkspacePager()
  const reading = useReplica(orgGovernanceAudit, [...workspaceScope(context), 'audit', null, '', pager.expectedRevision, pager.cursor])
  const time = new Intl.DateTimeFormat(i18n.resolvedLanguage, { dateStyle: 'medium', timeStyle: 'short' })
  return <WorkspacePanel title={t('audit')} detail={t('auditScope')}>
    <WorkspaceRead reading={reading} empty={t('noAudit')} reset={pager.page > 1 ? pager.reset : undefined}>
      {page => <ol className="gg-team-workspace-list gg-team-workspace-audit">{page.rows.map(event => <li key={event.revision}>
        <AuditDescription event={event} />
        <time dateTime={event.occurred_at}>{time.format(new Date(event.occurred_at))}</time>
      </li>)}</ol>}
    </WorkspaceRead>
    <WorkspacePager pager={pager} value={teamWorkspaceValue(reading)} />
  </WorkspacePanel>
}

function AuditDescription({ event }: { event: OrgAudit }) {
  const { t } = useTranslation('teamWorkspace')
  const unknown = t('auditNameUnavailable')
  const placement = event.action === 'assign' || event.action === 'unassign'
  const scope = t(placement ? 'unassigned' : 'root')
  const from = event.old_unit_name || (event.old_unit_id === null ? scope : unknown)
  const to = event.new_unit_name || (event.new_unit_id === null ? scope : unknown)
  return <div className="gg-team-workspace-label">
    <strong>{t('audit_' + event.action)} · {event.target_name || unknown}</strong>
    <small>{t('auditBy', { name: event.actor_name || unknown })}</small>
    {(placement || event.action === 'move') && <small>{t('auditMove', { from, to })}</small>}
    <details className="gg-team-workspace-audit-refs">
      <summary>{t('auditReferences')}</summary>
      <small>{t('revision', { version: event.revision })}</small>
      <small>{t('auditActorRef', { id: event.actor_member_id })}</small>
      <small>{t('eventTarget', { id: event.target_id })}</small>
      {(event.old_unit_id || event.new_unit_id) && <small>{t('auditMove', { from: event.old_unit_id ?? scope, to: event.new_unit_id ?? scope })}</small>}
    </details>
  </div>
}
