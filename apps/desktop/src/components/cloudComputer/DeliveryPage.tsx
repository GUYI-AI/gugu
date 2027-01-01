// 交付:等钱到账、管家一步步把机器备好、交到手上。没交成和中途断了也在这一页,说清钱怎么办。
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import { StepList, type StepListItem } from '@/components/ui/StepList'
import { SettingsGroup, SettingsRow } from '@/components/settings/SettingsPrimitives'
import { CalendarClock, ChevronRight, ListChecks } from '@/lib/icons'
import { provisionCloudComputer, setPayingCloudComputer } from '@/lib/billing/myCloudComputer'
import { billingLinksAvailable } from '@/lib/session/appLinks'
import { openDashboard } from '@/lib/session/openDashboard'
import { offerOf, type CloudComputerData } from './data'
import { CloudArt, Hero, Page } from './parts'
import { day, moment, useAction, usePlanWords } from './words'

const STEPS = ['machine', 'install', 'sign_in', 'connect'] as const

type Stage = 'paying' | 'refunding' | 'failed' | 'delivering' | 'ready'

function useSteps({ billing, snapshot }: CloudComputerData, stage: Stage, planId: string): StepListItem[] {
  const { t } = useTranslation('cloudComputers')
  const words = usePlanWords()
  const spec = billing.mine?.planId === planId ? billing.mine : offerOf(billing, planId)
  const progress = snapshot.progress
  const at = stage === 'ready' ? STEPS.length : stage === 'paying' ? -1 : STEPS.indexOf(progress?.step ?? 'machine')
  const broke = stage === 'failed' || stage === 'refunding'
  return STEPS.map((id, index) => {
    const status = index < at ? 'done' : index > at ? 'pending' : broke ? 'failed' : 'running'
    const percent = id === 'install' ? progress?.percent ?? null : null
    const line = status === 'pending' ? null
      : status === 'done' ? (id === 'machine' && spec ? words.spec(spec) : t(`steps.${id}.done`))
      : status === 'failed' ? (percent === null ? t('steps.stopped') : t('steps.stoppedAt', { percent }))
      : percent === null ? t(`steps.${id}.now`)
      : t(progress?.again ? 'steps.install.again' : 'steps.install.percent', { percent })
    return {
      id,
      status,
      label: t(`steps.${id}.title`),
      children: line && <div className="text-[length:var(--font-caption)] text-[var(--text-secondary)]">{line}</div>,
    }
  })
}

type Actions = {
  onBack: () => void
  onBuy: () => void
  /** 在这台云电脑上新建一个智能体;带一句话 = 先填进输入框。宿主开不了新建页时不给。 */
  onNewAgent?: (prompt?: string) => void
}

function Note({ title, lines = [], children }: { title: string; lines?: string[]; children?: ReactNode }) {
  return (
    <section className="mt-3 border-t border-[var(--border)] pt-4">
      <b className="mb-2 block font-semibold">{title}</b>
      {lines.map((line) => <p key={line} className="m-0 text-[var(--text-secondary)]">{line}</p>)}
      {children}
    </section>
  )
}

/** 步骤下面那一段:这会儿要不要做什么、钱怎么办。 */
function Under({ stage, endsAt, trial, onBack, onNewAgent }: Actions & { stage: Stage; endsAt: string | null; trial: boolean }) {
  const { t } = useTranslation('cloudComputers')
  if (stage === 'paying') {
    return (
      <Note title={t('delivery.paidTitle')} lines={[t('delivery.paidBody')]}>
        <Button size="sm" className="mt-2" onClick={() => { setPayingCloudComputer(null); onBack() }}>{t('delivery.notPaying')}</Button>
      </Note>
    )
  }
  if (stage === 'refunding') {
    return <Note title={t('delivery.moneyTitle')} lines={[t('delivery.moneyBack'), ...(billingLinksAvailable() ? [t('delivery.moneyBills')] : [])]} />
  }
  // 以前交付过的(重开、换机):付过的时间还在,随时再试;头一次没交成的,半小时后自动退款。
  if (stage === 'failed' && trial) return <Note title={t('delivery.trialTitle')} lines={[t('delivery.trialVoid')]} />
  if (stage === 'failed') {
    return endsAt
      ? <Note title={t('delivery.keptTitle')} lines={[t('delivery.keptBody', { date: day(endsAt) })]} />
      : <Note title={t('delivery.moneyTitle')} lines={[t('delivery.autoRefund')]} />
  }
  if (stage === 'delivering') return <Note title={t('delivery.waitTitle')} lines={[t('delivery.waitBody')]} />
  if (!onNewAgent) return null
  return (
    <Note title={t('delivery.firstTitle')}>
      <SettingsGroup>
        {([[CalendarClock, t('delivery.firstNews')], [ListChecks, t('delivery.firstSort')]] as const).map(([Icon, prompt]) => (
          <SettingsRow key={prompt} onClick={() => onNewAgent(prompt)} leading={<Icon className="size-[18px]" aria-hidden />} title={prompt}
            control={<ChevronRight className="size-4 text-[var(--muted-fg)]" aria-hidden />} />
        ))}
      </SettingsGroup>
    </Note>
  )
}

/** 底栏那一个按钮:这一步能做的事。 */
function Foot({ stage, planId, onSale, onBack, onBuy, onNewAgent }: Actions & { stage: Stage; planId: string; onSale: boolean }) {
  const { t } = useTranslation('cloudComputers')
  const { busy, run } = useAction()
  if (stage === 'failed') return <Button variant="primary" disabled={busy} onClick={() => run(() => provisionCloudComputer(planId))}>{t('retry')}</Button>
  if (stage === 'delivering') return <Button onClick={onBack}>{t('delivery.later')}</Button>
  if (stage === 'ready') return onNewAgent ? <Button variant="primary" onClick={() => onNewAgent()}>{t('delivery.newAgent')}</Button> : null
  if (!billingLinksAvailable()) return null
  if (stage === 'paying') return <Button variant="primary" onClick={() => openDashboard({ computer: planId })}>{t('delivery.payAgain')}</Button>
  return onSale ? <Button variant="primary" onClick={onBuy}>{t('delivery.buyAgain')}</Button> : null
}

function stageOf(view: CloudComputerData['view']): Stage {
  if (view.kind === 'paying' || view.kind === 'refunding') return view.kind
  if (view.kind === 'delivering') return view.failed ? 'failed' : 'delivering'
  return 'ready'
}

const HEADING = { paying: 'delivery.waiting', refunding: 'delivery.refunding', failed: 'delivery.broke', delivering: 'delivery.going', ready: 'delivery.ready' } as const

export function DeliveryPage({ data, ...actions }: Actions & { data: CloudComputerData }) {
  const { t } = useTranslation('cloudComputers')
  const words = usePlanWords()
  const { billing, snapshot, view } = data
  const planId = view.kind === 'none' ? billing.mine?.planId ?? '' : view.planId
  const stage = stageOf(view)
  const steps = useSteps(data, stage, planId)
  const offer = offerOf(billing, planId)
  const endsAt = billing.mine?.planId === planId ? billing.mine.endsAt : null
  const trial = !!billing.mine?.trial && stage !== 'paying'
  const heading = stage === 'failed' && snapshot.progress?.step === 'install' ? 'delivery.installBroke' : HEADING[stage]
  const detail = stage === 'ready' && endsAt ? t('delivery.until', { date: trial ? moment(endsAt) : day(endsAt) })
    : trial ? t('delivery.trialFree')
    : stage === 'refunding' ? t('delivery.refundSub')
    : !offer ? null : stage === 'paying' ? `¥${offer.priceCny}` : t('delivery.paid', { price: offer.priceCny })
  // 没有按钮可给的那几种,底栏整个不画。
  const bare = (stage === 'ready' && !actions.onNewAgent) || ((stage === 'paying' || stage === 'refunding') && !billingLinksAvailable())

  return (
    <Page back={actions.onBack} title={t('delivery.heading')} foot={bare ? undefined : <Foot stage={stage} planId={planId} onSale={!!offer} {...actions} />}>
      <Hero art={<CloudArt size="hero" done={stage === 'ready'} />} title={t(heading)} description={[words.name(planId), detail].filter(Boolean).join(' · ')} />
      <StepList steps={steps} />
      <Under stage={stage} endsAt={endsAt} trial={trial} {...actions} />
    </Page>
  )
}
