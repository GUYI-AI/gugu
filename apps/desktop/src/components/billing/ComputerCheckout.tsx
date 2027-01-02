// Paying for a cloud computer, new or renewed: what it is comes from the account's own offers.
import { useTranslation } from 'react-i18next'
import { ReadFailed } from '@/components/ui/ReadFailed'
import { Unknown } from '@/components/ui/Unknown'
import { myCloudComputer, useMyCloudComputer } from '@/lib/billing/myCloudComputer'
import { cloudComputer } from '@/lib/devices/cloudComputer'
import { refreshFailure, retryOf, valueOf } from '@/lib/replica'
import '@/i18n/registerCloudComputersCatalog'
import { usePlanWords } from '@/components/cloudComputer/words'
import { Checkout } from './Checkout'

export function ComputerCheckout({ planId, onPaid, onDone }: { planId: string; onPaid?: () => void; onDone: () => void }) {
  const { t } = useTranslation('purchase')
  const words = usePlanWords()
  const reading = useMyCloudComputer()
  const billing = valueOf(reading)
  // A failed reread keeps the checkout: replacing it would drop the order its code is waiting on.
  if (!billing) return refreshFailure(reading)
    ? <ReadFailed kind="page" message={t('pricesFailed')} onRetry={retryOf(reading) ?? (() => {})} />
    : <Unknown className="h-40 w-full" />
  const offer = billing.onSale.find(one => one.planId === planId)
  return (
    <Checkout onDone={onDone} onPaid={() => {
      // Delivery starts when the money arrives: both pages ask now rather than at their next turn.
      void myCloudComputer.refresh()
      void cloudComputer.refresh()
      onPaid?.()
    }} order={{
      item: { kind: 'cloud_computer', planId },
      rows: [[t('item'), t('computerItem', { name: words.name(planId) })],
        ...(offer ? [[t('period'), t('days', { count: offer.periodDays })] as const] : [])],
      accountLabel: t('account'),
    }} />
  )
}
