import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import { Field } from '@/components/ui/Field'
import { formatCredits, useSpendingPower } from '@/lib/billing'
import { useAuth } from '@/store/auth'
import type { Order } from './Checkout'
import { yuan } from './money'
import { PayFoot } from './parts'

/** Shortcuts into the amount, which the buyer types freely. The same ones as the web panel's. */
const QUICK_AMOUNTS = [29.9, 99.9, 299]
/** pay-create's own limits. */
const MIN_CNY = 1
const MAX_CNY = 100000

export function TopupPicker({ onOrder }: { onOrder: (order: Order) => void }) {
  const { t } = useTranslation('purchase')
  const { user } = useAuth()
  const rate = useSpendingPower(user).membership?.topupCreditsPerCny
  const [text, setText] = useState(String(QUICK_AMOUNTS[0]))
  const typed = Number(text.trim())
  const amount = text.trim() && typed >= MIN_CNY && typed <= MAX_CNY ? Number(typed.toFixed(2)) : null
  const credits = amount !== null && rate !== undefined ? formatCredits(Number((amount * Number(rate)).toFixed(2))) : null
  return (
    <>
      <Field.Root>
        <Field.Label>{t('amount')}</Field.Label>
        <Field.Input value={text} inputMode="decimal" data-testid="purchase-amount" onChange={event => setText(event.target.value)} />
      </Field.Root>
      <div className="mt-2 flex flex-wrap gap-2" role="group" aria-label={t('quickAmounts')}>
        {QUICK_AMOUNTS.map(value => <Button key={value} size="sm" aria-pressed={amount === value}
          variant={amount === value ? 'secondary' : 'ghost'} onClick={() => setText(String(value))}>{yuan(value)}</Button>)}
      </div>
      <p className="mb-1">{amount === null ? <span role="alert" className="text-[var(--danger-fg)]">{t('amountRange', { min: yuan(MIN_CNY), max: yuan(MAX_CNY) })}</span>
        : credits !== null && t('youGet', { credits })}</p>
      <p className="m-0 text-[length:var(--font-caption)] text-[var(--muted-fg)]">{t('topupNote')}</p>
      <PayFoot label={t('topupAccount')} action={t('pay', { amount: amount === null ? '' : yuan(amount) })} disabled={amount === null}
        onPay={() => onOrder({
          item: { kind: 'topup', amountCny: amount! },
          rows: [[t('item'), t('topupItem')], ...(credits === null ? [] : [[t('receive'), t('creditsAmount', { credits })] as const])],
          paid: t('paidTopup'),
          accountLabel: t('topupAccount'),
        })} />
    </>
  )
}
