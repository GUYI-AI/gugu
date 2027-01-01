// The payment sheet of a personal account, a dialog on a computer and a page on a phone: pick a plan or an amount of
// credits, then pay. A cloud computer comes in already picked.
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import { Sheet } from '@/components/ui/Sheet'
import { ChevronLeft, X } from '@/lib/icons'
import type { PurchaseTarget } from '@/lib/billing/openPurchase'
import '@/i18n/registerPurchaseCatalog'
import { Checkout, type Order } from './Checkout'
import { ComputerCheckout } from './ComputerCheckout'
import { PlanPicker } from './PlanPicker'
import { TopupPicker } from './TopupPicker'

type Tab = 'plans' | 'topup'

export function PurchaseSheet({ target, onClose }: { target: PurchaseTarget; onClose: () => void }) {
  const { t } = useTranslation('purchase')
  const [tab, setTab] = useState<Tab>('tab' in target ? target.tab : 'plans')
  const [order, setOrder] = useState<Order | null>(null)
  const title = t(order || 'computer' in target ? 'checkout' : 'title')
  return (
    <Sheet onClose={onClose} fullScreenMobile focusFrame desktopWidth="680px" desktopMaxHeight="calc(100dvh - 64px)"
      zIndex="var(--z-settings)" ariaLabel={title} testId="purchase-sheet" closeOnBackdrop={!order && !('computer' in target)}>
      <header className="flex shrink-0 items-center gap-2 px-5 py-3 pt-[max(12px,env(safe-area-inset-top))]">
        {order && <Button variant="ghost" size="sm" aria-label={t('back')} onClick={() => setOrder(null)}><ChevronLeft className="size-4" aria-hidden /></Button>}
        <h2 className="m-0 flex-1 text-[length:var(--font-title)] font-semibold">{title}</h2>
        <Button variant="ghost" size="sm" aria-label={t('close')} onClick={onClose}><X className="size-4" aria-hidden /></Button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-[max(20px,env(safe-area-inset-bottom))]">
        {'computer' in target
          ? <ComputerCheckout planId={target.computer} onPaid={target.onPaid} onDone={onClose} />
          : order
            ? <Checkout order={order} onDone={onClose} />
            : <>
              <div className="mb-4 flex gap-1" role="tablist">
                {(['plans', 'topup'] as const).map(value => <Button key={value} role="tab" aria-selected={tab === value} size="sm"
                  variant={tab === value ? 'secondary' : 'ghost'} onClick={() => setTab(value)}>{t(value === 'plans' ? 'membership' : 'credits')}</Button>)}
              </div>
              {tab === 'plans' ? <PlanPicker onOrder={setOrder} /> : <TopupPicker onOrder={setOrder} />}
            </>}
      </div>
    </Sheet>
  )
}
