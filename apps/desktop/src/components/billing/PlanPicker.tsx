import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import { ReadFailed } from '@/components/ui/ReadFailed'
import { Unknown } from '@/components/ui/Unknown'
import { formatCredits, useSpendingPower } from '@/lib/billing'
import { purchasePlans, subscriptionQuote } from '@/lib/billing/payment'
import { refreshFailure, retryOf, useReplica, valueOf } from '@/lib/replica'
import { useAuth } from '@/store/auth'
import type { Order } from './Checkout'
import { tierName, yuan } from './money'
import { PayFoot } from './parts'

const PERIODS = [[1, 'monthly'], [3, 'quarterly'], [12, 'annual']] as const
const TIERS = ['plus', 'pro', 'max'] as const
type Tier = (typeof TIERS)[number]

export function PlanPicker({ onOrder }: { onOrder: (order: Order) => void }) {
  const { t } = useTranslation('purchase')
  const { user } = useAuth()
  const plans = useReplica(purchasePlans, [])
  const { membership } = useSpendingPower(user)
  const [chosen, choose] = useState<Tier | null>(null)
  const [months, setMonths] = useState(1)
  // A running subscription may be renewed or upgraded: going down would mean paying money back.
  const current = membership?.expiresAt ? membership : null
  const offered = (valueOf(plans) ?? []).flatMap(plan => {
    const tier = TIERS.find(name => name === plan.tierKey)
    return tier && plan.purchasable && Number(plan.monthlyPriceCny) >= Number(current?.monthlyPriceCny ?? 0) ? [{ ...plan, tier }] : []
  })
  const selected = offered.find(plan => plan.tier === chosen) ?? offered.find(plan => plan.tier === current?.tier) ?? offered[0]
  const quoteReading = useReplica(subscriptionQuote, selected ? [selected.tier, months] : null)
  // Only a quote read just now can be agreed to: one kept from before a failed read may miss the upgrade credit.
  const quoteFailed = refreshFailure(quoteReading)
  const quote = quoteFailed ? undefined : valueOf(quoteReading)

  const failed = refreshFailure(plans)
  if (failed) return <ReadFailed kind="page" message={t('pricesFailed')} onRetry={retryOf(plans) ?? (() => {})} />
  if (!selected) return <Unknown className="h-40 w-full" />
  return (
    <>
      <div role="radiogroup" aria-label={t('membership')} className="grid gap-3 min-[720px]:grid-cols-3">
        {offered.map(plan => (
          <Button key={plan.tier} role="radio" aria-checked={plan === selected} variant="option" size="option"
            className="flex-col items-start gap-1 whitespace-normal text-left font-normal" onClick={() => choose(plan.tier)}>
            <span className="flex items-center gap-2 font-semibold">{tierName(plan.tier)}
              {current?.tier === plan.tier && <small className="font-normal text-[var(--muted-fg)]">{t('current')}</small>}</span>
            <span className="text-[length:var(--font-caption)] text-[var(--muted-fg)]">{t(`fit.${plan.tier}`)}</span>
            <span className="text-[length:var(--font-size-xl)] font-semibold">{yuan(Number(plan.monthlyPriceCny))}
              <small className="text-[length:var(--font-caption)] font-normal text-[var(--muted-fg)]"> {t('perMonth')}</small></span>
            <span className="text-[length:var(--font-caption)] text-[var(--muted-fg)]">
              {t('perPeriod', { credits: formatCredits(plan.periodCredits), days: Math.round(plan.periodHours / 24) })}</span>
          </Button>
        ))}
      </div>
      <h3 className="mb-2 mt-4 text-[length:var(--font-body)] font-semibold">{t('period')}</h3>
      <div role="radiogroup" aria-label={t('period')} className="flex gap-1">
        {PERIODS.map(([value, key]) => <Button key={value} role="radio" aria-checked={months === value} size="sm"
          variant={months === value ? 'secondary' : 'ghost'} onClick={() => setMonths(value)}>{t(key)}</Button>)}
      </div>
      {quote?.isUpgrade && quote.creditCny > 0 && current && <p className="text-[var(--text-secondary)]">
        {t('upgradeLine', { from: tierName(current.tier as Tier), list: yuan(quote.listCny), credit: yuan(quote.creditCny), payable: yuan(quote.payableCny) })}</p>}
      {quoteFailed && <ReadFailed kind="block" message={t('quoteFailed')} onRetry={retryOf(quoteReading) ?? (() => {})} />}
      {/* Until the server has said what this costs, there is nothing to agree to. */}
      <PayFoot label={t('account')} action={t('pay', { amount: quote ? yuan(quote.payableCny) : '' })} disabled={!quote}
        onPay={() => onOrder({
          item: { kind: 'subscription', planId: selected.tier, months },
          rows: [[t('item'), t('planItem', { tier: tierName(selected.tier) })], [t('period'), t('months', { count: months })],
            ...(quote?.isUpgrade && quote.creditCny > 0 ? [[t('upgradeCredit'), `−${yuan(quote.creditCny)}`] as const] : [])],
          accountLabel: t('account'),
        })} />
    </>
  )
}
