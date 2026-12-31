// 买一台:选配置,看清一个月大概多少钱、什么时候会停,然后去网页上付款。
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import { useMobileShell } from '@/hooks/useMobileShell'
import { claimCloudComputerTrial, setPayingCloudComputer, type CloudComputerOffer, type MyCloudComputer } from '@/lib/billing/myCloudComputer'
import { ArrowUpRight, Clock, Coins, Files, Moon, ShieldCheck, SquareTerminal } from '@/lib/icons'
import { billingLinksAvailable } from '@/lib/session/appLinks'
import { openDashboard } from '@/lib/session/openDashboard'
import { trialOffer } from './entry'
import { Hero, Page } from './parts'
import { useAction, usePlanWords } from './words'

/** 一个月每天醒这么多小时要多少钱:1 元买 1 积分,超出含的时长才扣。 */
function monthly(offer: CloudComputerOffer, hoursADay: number): { price: number; over: boolean } {
  const extra = Math.max(0, hoursADay * offer.periodDays - offer.includedHours)
  return { price: Math.round(offer.priceCny + extra * offer.overageCreditsPerHour), over: extra > 0 }
}

type Props = { billing: MyCloudComputer; onBack: () => void; onPaying: () => void }

/** 不能在这儿购买的构建(iOS)只有试用:价钱、购买的话、试用之外的配置一样都不出现。 */
export function BuyPage(props: Props) {
  return billingLinksAvailable() ? <Shop {...props} /> : <TrialOnly {...props} />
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

function TrialOnly({ billing, onBack, onPaying }: Props) {
  const { t } = useTranslation('cloudComputers')
  const words = usePlanWords()
  const trial = trialOffer(billing)
  const offer = billing.onSale.find((one) => one.planId === trial?.planId)
  if (!trial || !offer) return <Page back={onBack} title={t('tryIt')}>{null}</Page>
  return (
    <Page back={onBack} title={t('tryIt')} foot={<TrialButton hours={trial.hours} onClaimed={onPaying} />}>
      <Hero title={words.name(offer.planId)} description={words.spec(offer)} />
      <ul className="m-0 flex list-none flex-col gap-3 p-0">
        {promise(Clock, t('buyPage.trialTitle', { hours: trial.hours }), t('buyPage.trialHint'))}
        {fact(SquareTerminal, t('buyPage.linux'))}
      </ul>
    </Page>
  )
}

function Shop({ billing, onBack, onPaying }: Props) {
  const { t } = useTranslation('cloudComputers')
  const words = usePlanWords()
  const phone = useMobileShell()
  const [chosen, setChosen] = useState<string | null>(null)
  const offer = billing.onSale.find((one) => one.planId === chosen) ?? billing.onSale[0]
  if (!offer) return <Page back={onBack} title={t('buyPage.title')}>{null}</Page>

  const rate = (one: CloudComputerOffer) => t('rate', { hours: one.includedHours, rate: Number(one.overageCreditsPerHour.toFixed(2)) })
  const price = (one: CloudComputerOffer) => <>¥{one.priceCny}<small className="text-[length:var(--font-caption)] font-normal text-[var(--muted-fg)]">{t('perDays', { days: one.periodDays })}</small></>
  // 试用只送一种配置:选着别的时不给,免得以为试的是选中的那个。
  const trial = trialOffer(billing)
  const tried = trial?.planId === offer.planId ? trial : null
  const actions = <>
    {tried && <TrialButton hours={tried.hours} onClaimed={onPaying} />}
    <Button variant={tried ? 'secondary' : 'primary'} size="xl" data-testid="cloud-computer-pay" onClick={() => {
      setPayingCloudComputer(offer.planId)
      openDashboard({ computer: offer.planId })
      onPaying()
    }}>{t(tried ? 'buyPage.payInstead' : 'buyPage.pay')}<ArrowUpRight className="size-3" aria-hidden /></Button>
  </>

  return (
    <Page back={onBack} title={t('buyPage.title')} narrow={false} foot={phone ? actions : undefined}>
      <div className="grid gap-8 min-[720px]:grid-cols-[minmax(0,1fr)_300px]">
        <div>
          <h2 className="mb-3 mt-0 text-[length:var(--font-body)] font-semibold">{t('buyPage.choose')}</h2>
          <div role="radiogroup" aria-label={t('buyPage.choose')} className="flex flex-col gap-3">
            {billing.onSale.map((one) => (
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
                    <b key={`${hours}c`}>{cost.over ? t('buyPage.about', { price: cost.price }) : `¥${cost.price}`}</b>,
                  ]
                })}
                <small className="col-span-2 text-[length:var(--font-caption)] text-[var(--muted-fg)]">{t('buyPage.assume', { days: offer.periodDays })}</small>
              </span>
            </li>
            {tried && promise(Clock, t('buyPage.trialTitle', { hours: tried.hours }), t('buyPage.trialHint'))}
            {promise(Coins, t('buyPage.stops'), t('buyPage.stopsHint'))}
            {promise(ShieldCheck, t('buyPage.starts'), t('buyPage.startsHint'))}
          </ul>
          {!phone && <div className="mt-6 flex flex-col gap-2">{actions}</div>}
        </aside>
      </div>
    </Page>
  )
}
