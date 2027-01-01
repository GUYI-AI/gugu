import type { ReactNode } from 'react'
import { Button } from '@/components/ui/Button'
import { useAuth } from '@/store/auth'

/** The account the money is for, beside the button that takes the buyer to pay. */
export function PayFoot({ label, action, disabled, onPay }: { label: string; action: ReactNode; disabled?: boolean; onPay: () => void }) {
  const { user } = useAuth()
  return (
    <div className="mt-5 flex flex-col-reverse items-stretch gap-2 min-[720px]:flex-row min-[720px]:items-center min-[720px]:justify-between">
      <span className="break-all text-center text-[length:var(--font-caption)] text-[var(--muted-fg)]">{label} {user?.email || user?.nickname}</span>
      <Button variant="primary" size="xl" disabled={disabled} data-testid="purchase-pay" onClick={onPay}>{action}</Button>
    </div>
  )
}
