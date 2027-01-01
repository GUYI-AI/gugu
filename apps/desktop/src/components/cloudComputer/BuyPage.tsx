import { Capacitor } from '@capacitor/core'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import { useMobileShell } from '@/hooks/useMobileShell'
import { claimCloudComputerTrial, type CloudComputerOffer, type MyCloudComputer } from '@/lib/billing/myCloudComputer'
import { ArrowUpRight, Clock, Coins, Files, Moon, ShieldCheck, SquareTerminal } from '@/lib/icons'
import { SearchField } from '@/components/ui/SearchField'
import { useToast } from '@/components/toastContext'
import { useAuth } from '@/store/auth'
import { billingLinksAvailable } from '@/lib/session/appLinks'
import { checkComputerOrder, offersComputerPurchase, payComputerOnWeb, submitComputerOrder, usePendingComputer } from '@/lib/billing/cloudComputerCheckout'
import { computerRefusal, computerTarget, prepareComputerOrder, type ComputerOrder, type ComputerRefusal } from '@/lib/billing/cloudComputerOrder'
import { trialOffer } from './entry'
import { Hero, Page } from './parts'
import { day, useAction, usePlanWords } from './words'

/** 一个月每天醒这么多小时要花多少(个人:元;团队:积分,1 元买 1 积分),超出含的时长才多花。 */
function monthly(offer: CloudComputerOffer, hoursADay: number): { price: number; over: boolean } {
  const extra = Math.max(0, hoursADay * offer.periodDays - offer.includedHours)
  return { price: Math.round((offer.price + extra * offer.overageCreditsPerHour) * 100) / 100, over: extra > 0 }
}

type Props = { billing: MyCloudComputer; renewOwn: boolean; onBack: () => void; onPurchased: () => void }

function Members({ billing, selected, choose }: {
  billing: MyCloudComputer; selected: string | null; choose: (id: string) => void
}) {
  const { t } = useTranslation('cloudComputers'), words = usePlanWords()
  const [query, search] = useState('')
  const rows = billing.members.filter(row => row.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
  return <section className="mb-5 grid gap-2">
    <h2 className="m-0 text-[length:var(--font-body)] font-semibold">{t('checkout.member')}</h2>
    <SearchField value={query} placeholder={t('checkout.search')} aria-label={t('checkout.search')} onChange={event => search(event.target.value)} />
    <div className="grid max-h-56 gap-1 overflow-y-auto" role="radiogroup" aria-label={t('checkout.member')}>
      {rows.map(({ name, memberId, mine }) => {
        const line = mine?.canReopen ? t('checkout.errors.can_reopen') : mine?.state === 'being_delivered' ? t('checkout.delivering')
          : mine && (mine.state === 'active' || mine.state === 'expired')
            ? [words.name(mine.planId), mine.endsAt ? t(mine.state === 'expired' ? 'manage.expiredOn' : 'manage.until', { date: day(mine.endsAt) }) : ''].join(' · ')
            : t('emptyTitle')
        return <Button key={memberId} role="radio" aria-checked={selected === memberId} variant="option" size="option"
          className="flex-wrap justify-between gap-1" onClick={() => choose(memberId)}>
          <span className="break-all">{name}</span>
          <span className="text-[length:var(--font-caption)] text-[var(--text-secondary)]">{line}</span>
        </Button>
      })}
      {!rows.length && <p className="text-[var(--text-secondary)]">{t('checkout.noMember')}</p>}
    </div>
  </section>
}

function Review({ order, billing, back, onPurchased }: Pick<Props, 'billing' | 'onPurchased'> & { order: ComputerOrder; back: () => void }) {
  const { t } = useTranslation('cloudComputers'), words = usePlanWords(), { toast } = useToast()
  const pending = usePendingComputer()
  const [failure, setFailure] = useState<ComputerRefusal | 'busy' | 'unknown' | null>(null)
  const [sending, setSending] = useState(false)
  const busy = sending || !!pending?.busy
  const changed = pending ? null : checkComputerOrder(order, billing)
  const reason = failure ?? changed ?? (pending && !busy ? 'unknown' : null)
  const { offer, memberName, machineId } = order
  async function confirm() {
    if (busy || changed) return
    setSending(true)
    setFailure(null)
    const result = await submitComputerOrder(order)
    setSending(false)
    if (!result.ok) { setFailure(result.reason); return }
    toast(result.endsAt ? t(order.machineId ? 'checkout.renewed' : 'delivery.until', { date: day(result.endsAt) }) : t('checkout.delivering'), 'success')
    onPurchased()
  }
  return <Page title={t('checkout.confirm')} back={busy ? undefined : back} foot={
    <Button variant="primary" disabled={busy || !!changed} data-testid="cloud-computer-confirm" onClick={() => void confirm()}>
      {t(busy ? 'checkout.sending' : pending ? 'retry' : machineId ? 'checkout.confirmRenew' : 'checkout.confirmBuy')}
    </Button>
  }>
    <div className="grid gap-3">
      {memberName && <strong className="break-all">{t('checkout.forMember', { name: memberName })}</strong>}
      <div>{words.name(offer.planId)} · {words.spec(offer)}</div>
      <div>{t('checkout.period', { days: offer.periodDays, hours: offer.includedHours, rate: offer.overageCreditsPerHour })}</div>
      <b className="text-[length:var(--font-title)]">{t('checkout.sharedCharge', { amount: offer.price })}</b>
      <p>{t(machineId ? 'checkout.extends' : 'buyPage.starts')}</p>
      {order.previousEnd && <p>{t('checkout.previousEnd', { date: day(order.previousEnd) })}</p>}
      <p className="text-[var(--text-secondary)]">{t('checkout.manual')}</p>
      {reason && <p role="alert" className="text-[var(--danger-fg)]">{t(`checkout.errors.${reason}`)}</p>}
    </div>
  </Page>
}

/** 这里买不了(iOS、这个账号没有购买资格)而有试用可领:只给试用,价钱、购买的话、试用之外的配置一样都不出现。 */
export function BuyPage(props: Props) {
  const pending = usePendingComputer()
  const ios = Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'ios'
  return !pending && !offersComputerPurchase(props.billing) && (trialOffer(props.billing) || ios) ? <TrialOnly {...props} /> : <Shop {...props} />
}

function TrialButton({ hours, onClaimed }: { hours: number; onClaimed: () => void }) {
  const { t } = useTranslation('cloudComputers')
  const { busy, run } = useAction()
  return (
    <Button variant="primary" size="xl" data-testid="cloud-computer-trial" disabled={busy}
      onClick={() => run(async () => { await claimCloudComputerTrial(); onClaimed() })}>{t('buyPage.trial', { hours })}</Button>
  )
}

const fact = (Icon: typeof Moon, text: string) => (
  <li className="flex gap-3"><Icon className="mt-1 size-4 flex-none" aria-hidden />{text}</li>
)

const promise = (Icon: typeof Moon, title: string, hint: string) => (
  <li className="flex gap-3">
    <Icon className="mt-1 size-4 flex-none text-[var(--text-secondary)]" aria-hidden />
    <span>{title}<small className="block text-[length:var(--font-caption)] text-[var(--muted-fg)]">{hint}</small></span>
  </li>
)

function StartsPromise({ shared, extending }: { shared: boolean; extending: boolean }) {
  const { t } = useTranslation('cloudComputers')
  return shared ? promise(ShieldCheck, t(extending ? 'checkout.extends' : 'buyPage.starts'), t('checkout.manual'))
    : promise(ShieldCheck, t('buyPage.starts'), t('buyPage.startsHint'))
}

function TrialOnly({ billing, onBack, onPurchased }: Props) {
  const { t } = useTranslation('cloudComputers')
  const words = usePlanWords()
  const trial = trialOffer(billing)
  const offer = billing.onSale.find((one) => one.planId === trial?.planId)
  if (!trial || !offer) return <Page back={onBack} title={t('tryIt')}>{null}</Page>
  return (
    <Page back={onBack} title={t('tryIt')} foot={<TrialButton hours={trial.hours} onClaimed={onPurchased} />}>
      <Hero title={words.name(offer.planId)} description={words.spec(offer)} />
      <ul className="m-0 flex list-none flex-col gap-3 p-0">
        {promise(Clock, t('buyPage.trialTitle', { hours: trial.hours }), t('buyPage.trialHint'))}
        {fact(SquareTerminal, t('buyPage.linux'))}
      </ul>
    </Page>
  )
}

/** 没有可买的:团队还没挑成员,或者这个账号此刻为什么买不了。 */
function NoOffer({ canChooseMember, members, memberId, refusal }: { canChooseMember: boolean; members: number; memberId: string | null; refusal: string | null }) {
  const { t } = useTranslation('cloudComputers')
  return canChooseMember && !memberId && members > 0 ? <p>{t('checkout.chooseFirst')}</p>
    : <p role="status">{t(`checkout.errors.${computerRefusal(refusal) ?? 'unknown'}`)}</p>
}

/** 团队账号在这儿核对后扣积分;个人账号去网页扫码。 */
function BuyActions({ shared, tried, disabled, onClaimed, onBuy }: {
  shared: boolean; tried: ReturnType<typeof trialOffer>; disabled: boolean; onClaimed: () => void; onBuy: () => void
}) {
  const { t } = useTranslation('cloudComputers')
  return <>
    {tried && <TrialButton hours={tried.hours} onClaimed={onClaimed} />}
    {(shared || billingLinksAvailable()) && (
      <Button variant={tried ? 'secondary' : 'primary'} size="xl" disabled={disabled} data-testid="cloud-computer-pay" onClick={onBuy}>
        {shared ? t('checkout.review') : <>{t(tried ? 'buyPage.payInstead' : 'buyPage.pay')}<ArrowUpRight className="size-3" aria-hidden /></>}
      </Button>
    )}
  </>
}

function Shop({ billing, renewOwn, onBack, onPurchased }: Props) {
  const { t } = useTranslation('cloudComputers')
  const words = usePlanWords(), phone = useMobileShell(), { user } = useAuth()
  const pending = usePendingComputer()
  const [order, setOrder] = useState<ComputerOrder>()
  const [chosen, setChosen] = useState<string | null>(null)
  const [memberId, setMemberId] = useState<string | null>(() => renewOwn && billing.mine?.machineId
    ? billing.members.find(row => row.mine?.machineId === billing.mine?.machineId)?.memberId ?? null : null)
  const review = pending?.order ?? order
  if (review && review.actor === user?.id && review.payerId === billing.payerId) {
    return <Review order={review} billing={billing} onPurchased={onPurchased} back={pending ? onBack : () => setOrder(undefined)} />
  }
  const target = computerTarget(billing, memberId)
  const shared = billing.ownerKind === 'shared'
  const canChooseMember = shared && !billing.purchaseBlocked
  const selector = canChooseMember && <Members billing={billing} selected={memberId} choose={id => { setMemberId(id); setChosen(null) }} />
  // 个人账号续费走网页,在这一页的只有新买:卖的几种都给。
  const offers = shared ? target.offers : billing.purchaseBlocked ? [] : billing.onSale
  const offer = offers.find(one => one.planId === chosen) ?? offers[0]
  const title = t(shared && target.machineId ? 'checkout.renew' : 'buyPage.title')
  if (!offer) return <Page back={onBack} title={title}>
    {selector}
    <NoOffer canChooseMember={canChooseMember} members={billing.members.length} memberId={memberId} refusal={target.refusal} />
  </Page>

  const rate = (one: CloudComputerOffer) => t('rate', { hours: one.includedHours, rate: one.overageCreditsPerHour })
  const amount = (value: number) => shared ? t('checkout.credits', { amount: value }) : `¥${value}`
  const price = (one: CloudComputerOffer) => <>{amount(one.price)}<small className="text-[length:var(--font-caption)] font-normal text-[var(--muted-fg)]">{t('perDays', { days: one.periodDays })}</small></>
  // 试用只送一种配置:选着别的时不给,免得以为试的是选中的那个。
  const trial = trialOffer(billing)
  const tried = trial?.planId === offer.planId ? trial : null
  const actions = <BuyActions shared={shared} tried={tried} disabled={!user} onClaimed={onPurchased} onBuy={() => {
    if (!user) return
    if (shared) { setOrder(prepareComputerOrder(user.id, billing, memberId, offer.planId)); return }
    payComputerOnWeb(offer.planId)
    onPurchased()
  }} />

  return (
    <Page back={onBack} title={title} narrow={false} foot={phone ? actions : undefined}>
      <div className="grid gap-8 min-[720px]:grid-cols-[minmax(0,1fr)_300px]">
        <div>
          {selector}
          <h2 className="mb-3 mt-0 text-[length:var(--font-body)] font-semibold">{t('buyPage.choose')}</h2>
          <div role="radiogroup" aria-label={t('buyPage.choose')} className="flex flex-col gap-3">
            {offers.map((one) => (
              <Button key={one.planId} variant="option" size="option" role="radio" aria-checked={one.planId === offer.planId}
                className="flex-col items-stretch gap-1 rounded-[var(--radius-document)] px-4 py-4 font-normal" onClick={() => setChosen(one.planId)}>
                <span className="flex items-baseline justify-between gap-3 text-[length:var(--font-title)] font-semibold">
                  <span>{words.name(one.planId)}</span><span>{price(one)}</span>
                </span>
                <span>{rate(one)}</span>
                <span>{words.fit(one.planId)}</span>
                <span className="text-[var(--muted-fg)]">{words.spec(one)}</span>
              </Button>
            ))}
          </div>
          <ul className="m-0 mt-5 flex list-none flex-col gap-2 p-0 text-[var(--text-secondary)]">
            {fact(Moon, t('buyPage.sleeps'))}
            {fact(SquareTerminal, t('buyPage.linux'))}
            {fact(Files, t('buyPage.cold'))}
          </ul>
        </div>
        <aside className="flex flex-col rounded-[var(--radius-document)] bg-foreground/[0.04] p-5">
          {target.member && <b className="break-all">{t('checkout.forMember', { name: target.member.name })}</b>}
          <span className="text-[var(--text-secondary)]">{t('title')} · {words.name(offer.planId)}</span>
          <b className="text-[length:var(--font-size-xl)] font-semibold leading-[1.4]">{price(offer)}</b>
          <span>{rate(offer)}</span>
          <ul className="m-0 mt-4 flex list-none flex-col gap-3 border-t border-[var(--border)] p-0 pt-4">
            <li className="flex gap-3">
              <Clock className="mt-1 size-4 flex-none text-[var(--text-secondary)]" aria-hidden />
              <span className="grid flex-1 grid-cols-[1fr_auto] gap-x-4">
                {[2, 8].map((hours) => {
                  const cost = monthly(offer, hours)
                  return [
                    <span key={`${hours}h`}>{t('buyPage.day', { hours })}</span>,
                    <b key={`${hours}c`}>{cost.over ? t(shared ? 'buyPage.aboutCredits' : 'buyPage.about', { price: cost.price }) : amount(cost.price)}</b>,
                  ]
                })}
                <small className="col-span-2 text-[length:var(--font-caption)] text-[var(--muted-fg)]">{t('buyPage.assume', { days: offer.periodDays })}</small>
              </span>
            </li>
            {tried && promise(Clock, t('buyPage.trialTitle', { hours: tried.hours }), t('buyPage.trialHint'))}
            {promise(Coins, t('buyPage.stops'), t('buyPage.stopsHint'))}
            <StartsPromise shared={shared} extending={!!target.machineId} />
          </ul>
          {!phone && <div className="mt-6 flex flex-col gap-2">{actions}</div>}
        </aside>
      </div>
    </Page>
  )
}
