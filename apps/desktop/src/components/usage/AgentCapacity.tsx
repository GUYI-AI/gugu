import { resourceOfferLabel } from '@/lib/usage/resourceOffer'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { metadataSeparator } from '@/i18n/format'
import { openShellSettings } from '@renderer/lib/open-shell-settings'
import { persistentNotices, useNotice } from '@/lib/notices'
import { UI_EVENTS } from '@/lib/uiEvents'
import { useAgentLimit } from '@/lib/usage/useLimitItems'
import { useResourcePricing } from '@/lib/usage/useResourcePricing'
import { Button } from '../ui/Button'
import { AgentArchiveList } from './AgentArchiveList'
import './creation-capacity.css'

type Limit = ReturnType<typeof useAgentLimit>
const WARNING = 'resource-agent-near'

function WarningCard({ title, shared, matter }: { title: string; shared: boolean; matter?: string }) {
  const { t } = useTranslation('contacts')
  useNotice(WARNING, {
    ongoing: true, tier: 'warning', title, matter, testId: 'agent-limit-warning',
    action: {
      label: t('creationLimit.usage'),
      onClick: () => {
        persistentNotices.close(WARNING)
        if (shared) window.dispatchEvent(new CustomEvent(UI_EVENTS.openOrganization, { detail: { section: 'usage' } }))
        else openShellSettings('usage')
      },
    },
  })
  return null
}

export function PhoneHomeWarning() {
  const limit = useAgentLimit(true, true)
  return <AgentWarning limit={limit} />
}

function AgentWarning({ limit: { item, evaluatedAt } }: { limit: Limit }) {
  const { t } = useTranslation('contacts')
  if (!item?.warning || item.observe_only || item.limit === null || item.used + item.reserved >= item.limit) return null
  const label = t(item.shared ? 'creationLimit.sharedAgent' : 'creationLimit.agent')
  return <WarningCard matter={evaluatedAt} shared={item.shared}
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
