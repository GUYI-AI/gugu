// Paying one thing: at most one order per method, so switching back shows the code already made; every order issued is
// watched, because a buyer may pay an earlier code; watching stops after ten minutes.
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import { Unknown } from '@/components/ui/Unknown'
import { useMobileShell } from '@/hooks/useMobileShell'
import { formatCredits, refreshSpendingPower } from '@/lib/billing'
import {
  createPaymentOrder, hasUsdPrice, paidOrder, paypalPrices, PaymentRefused,
  type PaidOrder, type PaymentOrder, type PaymentRefusal, type PayType, type PurchaseItem,
} from '@/lib/billing/payment'
import { useCapability } from '@/lib/installationCapabilities'
import { Check } from '@/lib/icons'
import { rendererLogger } from '@/lib/log'
import { copyTextWithFeedback } from '@/lib/messages/copyTextWithFeedback'
import { useQrCode } from '@/lib/qrCode'
import { useReplica, valueOf } from '@/lib/replica'
import { useAuth } from '@/store/auth'
import { tierName, yuan } from './money'

export type Order = { item: PurchaseItem; rows: readonly (readonly [string, string])[]; accountLabel: string }

const WATCH_MS = 10 * 60_000
const QR_WIDTH = 392

type Entry = { step: 'creating' } | { step: 'ready'; order: PaymentOrder } | { step: 'error'; reason: PaymentRefusal }

function useOrders(item: PurchaseItem, payType: PayType, onPaid?: () => void) {
  const [entries, setEntries] = useState<Partial<Record<PayType, Entry>>>({})
  const [issued, setIssued] = useState<PaymentOrder[]>([])
  const [expired, setExpired] = useState(false)
  const inFlight = useRef(new Set<PayType>())
  const latest = useRef({ item, onPaid })
  latest.current = { item, onPaid }

  const create = useCallback(async (method: PayType) => {
    if (inFlight.current.has(method)) return
    inFlight.current.add(method)
    const put = (entry: Entry) => setEntries(all => ({ ...all, [method]: entry }))
    put({ step: 'creating' })
    try {
      const order = await createPaymentOrder(latest.current.item, method)
      put({ step: 'ready', order })
      setIssued(all => [...all, order])
    } catch (error) {
      rendererLogger('billing/checkout').warn({ error: String(error), payType: method }, 'order not created')
      put({ step: 'error', reason: error instanceof PaymentRefused ? error.reason : 'failed' })
    } finally {
      inFlight.current.delete(method)
    }
  }, [])

  const ids = issued.map(order => order.id).join(',')
  const found = valueOf(useReplica(paidOrder, ids && !expired ? [ids] : null))
  const order = issued.find(one => one.id === found?.id)
  const paid = found && order ? { ...found, order } : null
  const done = paid !== null
  const delivers = paid?.kind === 'cloud_computer'

  const entry = entries[payType]
  useEffect(() => {
    if (!entry && !expired && !done) void create(payType)
  }, [payType, entry, expired, done, create])

  // Every new order starts the ten minutes again.
  useEffect(() => {
    if (!ids || done) return
    const timer = window.setTimeout(() => setExpired(true), WATCH_MS)
    return () => window.clearTimeout(timer)
  }, [ids, done])

  useEffect(() => {
    if (!done) return
    refreshSpendingPower()
    if (delivers) latest.current.onPaid?.()
  }, [done, delivers])

  return {
    entry, issued, paid, expired,
    retry: () => void create(payType),
    renew: () => { setEntries({}); setIssued([]); setExpired(false) },
  }
}

const openLink = (link: string) => { window.open(link, '_blank', 'noopener,noreferrer') }

function Code({ link, label }: { link: string; label: string }) {
  const image = valueOf(useQrCode(link, QR_WIDTH))
  return image ? <img src={image} alt={label} data-testid="purchase-qr" className="size-[196px] rounded-[var(--radius-control)]" />
    : <Unknown className="size-[196px]" />
}

/** What the buyer does with an order: on a computer scan it; on a phone, which cannot scan itself, hand it over. */
function Pay({ order, payType, amount }: { order: PaymentOrder; payType: PayType; amount: string }) {
  const { t } = useTranslation('purchase')
  const phone = useMobileShell()
  const [copied, setCopied] = useState<{ link: string; ok: boolean } | null>(null)
  const hint = (text: string) => <p className="m-0 text-[length:var(--font-caption)] text-[var(--muted-fg)]">{text}</p>
  if (payType === 'paypal' || order.jump) {
    return <>
      <Button variant="primary" size="xl" className="self-stretch" data-testid="purchase-open" onClick={() => openLink(order.link)}>
        {t(payType === 'paypal' ? 'openPaypal' : 'openPage')}</Button>
      {hint(t('paypalNote'))}
    </>
  }
  const wechat = payType === 'wxpay'
  if (!phone) {
    return <>
      <b>{t(wechat ? 'scanWxpay' : 'scanAlipay', { amount })}</b>
      <Code link={order.link} label={t('qr')} />
      {hint(t('autoUpdate'))}
    </>
  }
  return <>
    {wechat
      ? <Button variant="primary" size="xl" className="self-stretch" data-testid="purchase-copy" onClick={() => {
        void copyTextWithFeedback(order.link)
          .then(() => setCopied({ link: order.link, ok: true }), () => setCopied({ link: order.link, ok: false }))
      }}>{t(copied?.ok && copied.link === order.link ? 'copied' : 'copyLink')}</Button>
      : <Button variant="primary" size="xl" className="self-stretch" data-testid="purchase-open" onClick={() => openLink(order.link)}>{t('openAlipay')}</Button>}
    {copied && !copied.ok && copied.link === order.link && <p className="m-0 select-text break-all">{order.link}</p>}
    {hint(t(wechat ? 'wxpayPhone' : 'orScanAlipay'))}
    <Code link={order.link} label={t('qr')} />
    {hint(wechat ? `${t('orScanWxpay')} ${t('autoUpdate')}` : t('autoUpdate'))}
  </>
}

/** What the payment bought, as the server settled it: an upgrade discount that stopped applying leaves only credits. */
function Paid({ paid, boughtCredits, onDone }: { paid: PaidOrder; boughtCredits: boolean; onDone: () => void }) {
  const { t } = useTranslation('purchase')
  const result = () => {
    if (paid.kind === 'cloud_computer') return t('paidComputer')
    if (paid.kind === 'subscription') return t('paidPlan', { tier: tierName(paid.planId ?? '') })
    return boughtCredits ? t('paidTopup') : t('paidAsCredits', { credits: formatCredits(paid.credits) })
  }
  return (
    <div className="flex flex-col items-center gap-2 py-8 text-center" role="status">
      <Check className="size-10 text-[var(--ok)]" aria-hidden />
      <b className="text-[length:var(--font-title)]">{t('paid')}</b>
      <span className="text-[var(--text-secondary)]">{result()}</span>
      <Button variant="primary" size="xl" className="mt-4 self-stretch" onClick={onDone}>{t('done')}</Button>
    </div>
  )
}

export function Checkout({ order: { item, rows, accountLabel }, onPaid, onDone }: {
  order: Order; onPaid?: () => void; onDone: () => void
}) {
  const { t } = useTranslation('purchase')
  const { user } = useAuth()
  const offersPaypal = useCapability('paypal')
  const prices = valueOf(useReplica(paypalPrices, offersPaypal ? [] : null))
  const methods: PayType[] = ['alipay', 'wxpay', ...(prices && hasUsdPrice(prices, item) ? ['paypal' as const] : [])]
  const [payType, setPayType] = useState<PayType>('alipay')
  const { entry, issued, paid, expired, retry, renew } = useOrders(item, payType, onPaid)
  const order = entry?.step === 'ready' ? entry.order : null
  // The amount is the server's: this method's order, or before it is made the last one in CNY.
  const shown = paid?.order ?? order ?? [...issued].reverse().find(one => payType !== 'paypal' && one.amountUsd === null)
  const amount = !shown ? null : shown.amountUsd !== null ? `US$${shown.amountUsd}` : yuan(shown.amountCny)

  if (paid) return <Paid paid={paid} boughtCredits={item.kind === 'topup'} onDone={onDone} />
  return (
    <div className="grid gap-5 min-[720px]:grid-cols-[minmax(0,1fr)_280px]">
      <section className="self-start rounded-[var(--radius-document)] bg-foreground/[0.04] p-4">
        <div className="mb-2 text-[length:var(--font-size-xl)] font-semibold" data-testid="purchase-total">{amount ?? <Unknown className="w-24" />}</div>
        <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2">
          {[...rows, [accountLabel, user?.email || user?.nickname || ''] as const].map(([name, value]) => (
            <div key={name} className="contents"><dt className="text-[var(--muted-fg)]">{name}</dt><dd className="m-0 break-all text-right">{value}</dd></div>
          ))}
        </dl>
      </section>
      <section>
        <div className="mb-3 flex gap-2" role="radiogroup" aria-label={t('method')}>
          {methods.map(value => <Button key={value} role="radio" aria-checked={payType === value} size="sm" className="flex-1"
            variant={payType === value ? 'secondary' : 'ghost'} onClick={() => setPayType(value)}>{t(value)}</Button>)}
        </div>
        <div className="flex flex-col items-center gap-3 text-center" role="status">
          {expired ? <><p className="m-0">{t('expired')}</p><Button onClick={renew}>{t('newCode')}</Button></>
            : entry?.step === 'error' ? <><p role="alert" className="m-0 text-[var(--danger-fg)]">{t(`errors.${entry.reason}`)}</p><Button onClick={retry}>{t('retry')}</Button></>
              : order && amount ? <Pay order={order} payType={payType} amount={amount} />
                : <><Unknown className="size-[196px]" /><span className="text-[var(--muted-fg)]">{t('creating')}</span></>}
        </div>
      </section>
    </div>
  )
}
