import { useTranslation } from 'react-i18next'
import { useReplicaPages } from '@/lib/replicaPages'
import { RefreshFailed } from '@/components/ui/RefreshFailed'
import { Button } from '@/components/ui/Button'
import { SettingsGroup, SettingsNote, SettingsPage } from '@/components/settings/SettingsPrimitives'
import { formatCredits } from '@/lib/billing/spendingPowerCopy'
import { creditUnits } from '@gugu/core/billing/creditAmount'
import { teamUsagePage } from './replicas'
import { useTeamSession } from './context'
import { TeamReadingState } from './TeamPrimitives'
import { teamFailureCopy } from './copy'
import { openTeamPage } from './navigation'

/** A team member's own month: used, the cap when there is one, and what used it — one card. */
export function TeamSettingsUsage() {
  const { t, i18n } = useTranslation('team')
  const session = useTeamSession(), context = session.context
  const list = useReplicaPages(teamUsagePage, session.status === 'ready' && context ? [context.team_id, context.scope.label] : null,
    page => page.next_cursor)
  if (list.first.state !== 'value') return <TeamReadingState reading={list.first} />
  const usage = list.first.value, records = list.pages.flatMap(page => page.records), cap = usage.cap_credits
  const zone = { timeZone: 'Asia/Shanghai' } as const
  const date = new Intl.DateTimeFormat(i18n.resolvedLanguage, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', ...zone })
  const month = new Intl.DateTimeFormat(i18n.resolvedLanguage, { month: 'long', ...zone }).format(new Date(usage.scope.starts_at))
  return <SettingsPage>
    <SettingsGroup presentation="summary" title={t('thisMonth')} actions={<span className="gg-team-count">{month}</span>}
      footer={<SettingsNote>{t('usageFootnote')}</SettingsNote>}>
      <RefreshFailed reading={list.first} />
      {usage.stop_reason && <div className="gg-team-usage-stop">
        <SettingsNote tone="danger" role="status">{teamFailureCopy(usage.stop_reason, t)}</SettingsNote>
        <Button size="sm" onClick={() => openTeamPage('directory')}>{t('contactAdmin')}</Button>
      </div>}
      <div className="gg-team-balance"><div><strong>{formatCredits(usage.used_credits)}</strong>
        {cap === null && <SettingsNote>{t('usedUncapped')}</SettingsNote>}</div>
        {cap !== null && <span className="gg-team-count">{t('usageLeft', { left: formatCredits(usage.headroom_credits ?? cap), cap: formatCredits(cap) })}</span>}
      </div>
      {cap !== null && <progress className="gg-team-usage-meter" aria-label={t('monthUsed')}
        value={creditUnits(cap) === 0n ? 1 : Math.min(1, Number(usage.used_credits) / Number(cap))} max={1} />}
      <div className="gg-team-lines">
        {records.length ? records.map(row => <div className="gg-team-line" key={row.id}>
          <span>{row.label}</span><span>{date.format(new Date(row.occurred_at))}</span><span>{formatCredits(row.credits)}</span>
        </div>) : <span className="gg-team-line">{t('noUsage')}</span>}
        {list.moreFailed && <RefreshFailed reading={list.moreFailed} />}
        {(list.more || list.loadingMore) && <Button variant="ghost" size="sm" disabled={list.loadingMore} onClick={() => list.more?.()}>{t('more')}</Button>}
      </div>
    </SettingsGroup>
  </SettingsPage>
}
