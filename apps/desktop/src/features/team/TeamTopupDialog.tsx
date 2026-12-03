import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { refreshFailure, useReplica } from '@/lib/replica'
import { teamTopupOrder, teamTopupQuote } from './replicas'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { serverNow } from '@gugu/core/shared/serverClock'
import { useAuth } from '@/store/auth'
import { Button } from '@/components/ui/Button'
import { Field } from '@/components/ui/Field'
import { teamCnyCents, teamTopupAmount, type TeamCheckoutIntent, type TeamPayType, type TeamTopupQuote } from '../../../shared/team-topup'
import { useTeamSession } from './context'
import { teamErrorCopy, teamMoney } from './copy'
import { TeamDialog } from './TeamPrimitives'
import { createTeamTopupCheckout, openTeamPayment, type OpenTeamPayment } from './topup-checkout'

function moveRadio<T extends number | string>(event: KeyboardEvent<HTMLDivElement>, values: readonly T[], current: T | null, choose: (value: T) => void) {
  const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0
  if (!step) return
  event.preventDefault()
  const index = (Math.max(0, values.findIndex(value => value === current)) + step + values.length) % values.length
  choose(values[index]); event.currentTarget.querySelectorAll<HTMLButtonElement>('[role=radio]')[index]?.focus()
}

const PRESETS = [100, 500, 1000]

type TeamTopupCheckout = ReturnType<typeof createTeamTopupCheckout>
/** The dialog's state setters that pay and restart move. */
interface TopupSetters {
  setAmountText(value: string): void; setCouponText(value: string): void; setCouponCode(value: string): void
  setCustom(value: boolean): void; setMethod(value: TeamPayType): void; setIntent(value: TeamCheckoutIntent | null): void
  setInitialized(value: boolean): void; setBusy(value: boolean): void; setError(value: string): void; setNotice(value: string): void
}
/** What one render of the dialog knows, read by an action it starts. */
interface TopupView {
  admin: boolean; initialized: boolean; busy: boolean; intent: TeamCheckoutIntent | null
  current: TeamTopupQuote | null; method: TeamPayType
}
/** `alive` is false once the dialog is gone: nothing is set (or read back) after that. */
type Alive = { readonly current: boolean }

/** Open the entry: continue the stored order, or start the quote shown with the method chosen. */
async function payTopup(checkout: TeamTopupCheckout, alive: Alive, t: TFunction<'team'>, view: TopupView, set: TopupSetters) {
  const { admin, initialized, busy, intent, current, method } = view
  if (!admin || !initialized || busy || (!intent && !current)) return
  set.setBusy(true); set.setError(''); set.setNotice('')
  try {
    const accepted = intent ? await checkout.retry() : await checkout.start(current!, method)
    if (alive.current) set.setIntent(accepted)
  } catch (cause) {
    if (alive.current) {
      set.setError(teamErrorCopy(cause, t))
      try { set.setIntent(checkout.read()) } catch (readError) { set.setError(teamErrorCopy(readError, t)); set.setInitialized(false) }
    }
  } finally { if (alive.current) set.setBusy(false) }
}

/** Replace an expired entry: check the original order, put its amount, method and coupon back, then refresh. */
async function restartTopup(checkout: TeamTopupCheckout, alive: Alive, t: TFunction<'team'>, onSettled: () => Promise<void>,
  view: Pick<TopupView, 'admin' | 'intent' | 'busy'>, set: TopupSetters) {
  const { admin, intent, busy } = view
  if (!admin || !intent || busy) return
  set.setBusy(true); set.setError(''); set.setNotice('')
  try {
    const original = intent, checked = await checkout.restart()
    if (!alive.current) return
    set.setIntent(null); set.setAmountText(String(original.quote.credits)); set.setCustom(!PRESETS.includes(original.quote.credits)); set.setMethod(original.payType)
    set.setCouponText(original.quote.couponCode ?? ''); set.setCouponCode(original.quote.couponCode ?? '')
    set.setNotice(t(checked.status === 'paid' ? 'paymentPaid' : checked.status === 'pending' ? 'replacementReady' : 'paymentFinished'))
    await onSettled()
  } catch (cause) {
    if (alive.current) {
      set.setError(teamErrorCopy(cause, t))
      try { set.setIntent(checkout.read()) } catch { set.setInitialized(false) }
    }
  } finally { if (alive.current) set.setBusy(false) }
}

export function TeamTopupDialog({ onClose, onSettled, openPayment = openTeamPayment }: {
  onClose(): void; onSettled(): Promise<void>; openPayment?: OpenTeamPayment
}) {
  const { t, i18n } = useTranslation('team'), { user } = useAuth(), session = useTeamSession()
  const teamId = session.context?.team_id ?? '', actorId = user?.id ?? ''
  const checkout = useMemo(() => createTeamTopupCheckout(actorId, teamId, localStorage, openPayment), [actorId, teamId, openPayment])
  const [amountText, setAmountText] = useState('500'), [couponText, setCouponText] = useState(''), [couponCode, setCouponCode] = useState('')
  const [custom, setCustom] = useState(false), [couponOpen, setCouponOpen] = useState(false)
  const [method, setMethod] = useState<TeamPayType>('alipay'), [intent, setIntent] = useState<TeamCheckoutIntent | null>(null)
  const [initialized, setInitialized] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('')
  const [, tick] = useState(0), alive = useRef(true), settled = useRef<string | null>(null)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  useEffect(() => {
    try { setIntent(checkout.read()); setInitialized(true) } catch (cause) { setError(teamErrorCopy(cause, t)) }
  }, [checkout, t])
  const amount = teamTopupAmount(amountText), admin = session.status === 'ready' && session.context?.role !== 'member'
  const quote = useReplica(teamTopupQuote, admin && initialized && !intent && amount !== null && session.context
    ? [teamId, session.context.membership_revision, amount, couponCode] : null)
  const quoteFailure = refreshFailure(quote)
  const offered = quote.state === 'value' ? quote.value : undefined, expired = offered ? offered.expiresAt <= serverNow() : false
  const entryExpired = intent ? intent.quote.expiresAt <= serverNow() : false
  const current = offered && offered.teamId === teamId && offered.credits === amount && !expired && !quoteFailure
    && offered.couponCode === (couponCode || null) && couponText.trim().toUpperCase() === couponCode ? offered : null
  useEffect(() => {
    const deadline = intent?.quote.expiresAt ?? offered?.expiresAt
    if (!deadline || deadline <= serverNow()) return
    const timer = setTimeout(() => tick(value => value + 1), Math.max(0, deadline - serverNow() + 1))
    return () => clearTimeout(timer)
  }, [offered, intent])
  const order = useReplica(teamTopupOrder, admin && intent?.orderId
    ? [teamId, intent.orderId, intent.quote.amountCny, intent.quote.credits] : null)
  const settledOrder = order.state === 'value' ? order.value : undefined
  const orderFailure = refreshFailure(order)
  useEffect(() => {
    if (busy || !intent || !settledOrder || settledOrder.status === 'pending' || settled.current === settledOrder.id) return
    settled.current = settledOrder.id
    try {
      checkout.clear(); setIntent(null); setNotice(t(settledOrder.status === 'paid' ? 'paymentPaid' : 'paymentFinished'))
      // Only closes the cashier; if that fails the user can close it by hand.
      void openPayment(intent, 'settled').catch(() => undefined)
      void onSettled().catch(cause => { if (alive.current) setError(teamErrorCopy(cause, t)) })
    } catch (cause) { setError(teamErrorCopy(cause, t)) }
  }, [settledOrder, checkout, onSettled, t, busy, intent, openPayment])
  const money = (value: string) => teamMoney(value, i18n.language)
  const set: TopupSetters = { setAmountText, setCouponText, setCouponCode, setCustom, setMethod, setIntent, setInitialized, setBusy, setError, setNotice }
  const pay = () => payTopup(checkout, alive, t, { admin, initialized, busy, intent, current, method }, set)
  const restart = () => restartTopup(checkout, alive, t, onSettled, { admin, intent, busy }, set)
  if (!admin) return null
  const displayed = intent?.quote ?? current, tile = custom ? 'custom' : amount
  const showCoupon = couponOpen || couponCode
  const choose = (value: number | 'custom') => { setCustom(value === 'custom'); if (value !== 'custom') setAmountText(String(value)) }
  return <TeamDialog title={t('topUp')} onClose={() => { if (!busy) onClose() }} actions={
    <Button variant="primary" className="gg-team-topup-pay" disabled={busy || !initialized || (!intent && !current)} onClick={() => { void (entryExpired ? restart() : pay()) }}>
      {busy ? t('creatingPayment') : entryExpired ? t('replacePayment') : intent ? t('continuePayment') : displayed ? t('payAmount', { amount: money(displayed.amountCny) }) : t('pay')}
    </Button>}>
    {notice && <p role="status">{notice}</p>}
    {!intent && <>
      <div className="gg-team-topup-presets" role="radiogroup" aria-label={t('topupPresets')}
        onKeyDown={event => moveRadio(event, [...PRESETS, 'custom' as const], tile, choose)}>
        {[...PRESETS, 'custom' as const].map(value => <Button key={value} variant="option" disabled={busy} role="radio"
          tabIndex={tile === value ? 0 : -1} aria-checked={tile === value} onClick={() => choose(value)}>
          <b>{value === 'custom' ? t('topupCustom') : value}</b>
          <small>{t(value === 'custom' ? 'topupFrom' : value >= 1000 ? 'rate90' : value >= 500 ? 'rate95' : 'creditsUnit')}</small>
        </Button>)}
      </div>
      {custom && <Field.Root disabled={busy}><Field.Label>{t('topupAmount')}</Field.Label>
        <Field.Input value={amountText} inputMode="numeric" onChange={event => setAmountText(event.target.value)} />
        <Field.Description>{t('topupHint')}</Field.Description></Field.Root>}
      <div className="gg-team-topup-methods">
        <div role="radiogroup" aria-label={t('paymentMethod')} onKeyDown={event => moveRadio(event, ['alipay', 'wxpay'] as const, method, setMethod)}>
          {(['alipay', 'wxpay'] as const).map(value => <Button key={value} role="radio" aria-checked={method === value} tabIndex={method === value ? 0 : -1} disabled={busy}
            size="sm" variant="ghost" onClick={() => setMethod(value)}>{t(value === 'alipay' ? 'alipay' : 'wxpay')}</Button>)}
        </div>
        {!showCoupon && <Button variant="ghost" size="sm" className="gg-team-topup-link" disabled={busy} onClick={() => setCouponOpen(true)}>{t('couponLink')}</Button>}
      </div>
      {showCoupon && <Field.Root disabled={busy}><Field.Label>{t('coupon')}</Field.Label><div className="gg-team-topup-coupon">
        <Field.Input value={couponText} maxLength={64} autoComplete="off" onChange={event => setCouponText(event.target.value)} />
        <Button disabled={busy || !couponText.trim()} onClick={() => { setCouponCode(couponText.trim().toUpperCase()); setError('') }}>{t('applyCoupon')}</Button>
        {(couponText || couponCode) && <Button variant="ghost" disabled={busy} onClick={() => { setCouponText(''); setCouponCode(''); setError('') }}>{t('removeCoupon')}</Button>}
      </div></Field.Root>}
    </>}
    {!intent && initialized && amount !== null && quote.state === 'unknown' && <p role="status" className="gg-team-muted">{t('quoteLoading')}</p>}
    {displayed?.couponCode && <p className="gg-team-muted">{t('couponAccepted', { code: displayed.couponCode, amount: money(displayed.couponDiscountCny) })}</p>}
    {displayed && displayed.credits * 100 > teamCnyCents(displayed.amountCny) && <p className="gg-team-muted" aria-live="polite">
      {t('topupSaved', { amount: money(((displayed.credits * 100 - teamCnyCents(displayed.amountCny)) / 100).toFixed(2)) })}</p>}
    {!intent && (amount === null || expired || quoteFailure) && <p role="alert" className="gg-team-error">
      {amount === null ? t('topupInvalid') : expired ? t('quoteExpired') : teamErrorCopy(quoteFailure, t)}
      {amount !== null && quote.state !== 'unknown' && <Button variant="ghost" onClick={() => { void quote.retry?.() }}>{t('retry')}</Button>}
    </p>}
    {intent && <p role="status" className="gg-team-muted">{t(entryExpired ? 'paymentExpired' : 'paymentPending')}</p>}
    {orderFailure && order.state !== 'unknown' && <p role="alert" className="gg-team-error">{teamErrorCopy(orderFailure, t)}<Button onClick={() => { void order.retry?.() }}>{t('retry')}</Button></p>}
    {error && <p role="alert" className="gg-team-error">{error}</p>}
  </TeamDialog>
}
