import { useTranslation } from 'react-i18next'
import { useCursorPage } from '@gugu/edition-api/lib/replicaPages'
import { RefreshFailed } from '@gugu/edition-api/components/ui/RefreshFailed'
import { Button } from '@gugu/edition-api/components/ui/Button'
import { SectionLabel } from '@gugu/edition-api/components/ui/SectionLabel'
import { CursorPager, EmptyRows, StatStrip } from '@gugu/edition-api/components/usage/UsageParts'
import { stamp } from '@gugu/edition-api/components/usage/format'
import { Gauge, Shield, WalletCards } from '@gugu/edition-api/lib/icons'
import { formatCredits } from '@gugu/edition-api/lib/billing/spendingPowerCopy'
import { teamUsagePage } from './replicas'
import { useTeamSession } from './context'
import { TeamReadingState } from './TeamPrimitives'
import { teamFailureCopy } from './copy'
import { openTeamPage } from './navigation'
import './team.css'

/**
 * The usage page's credits block for a team account, in the page's own parts: this month used against my cap,
 * then what used it. The month is the team's, so the page's time range does not apply here.
 */
export function TeamUsageCredits({ panel = false }: { panel?: boolean }) {
  const { t, i18n } = useTranslation('team'), { t: ts } = useTranslation('settings')
  const session = useTeamSession(), context = session.context
  const list = useCursorPage(teamUsagePage, session.status === 'ready' && context ? [context.team_id, context.scope.label] : null,
    page => page.next_cursor)
  if (list.first.state !== 'value') return <TeamReadingState reading={list.first} />
  const usage = list.first.value, shown = list.current, cap = usage.cap_credits
  const month = new Intl.DateTimeFormat(i18n.resolvedLanguage, { month: 'long', timeZone: 'Asia/Shanghai' }).format(new Date(usage.scope.starts_at))
  return <section className="gg-usage-section" data-testid="team-usage">
    <SectionLabel trailing={<span className="gg-usage-caption">{month}</span>}>{t('thisMonth')}</SectionLabel>
    <RefreshFailed reading={list.first} />
    {list.page > 1 && <RefreshFailed reading={shown} />}
    {usage.stop_reason && <div className="gg-team-usage-stop">
      <span className="gg-usage-muted" role="status">{teamFailureCopy(usage.stop_reason, t)}</span>
      <Button size="sm" onClick={() => openTeamPage('members')}>{t('contactAdmin')}</Button>
    </div>}
    <StatStrip testId="team-usage-month" items={[
      { key: 'used', title: t('monthUsed'), value: formatCredits(usage.used_credits), icon: <WalletCards />, tone: 'success' },
      { key: 'cap', title: t('myCap'), value: cap === null ? t('usedUncapped') : formatCredits(cap), icon: <Shield />, tone: 'info' },
      { key: 'left', title: t('monthLeft'), value: cap === null ? '—' : formatCredits(usage.headroom_credits ?? cap), icon: <Gauge />, tone: 'warning' },
    ]} />
    <div className="gg-usage-caption">{t('usageRecords')}</div>
    <div className="na-table-wrap gg-settings-surface">
      <table className="na-table na-table--ledger" data-testid="team-usage-records">
        <thead><tr><th>{ts('usage.na.colTime')}</th><th>{ts('usage.na.colCost')}</th></tr></thead>
        <tbody>{shown.state === 'value' && shown.value.records.map(row => <tr key={row.id}>
          <td data-label={ts('usage.na.colTime')}><div className="na-cell-stack">
            <span className="na-mono-xs">{stamp(row.occurred_at)}</span><span className="na-type">{row.label}</span>
          </div></td>
          <td data-label={ts('usage.na.colCost')}><span className="na-cost">{formatCredits(row.credits)}</span></td>
        </tr>)}</tbody>
      </table>
      {shown.state === 'value' ? shown.value.records.length === 0 && <EmptyRows title={t('noUsage')} /> : <TeamReadingState reading={shown} />}
    </div>
    <CursorPager page={list.page} previous={list.previous} next={list.next} />
    {!panel && <span className="gg-usage-caption">{t('usageFootnote')}</span>}
  </section>
}
