import { resourceOfferLabel } from '@/lib/usage/resourceOffer'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { edition } from '@gugu/edition/renderer'
import { metadataSeparator } from '@/i18n/format'
import { openShellSettings } from '@renderer/lib/open-shell-settings'
import { membershipSettingsSection } from '@/lib/billing/settingsDestination'
import { requestLimitsReveal } from '@/lib/usage/limitsReveal'
import { persistentNotices, useNotice } from '@/lib/notices'
import { UI_EVENTS } from '@/lib/uiEvents'
import { useAgentLimit, useLimitUsage } from '@/lib/usage/useLimitItems'
import { useResourcePricing } from '@/lib/usage/useResourcePricing'
import { useCapability } from '@/lib/installationCapabilities'
import { useAuth } from '@/store/auth'
import { Button } from '../ui/Button'
import { useHomeLimitKeys } from './useHomeLimitKeys'
import { AgentArchiveList } from './AgentArchiveList'
import './creation-capacity.css'

type Limit = ReturnType<typeof useAgentLimit>
const GROUPS = ['groups_per_user']

function WarningCard({ id, testId, title, shared, matter }: {
  id: string; testId: string; title: string; shared: boolean; matter?: string
}) {
  const { t } = useTranslation('contacts')
  const billing = useCapability('billing')
  const { user } = useAuth()
  // An organization keeps its limits on the team usage page: its pooled ones, and those of an account of its own, which
  // has no membership page to show them.
  const team = shared || edition.account.isManaged(user)
  useNotice(id, {
    ongoing: true, tier: 'warning', title, matter, testId,
    // Without billing there is no plan and no limits section to open; the sentence says it all.
    action: !team && !billing ? undefined : {
      label: t(team ? 'creationLimit.usage' : 'creationLimit.limits'),
      onClick: () => {
        persistentNotices.close(id)
        if (team) window.dispatchEvent(new CustomEvent(UI_EVENTS.openOrganization, { detail: { section: 'usage' } }))
        else {
          requestLimitsReveal()
          openShellSettings(membershipSettingsSection())
        }
      },
    },
  })
  return null
}

export function PhoneHomeWarning() {
  const limit = useAgentLimit(true, true, useHomeLimitKeys())
  return <><AgentWarning limit={limit} /><GroupWarning /></>
}

/** The home card for the groups a person made, shown when the server says they are near the limit. */
export function GroupWarning() {
  const { t } = useTranslation('contacts')
  const usage = useLimitUsage(useHomeLimitKeys() ?? GROUPS)
  const item = usage?.items.find(row => row.key === 'groups_per_user')
  if (!item?.warning || item.observe_only || item.limit === null || item.used + item.reserved >= item.limit) return null
  return <WarningCard id="resource-group-near" testId="group-limit-warning" matter={usage?.evaluated_at} shared={item.shared}
    title={t('creationLimit.groupsNearNotice', { used: item.used + item.reserved, limit: item.limit })} />
}

function AgentWarning({ limit: { item, evaluatedAt } }: { limit: Limit }) {
  const { t } = useTranslation('contacts')
  if (!item?.warning || item.observe_only || item.limit === null || item.used + item.reserved >= item.limit) return null
  const label = t(item.shared ? 'creationLimit.sharedAgent' : 'creationLimit.agent')
  return <WarningCard id="resource-agent-near" testId="agent-limit-warning" matter={evaluatedAt} shared={item.shared}
    title={t('creationLimit.near', { label, used: item.used + item.reserved, limit: item.limit })} />
}

/** Only a successful reread can say that the person can create again. */
export function AgentCapacity({ limit, refusal, onArchived }: { limit: Limit; refusal?: string | null; onArchived?: () => void }) {
  const { t } = useTranslation('contacts')
  const [archived, setArchived] = useState(false)
  const { item, full } = limit
  useEffect(() => {
    if (!archived || full) return
    const timer = window.setTimeout(() => setArchived(false), 5000)
    return () => window.clearTimeout(timer)
  }, [archived, full])
  if (!item || item.observe_only || item.limit === null) return null
  const counts = { label: t(item.shared ? 'creationLimit.sharedAgent' : 'creationLimit.agent'),
    used: item.used + item.reserved, limit: item.limit }
  if (!full) return archived && !item.warning
    ? <div className="gg-creation-limit" data-agent="" role="status">{t('creationLimit.freed', counts)}</div>
    : <AgentWarning limit={limit} />
  return <AgentFull shared={item.shared} refusal={refusal}
    title={t(counts.used > counts.limit ? 'creationLimit.over' : 'creationLimit.full', counts)}
    onArchived={() => { setArchived(true); onArchived?.() }} />
}

function AgentFull({ title, shared, refusal, onArchived }: { title: string; shared: boolean; refusal?: string | null; onArchived: () => void }) {
  const { t } = useTranslation('contacts')
  const [expanded, setExpanded] = useState(false)
  const pricing = useResourcePricing()
  return <div className="gg-creation-limit" data-agent="" data-testid="agent-capacity">
    <div role={refusal ? 'alert' : 'status'}>
      {refusal ? <div>{refusal}</div> : title}
      <Button variant="ghost" size="sm" className="gg-creation-action" aria-expanded={expanded}
        data-testid="open-agent-archive" onClick={() => setExpanded(!expanded)}>{t('creationLimit.archive')}</Button>
      {!shared && pricing ? <>
        {refusal ? metadataSeparator() : t('creationLimit.or')}
        <a className="gg-creation-action" href={pricing} target="_blank" rel="noreferrer">{t('creationLimit.team', { label: resourceOfferLabel() })}</a>
        {!refusal && t('creationLimit.end')}
      </> : !refusal && t('creationLimit.archiveHint')}
    </div>
    {expanded && <AgentArchiveList onArchived={onArchived} />}
  </div>
}
