import { useEffect, useMemo, useRef, useState } from 'react'
import { replica, retryOf, useReplica, type Reading } from '../../lib/replica'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import type { CreditUsageDay } from '@gugu/core/shared/usage/dailyUsage'
import { formatNumber } from '@/i18n'
import { formatUsageCredits, useSpendingPower } from '../../lib/billing'
import { useAuth } from '../../store/auth'
import { type DayRange } from '../../lib/usage/derive'
import { creditAmounts } from '../../lib/usage/charts'
import { fetchLedgerPage, type LedgerRow } from '../../lib/usage/cloud'
import { Button } from '../ui/Button'
import { Field } from '../ui/Field'
import { AwaitingNetwork } from '../connection/LinkDown'
import { plain, stamp } from './format'
import { EmptyRows, ModelBadge, Pagination } from './UsageParts'
import { ConsumptionCard, ModelAnalysisCard } from './UsageChartCards'
import type { Loadable } from './useUsageData'
import { ReadFailed } from '@/components/ui/ReadFailed'
import { useMobileShell } from '@/hooks/useMobileShell'
import { messageForUser } from '@/lib/userFacingError'

const EMPTY: CreditUsageDay[] = []

/** Account consumption follows the page period; balances and membership belong in subscriptions. */
export function UsageCredits({ credits, range }: {
  credits: Loadable<CreditUsageDay[]>
  range: DayRange
}) {
  const { t } = useTranslation('settings')
  const { failure, saidAbove } = useRecordsFailure(credits)
  const rows = credits.status === 'ready' ? credits.value : EMPTY
  const [creditValues, requestValues] = useMemo(() => [creditAmounts(rows, 'credits'), creditAmounts(rows, 'requests')] as const, [rows])
  return <section className="gg-usage-section" data-testid="usage-credits">
    {credits.status === 'loading' && <AwaitingNetwork><div className="gg-usage-skeleton gg-usage-bars" data-testid="usage-credits-loading" /></AwaitingNetwork>}
    {failure && <ReadFailed kind="block" data-testid="usage-credit-bars-error" message={t('credits.activityError', { error: failure.error })} onRetry={failure.retry} />}
    {credits.status === 'ready' && (
      <>
        <ConsumptionCard amounts={creditValues} range={range} format={formatUsageCredits} testId="usage-consumption" />
        <ModelAnalysisCard amounts={requestValues} range={range} kind="calls" format={(n: number) => plain(n)} testId="usage-model-calls" />
      </>
    )}
    <Ledger range={range} saidAbove={saidAbove} />
  </section>
}

/** A phone says the records could not be read once, above the list, and that one tap reads both. */
function useRecordsFailure(credits: Loadable<CreditUsageDay[]>) {
  const mobile = useMobileShell()
  if (credits.status !== 'error') return { failure: null, saidAbove: false }
  const { error, retry } = credits
  return { failure: { error, retry: mobile ? () => Promise.all([retry?.(), ledgerPage.refresh()]) : retry }, saidAbove: mobile }
}

/** Query the usage ledger by model and page, with the exact total. */
const ledgerPage = replica({
  name: 'usageLedgerPage',
  scope: 'account',
  read: (_userId, page: number, pageSize: number, model: string | null, from: string, to: string, _creditVersion: string | null) =>
    fetchLedgerPage({ page, pageSize, model, range: { from, to } }),
  // The page the section opens on stays with the account (reopening Usage draws it at once); a page browsed to or a model
  // picked is let go five minutes after it is left.
  keep: (page, _pageSize, model) => (page === 1 && model === null ? Infinity : 5 * 60_000),
})

function Ledger({ range, saidAbove }: { range: DayRange; saidAbove: boolean }) {
  const { user } = useAuth()
  const { creditVersion, activityRevision } = useSpendingPower(user)
  // 新扣了一笔:当前这页就地重读,❌ 整张表退回骨架。积分单位换了:那是另一份读数。
  const seen = useRef<number | null>(null)
  useEffect(() => {
    if (seen.current !== null && seen.current !== activityRevision) void ledgerPage.refresh()
    seen.current = activityRevision
  }, [activityRevision])
  return user ? <LedgerRows key={user.id} range={range} creditVersion={creditVersion} saidAbove={saidAbove} /> : null
}

type LedgerPage = Awaited<ReturnType<typeof fetchLedgerPage>>

function ledgerDisplay(reading: Reading<LedgerPage>, latest: LedgerPage | null) {
  const error = reading.state === 'error' ? messageForUser(reading.error) : null
  const rows = error === null ? latest?.rows ?? null : null
  const total = latest?.total ?? 0
  const busy = reading.state === 'unknown'
  const showSkeleton = rows === null && error === null
  const empty = rows !== null && rows.length === 0
  return { error, rows, total, busy, showSkeleton, empty }
}

function ledgerDataRows(rows: LedgerRow[] | null, t: TFunction<'settings'>) {
  return rows?.map((row) => (
    <tr key={row.id}>
      <td data-field="time" data-label={t('usage.na.colTime')}>
        <div className="na-cell-stack">
          <span className="na-mono-xs">{stamp(row.created_at)}</span>
          <span className="na-type">{t('usage.na.typeConsume')}</span>
        </div>
      </td>
      <td data-field="model" data-label={t('usage.na.colModel')}>{row.model ? <ModelBadge model={row.model} /> : <span className="gg-usage-muted">{t('credits.modelUsage')}</span>}</td>
      <td data-field="tokens" data-label={t('usage.na.inputOutputTokens')}>
        <div className="na-cell-stack">
          <span className="na-mono-xs">{`${formatNumber(row.input_tokens)} / ${formatNumber(row.output_tokens)}`}</span>
          {/* 缓存行:读 ↓、写 ↑,为 0 的那项不写。 */}
          {(row.cache_read_tokens > 0 || row.cache_creation_tokens > 0) && (
            <span className="na-sub-meta" data-testid="usage-ledger-cache">
              {[t('usage.na.cache'),
                row.cache_read_tokens > 0 && `↓ ${formatNumber(row.cache_read_tokens)}`,
                row.cache_creation_tokens > 0 && `↑ ${formatNumber(row.cache_creation_tokens)}`,
              ].filter(Boolean).join(' ')}
            </span>
          )}
        </div>
      </td>
      <td data-field="cost" data-label={t('usage.na.colCost')}><span className="na-cost">{formatUsageCredits(row.credits_charged)}</span></td>
    </tr>
  ))
}

/** The list's own failure; a phone that has said it above draws none here. */
function LedgerFailure({ error, saidAbove, onRetry }: { error: string | null; saidAbove: boolean; onRetry?: () => Promise<void> }) {
  const { t } = useTranslation('settings')
  if (error === null || saidAbove) return null
  return <ReadFailed kind="block" data-testid="usage-ledger-error" message={t('credits.activityError', { error })} onRetry={onRetry} />
}

function LedgerRows({ range, creditVersion, saidAbove }: { range: DayRange; creditVersion: string | null; saidAbove: boolean }) {
  const { t } = useTranslation('settings')
  const [draft, setDraft] = useState('')
  const [model, setModel] = useState<string | null>(null)
  const [page, setPage] = useState(1)
  const [pageRange, setPageRange] = useState({ from: range.from, to: range.to })
  // 时段变化只重置页码,模型筛选和每页行数保持。调整发生在同组件渲染内,不提交旧页的查询。
  if (pageRange.from !== range.from || pageRange.to !== range.to) {
    setPageRange({ from: range.from, to: range.to })
    setPage(1)
  }
  const [pageSize, setPageSize] = useState(20)
  const reading = useReplica(ledgerPage, [page, pageSize, model, range.from, range.to, creditVersion])
  // Keep the last page during loading. On failure keep only its total for navigation.
  const [shown, setShown] = useState<LedgerPage | null>(null)
  const result = reading.state === 'value' ? reading.value : null
  if (result && result !== shown) setShown(result)
  const { error, rows, total, busy, showSkeleton, empty } = ledgerDisplay(reading, result ?? shown)
  // 翻到了已经不存在的页(别处刚删过数据、或换了每页行数)→ 退到最后一页。
  if (result && page > Math.max(1, Math.ceil(result.total / pageSize))) setPage(Math.max(1, Math.ceil(result.total / pageSize)))

  const table = (
    <div className="na-table-wrap gg-settings-surface" data-busy={busy && rows !== null ? '' : undefined}>
      <table className="na-table na-table--ledger" data-testid="usage-ledger-rows">
        <thead>
          <tr>
            <th>{t('usage.na.colTime')}</th><th>{t('usage.na.colModel')}</th><th>{t('usage.na.colTokens')}</th><th>{t('usage.na.colCost')}</th>
          </tr>
        </thead>
        <tbody>
          {showSkeleton && Array.from({ length: 5 }, (_, i) => (
            <tr key={i} className="na-skel-row">{[0, 1, 2, 3].map((c) => <td key={c}><div className="na-skel" /></td>)}</tr>
          ))}
          {ledgerDataRows(rows, t)}
        </tbody>
      </table>
      {empty && <EmptyRows title={t('usage.na.empty')} hint={model ? t('usage.na.emptyHint') : undefined} />}
    </div>
  )
  return (
    <div className="grid gap-[var(--spacing-md)]" data-testid="usage-ledger">
      <div className="gg-usage-caption">{t('usage.na.logs')}</div>
      <form className="na-filter gg-settings-surface" onSubmit={(e) => { e.preventDefault(); setModel(draft.trim() || null); setPage(1) }}>
        <Field.Input className="na-input" value={draft} onChange={(e) => setDraft(e.target.value)} placeholder={t('usage.na.modelName')}
          aria-label={t('usage.na.modelName')} data-testid="usage-ledger-model" />
        <Button variant="secondary" size="md" onClick={() => { setDraft(''); setModel(null); setPage(1) }} data-testid="usage-ledger-reset">{t('usage.na.reset')}</Button>
        <Button type="submit" variant="primary" size="md" data-testid="usage-ledger-search">{t('usage.na.search')}</Button>
      </form>
      <LedgerFailure error={error} saidAbove={saidAbove} onRetry={retryOf(reading)} />
      {showSkeleton ? <AwaitingNetwork>{table}</AwaitingNetwork> : table}
      {(rows !== null || error !== null) && total > 0 && (
        <Pagination page={page} pageSize={pageSize} total={total} onPage={setPage}
          onPageSize={(size) => { setPageSize(size); setPage(1) }} />
      )}
    </div>
  )
}
