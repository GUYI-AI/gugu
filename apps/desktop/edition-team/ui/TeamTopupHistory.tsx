import { useTranslation } from 'react-i18next'
import { useReplicaPages } from '@gugu/edition-api/lib/replicaPages'
import { Button } from '@gugu/edition-api/components/ui/Button'
import { RefreshFailed } from '@gugu/edition-api/components/ui/RefreshFailed'
import { TeamDialog, TeamReadingState } from './TeamPrimitives'
import { teamMoney } from './copy'
import { teamTopupOrdersPage } from './replicas'
import type { TeamTopupRecord } from '../domain/types'

/** Top-ups as lines: when, how much, what it cost; the state only when the money did not simply arrive. */
export function TopupRows({ orders }: { orders: TeamTopupRecord[] }) {
  const { t, i18n } = useTranslation('team')
  const date = new Intl.DateTimeFormat(i18n.resolvedLanguage, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Shanghai' })
  return <>{orders.map(order => <div className="gg-team-line" key={order.out_trade_no}>
    <span>{date.format(new Date(order.created_at))}{order.status !== 'paid' && ` ${t(order.status === 'refunded' ? 'orderRefunded' : 'orderPartiallyRefunded')}`}</span>
    <span>{t('topupCredits', { count: Number(order.credits) })}</span><span>{teamMoney(order.amount_cny, i18n.language)}</span>
  </div>)}</>
}

export function TopupHistoryDialog({ teamId, onClose }: { teamId: string; onClose: () => void }) {
  const { t } = useTranslation('team')
  const list = useReplicaPages(teamTopupOrdersPage, [teamId, 50], page => page.next_cursor)
  return <TeamDialog title={t('topupHistory')} onClose={onClose}>
    {list.first.state !== 'value' ? <TeamReadingState reading={list.first} />
      : <div className="gg-team-lines"><TopupRows orders={list.pages.flatMap(page => page.orders)} /></div>}
    {list.moreFailed && <RefreshFailed reading={list.moreFailed} />}
    {(list.more || list.loadingMore) && <Button disabled={list.loadingMore} onClick={() => list.more?.()}>{t('more')}</Button>}
  </TeamDialog>
}
