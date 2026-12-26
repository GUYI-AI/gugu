// 交付:等钱到账、管家一步步把机器备好、交到手上。没交成和中途断了也在这一页,说清钱怎么办。
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import { StepList, type StepListItem } from '@/components/ui/StepList'
import { SettingsGroup, SettingsRow } from '@/components/settings/SettingsPrimitives'
import { CalendarClock, ChevronRight, ListChecks } from '@/lib/icons'
import { provisionCloudComputer, setPayingCloudComputer } from '@/lib/billing/myCloudComputer'
import { billingLinksAvailable } from '@/lib/session/appLinks'
import { openDashboard } from '@/lib/session/openDashboard'
import { offerOf, type CloudComputerData } from './data'
import { CloudArt, Hero, Page, day, useAction, usePlanWords } from './parts'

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

export function DeliveryPage({ data, onBack, onBuy, onNewAgent }: {
  data: CloudComputerData
  onBack: () => void
  onBuy: () => void
  /** 在这台云电脑上新建一个智能体;带一句话 = 先填进输入框。宿主开不了新建页时不给。 */
  onNewAgent?: (prompt?: string) => void
}) {
  const { t } = useTranslation('cloudComputers')
  const words = usePlanWords()
  const { busy, run } = useAction()
  const { billing, snapshot, view } = data
  const planId = view.kind === 'none' ? billing.mine?.planId ?? '' : view.planId
  const stage: Stage = view.kind === 'paying' ? 'paying'
    : view.kind === 'refunding' ? 'refunding'
    : view.kind === 'delivering' ? (view.failed ? 'failed' : 'delivering')
    : 'ready'
  const steps = useSteps(data, stage, planId)
  const offer = offerOf(billing, planId)
  const endsAt = billing.mine?.planId === planId ? billing.mine.endsAt : null
  const links = billingLinksAvailable()

  const heading = stage === 'paying' ? t('delivery.waiting')
    : stage === 'refunding' ? t('delivery.refunding')
    : stage === 'failed' ? t(snapshot.progress?.step === 'install' ? 'delivery.installBroke' : 'delivery.broke')
    : t(stage === 'ready' ? 'delivery.ready' : 'delivery.going')
  const detail = stage === 'ready' && endsAt ? t('delivery.until', { date: day(endsAt) })
    : stage === 'refunding' ? t('delivery.refundSub')
    : offer ? `¥${offer.priceCny}` : null

  const under = (title: string, lines: string[], extra?: React.ReactNode) => (
    <section className="mt-3 border-t border-[var(--border)] pt-4">
      <b className="mb-2 block font-semibold">{title}</b>
      {lines.map((line) => <p key={line} className="m-0 text-[var(--text-secondary)]">{line}</p>)}
      {extra}
    </section>
  )

  const foot = stage === 'paying' ? links && <Button variant="primary" onClick={() => openDashboard({ computer: planId })}>{t('delivery.payAgain')}</Button>
    : stage === 'refunding' ? links && offer && <Button variant="primary" onClick={onBuy}>{t('delivery.buyAgain')}</Button>
    : stage === 'failed' ? <Button variant="primary" disabled={busy} onClick={() => run(() => provisionCloudComputer(planId))}>{t('retry')}</Button>
    : stage === 'ready' ? onNewAgent && <Button variant="primary" onClick={() => onNewAgent()}>{t('delivery.newAgent')}</Button>
    : <Button onClick={onBack}>{t('delivery.later')}</Button>

  return (
    <Page back={onBack} title={t('delivery.heading')} foot={foot || undefined}>
      <Hero art={<CloudArt size="hero" done={stage === 'ready'} />} title={heading} description={[words.name(planId), detail].filter(Boolean).join(' · ')} />
      <StepList steps={steps} />
      {stage === 'paying' && under(t('delivery.paidTitle'), [t('delivery.paidBody')], (
        <Button size="sm" className="mt-2" onClick={() => { setPayingCloudComputer(null); onBack() }}>{t('delivery.notPaying')}</Button>
      ))}
      {stage === 'refunding' && under(t('delivery.moneyTitle'), [links ? `${t('delivery.moneyBack')} ${t('delivery.moneyBills')}` : t('delivery.moneyBack')])}
      {/* 以前交付过的(重开、换机):付过的时间还在,随时再试;头一次没交成的,半小时后自动退款。 */}
      {stage === 'failed' && (endsAt
        ? under(t('delivery.keptTitle'), [t('delivery.keptBody', { date: day(endsAt) })])
        : under(t('delivery.moneyTitle'), [t('delivery.autoRefund')]))}
      {stage === 'delivering' && under(t('delivery.waitTitle'), [t('delivery.waitBody')])}
      {stage === 'ready' && onNewAgent && under(t('delivery.firstTitle'), [], (
        <SettingsGroup>
          {([[CalendarClock, t('delivery.firstNews')], [ListChecks, t('delivery.firstSort')]] as const).map(([Icon, prompt]) => (
            <SettingsRow key={prompt} onClick={() => onNewAgent(prompt)} leading={<Icon className="size-[18px]" aria-hidden />} title={prompt}
              control={<ChevronRight className="size-4 text-[var(--muted-fg)]" aria-hidden />} />
          ))}
        </SettingsGroup>
      ))}
    </Page>
  )
}
