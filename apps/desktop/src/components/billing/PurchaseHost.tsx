// Holds the one payment sheet of the window; lib/billing/openPurchase asks for it.
import { lazy, Suspense, useEffect, useState } from 'react'
import type { PurchaseTarget } from '@/lib/billing/openPurchase'
import { UI_EVENTS } from '@/lib/uiEvents'

const PurchaseSheet = lazy(() => import('./PurchaseSheet').then(module => ({ default: module.PurchaseSheet })))

export function PurchaseHost() {
  const [target, setTarget] = useState<PurchaseTarget | null>(null)
  useEffect(() => {
    const open = (event: Event) => setTarget((event as CustomEvent<PurchaseTarget>).detail)
    window.addEventListener(UI_EVENTS.openPurchase, open)
    return () => window.removeEventListener(UI_EVENTS.openPurchase, open)
  }, [])
  return target && <Suspense fallback={null}><PurchaseSheet target={target} onClose={() => setTarget(null)} /></Suspense>
}
