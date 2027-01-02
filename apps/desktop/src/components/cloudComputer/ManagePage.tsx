// 管理:醒没醒、时长和到期、上面的智能体;以及挡在前面的事(收回、到期、积分用完、叫不醒)怎么办。
import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { CloudComputerDeleteTarget } from '@gugu/core/cloud/cloudComputer'
import { Confirm } from '@/components/password/passwordSheets'
import { Button } from '@/components/ui/Button'
import { Progress } from '@/components/ui/Progress'
import { SettingsGroup, SettingsRow } from '@/components/settings/SettingsPrimitives'
import { serverNow } from '@gugu/core/shared/serverClock'
import { formatCalendarDay, formatRelativeTime } from '@/i18n/format'
import { provisionCloudComputer, removeCloudComputer, sleepCloudComputer, type CloudComputerOffer, type CloudComputerPeriod } from '@/lib/billing/myCloudComputer'
import { offersComputerPurchase } from '@/lib/billing/cloudComputerCheckout'
import { openPurchase } from '@/lib/billing/openPurchase'
import { MoveOut } from './MoveOut'
import { formatCredits } from '@/lib/billing'
import { wakeCloudComputer } from '@/lib/devices/cloudComputer'
import { useSpendingPower } from '@/lib/billing/useSpendingPower'
import { ArrowUpRight, ChevronRight } from '@/lib/icons'
import { billingPanelAvailable, canPurchaseHere } from '@/lib/session/appLinks'
import { openDashboard } from '@/lib/session/openDashboard'
import { useAuth } from '@/store/auth'
import { useAgentsOn, type AgentOnComputer } from './agents'
import { daysLeft, expiresSoon, offerOf, type CloudComputerData } from './data'
import { Hero, Page } from './parts'
import { day, moment, tenth, useAction, usePlanWords } from './words'

type Props = {
  data: CloudComputerData
  onBack: () => void
  onRenew: () => void
  onNewAgent?: (prompt?: string) => void
  onOpenAgent?: (agent: AgentOnComputer) => void
}

/** 这台机器上一行里该说的:有定时任务说它和下一次,否则说最近用过。 */
function useAgentLine() {
  const { t } = useTranslation('cloudComputers')
  return (agent: AgentOnComputer): string | null => {
    const { schedule } = agent
    if (schedule) return schedule.nextAt ? `${schedule.title} · ${t('manage.next', { when: formatCalendarDay(schedule.nextAt, { withTime: true }) })}` : schedule.title
    return formatRelativeTime(agent.lastInteractedAt, { mode: 'elapsed' })
  }
}

function Hours({ data }: { data: CloudComputerData }) {
  const { t } = useTranslation('cloudComputers')
  const { user } = useAuth()
  const { usage, billing, view } = data
  const shared = billing.ownerKind === 'shared'
  const { balance } = useSpendingPower(shared ? null : user)
  // 试用按开通起的钟点算,不按醒着的时长。
  if (!usage || view.kind !== 'computer' || billing.mine?.trial) return null
  const rate = offerOf(billing, view.planId)?.overageCreditsPerHour
  const links = !shared && canPurchaseHere()
  const over = usage.overageHours > 0
  const credit = view.trouble === 'out' ? t(shared ? 'checkout.sharedOut' : links ? 'manage.noCredits' : 'manage.noCreditsNoBuy')
    : balance !== null && rate ? t('manage.balance', { credits: formatCredits(balance), hours: Math.floor(Number(balance) / rate) }) : null
  const line = over
    ? <>{t('manage.over', { hours: tenth(usage.overageHours), credits: tenth(usage.overageCredits) })}{credit && <><br />{credit}</>}</>
    : usage.remainingHours <= 5 && rate ? t('manage.left', { left: tenth(usage.remainingHours), rate: Number(rate.toFixed(2)) })
    : t('manage.used', { used: tenth(usage.usedHours), included: usage.includedHours })
  return (
    <SettingsRow
      title={t('manage.awake')}
      description={line}
      control={over && view.trouble !== 'out' && links ? <Button size="sm" onClick={() => openPurchase({ tab: 'topup' }, 'cloud')}>{t('manage.topup')}</Button> : undefined}
    >
      <div className="my-2 max-w-[320px]"><Progress value={Math.min(100, usage.includedHours ? (usage.usedHours / usage.includedHours) * 100 : 100)} label={t('manage.awake')} /></div>
    </SettingsRow>
  )
}

/** `offer`:个人账号续这一台的价钱和天数;团队账号、没在卖的 = 不给。 */
function Until({ period, gone, offer, onRenew }: { period: CloudComputerPeriod; gone: boolean; offer?: CloudComputerOffer; onRenew?: () => void }) {
  const { t } = useTranslation('cloudComputers')
  if (!period.endsAt) return null
  const date = day(period.endsAt)
  if (period.trial) return <TrialUntil period={period} endsAt={period.endsAt} gone={gone} offer={offer} onRenew={onRenew} />
  const soon = expiresSoon(period)
  return (
    <SettingsRow
      title={gone ? t('manage.expiredOn', { date }) : soon ? t('manage.daysLeft', { count: daysLeft(period) ?? 0, date }) : t('manage.until', { date })}
      description={gone
        ? (period.filesUntil ? t(!onRenew ? 'manage.expiredNoteNoBuy' : offer ? 'manage.filesGo' : 'manage.expiredNote', { date: day(period.filesUntil) }) : undefined)
        : t(soon ? 'manage.soon' : 'manage.noAutoPay')}
      control={!gone && onRenew ? <Button size="sm" onClick={onRenew}>{t('manage.renew')}</Button> : undefined}
    />
  )
}

function TrialUntil({ period, endsAt, gone, offer, onRenew }: { period: CloudComputerPeriod; endsAt: string; gone: boolean; offer?: CloudComputerOffer; onRenew?: () => void }) {
  const { t } = useTranslation('cloudComputers')
  const price = onRenew ? offer : undefined
  const stops = !onRenew ? t('manage.trialStopsNoBuy') : price ? t('manage.trialStopsBuy', { days: price.periodDays }) : t('manage.trialStops')
  const files = period.filesUntil ? t(!onRenew ? 'manage.expiredNoteNoBuy' : price ? 'manage.filesGo' : 'manage.trialFiles', { date: day(period.filesUntil) }) : undefined
  return (
    <SettingsRow
      title={gone ? t('status.trialEnded') : t('status.trial', { when: moment(endsAt) })}
      description={gone ? files : stops}
      // 停了以后个人账号的按钮在底栏(带价钱),这里不重复。
      control={onRenew && !(gone && price) ? <Button size="sm" onClick={onRenew}>{price ? t('manage.buyPrice', { price: price.price }) : t('buy')}</Button> : undefined}
    />
  )
}

/** 被云服务商收回了:换一台,或退钱;说清什么找不回来、什么还在。 */
function Lost({ data }: { data: CloudComputerData }) {
  const { t } = useTranslation('cloudComputers')
  const { busy, run } = useAction()
  const { snapshot, billing } = data
  const planId = billing.mine!.planId
  const saved = snapshot.archivedAt ? day(snapshot.archivedAt) : null
  const trial = billing.mine!.trial
  const links = billing.ownerKind === 'personal' && billingPanelAvailable()
  return (
    <>
      <SettingsGroup title={t('lost.youCan')}>
        <SettingsRow stack="wrap" title={saved ? t('lost.swapKept', { date: saved }) : t('lost.swapEmpty')} description={t(trial ? 'lost.swapTrial' : 'lost.swapFree')}
          control={<Button size="sm" variant="primary" disabled={busy} onClick={() => run(() => provisionCloudComputer(planId))}>{t('lost.swap')}</Button>} />
        {!trial && (
          <SettingsRow stack="wrap" title={t('lost.refundTitle')} description={t(links ? 'lost.refundHint' : 'lost.refundSupport')}
            control={links ? <Button size="sm" onClick={() => openDashboard()}>{t('lost.refund')}<ArrowUpRight className="size-3" aria-hidden /></Button> : undefined} />
        )}
      </SettingsGroup>
      <SettingsGroup title={t('lost.gone')}>
        {saved
          ? <SettingsRow title={t('lost.since', { date: saved })} description={t('lost.reinstall')} />
          : <SettingsRow title={t('lost.all')} description={t('lost.notSaved')} />}
      </SettingsGroup>
      <SettingsGroup title={t('lost.kept')}>
        <SettingsRow title={t('lost.sent')} description={t('lost.sentHint')} />
      </SettingsGroup>
    </>
  )
}

type ComputerView = Extract<CloudComputerData['view'], { kind: 'computer' }>

/** 页首说什么:挡在前面的事优先,没有就说醒没醒。 */
function useHero({ trouble, power }: ComputerView, period: CloudComputerPeriod, reason: string | null | undefined, shared: boolean): { title: string; description: string } {
  const { t } = useTranslation('cloudComputers')
  const { t: common } = useTranslation('common')
  switch (trouble) {
    case 'lost': return { title: t('manage.lostTitle'), description: t('manage.lostDesc') }
    case 'gone': return { title: t(period.trial ? 'status.trialEnded' : 'status.gone'), description: period.filesUntil ? t('manage.goneDesc', { date: day(period.filesUntil) }) : t('manage.goneDescPlain') }
    case 'out': return { title: t('status.out'), description: t(shared ? 'checkout.sharedOut' : canPurchaseHere() ? 'manage.outDesc' : 'manage.outDescNoBuy') }
    case 'blocked': return { title: t('status.blocked'), description: common(`cloudComputer.reason.${reason as 'account_banned'}`) }
    case 'wakefail': return { title: t('status.wakefail'), description: common('cloudComputer.reason.timeout') }
    case null: break
  }
  if (power === 'awake') return { title: t('status.on'), description: t('manage.onDesc') }
  if (power === 'waking') return { title: t('status.waking'), description: t('manage.wakingDesc') }
  return { title: t('status.asleep'), description: t('manage.asleepDesc') }
}

/** 页首右边:休眠 / 唤醒。有事挡着时没有。 */
function Nap({ power }: { power: ComputerView['power'] }) {
  const { t } = useTranslation('cloudComputers')
  const { busy, run } = useAction()
  return power === 'awake'
    ? <Button disabled={busy} onClick={() => run(sleepCloudComputer)}>{t('manage.sleep')}</Button>
    : <Button disabled={busy || power === 'waking'} onClick={() => run(() => wakeCloudComputer())}>{t('manage.wake')}</Button>
}

/** 底栏那一个按钮;没有可做的 = 不给底栏。 */
function useFoot({ trouble }: ComputerView, shared: boolean, price: number | undefined, onRenew?: () => void, onNewAgent?: () => void): ReactNode {
  const { t } = useTranslation('cloudComputers')
  const { busy, run } = useAction()
  const links = !shared && canPurchaseHere()
  switch (trouble) {
    case 'lost':
    case 'blocked': return undefined
    case 'gone': return onRenew ? <Button variant="primary" onClick={onRenew}>{price === undefined ? t('manage.renew') : t('manage.renewPrice', { price })}</Button> : undefined
    case 'out': return links ? <Button variant="primary" onClick={() => openPurchase({ tab: 'topup' }, 'cloud')}>{t('manage.topup')}</Button> : undefined
    case 'wakefail': return <Button variant="primary" disabled={busy} onClick={() => run(() => wakeCloudComputer())}>{t('retry')}</Button>
    case null: return onNewAgent ? <Button variant="primary" onClick={() => onNewAgent()}>{t('delivery.newAgent')}</Button> : undefined
  }
}

function Agents({ agents, partial, onOpen }: { agents: AgentOnComputer[]; partial: boolean; onOpen?: (agent: AgentOnComputer) => void }) {
  const { t } = useTranslation('cloudComputers')
  const line = useAgentLine()
  return (
    <SettingsGroup title={t(partial ? 'manage.recentAgents' : 'manage.agents')}>
      {agents.length === 0
        ? <SettingsRow title={t(partial ? 'manage.unknownAgents' : 'manage.noAgents')} description={partial ? undefined : t('manage.noAgentsHint')} />
        : agents.map((agent) => (
          <SettingsRow key={agent.conversationId} title={agent.title} description={line(agent) ?? undefined}
            onClick={onOpen ? () => onOpen(agent) : undefined}
            control={onOpen ? <ChevronRight className="size-4 text-[var(--muted-fg)]" aria-hidden /> : undefined} />
        ))}
    </SettingsGroup>
  )
}

/** 删除:点一下只弹确认,确认了才删。还没用完的付费时间能重开一台空的,但不退款。 */
function Delete({ target, endsAt }: { target: CloudComputerDeleteTarget; endsAt: string | null }) {
  const { t } = useTranslation('cloudComputers')
  const { busy, run } = useAction()
  // 弹出时看着的那一台:确认框开着时机器换了,删的仍是看过的那台,管家会以 target_changed 拒掉。
  const [asked, setAsked] = useState<CloudComputerDeleteTarget | null>(null)
  return (
    <>
      <SettingsRow stack="wrap" title={t('delete.title')} description={t('delete.hint')}
        control={<Button size="sm" variant="danger" data-testid="cloud-computer-delete" onClick={() => setAsked(target)}>{t('delete.action')}</Button>} />
      {asked && (
        <Confirm testId="cloud-computer-delete-confirm" title={t('delete.ask')} body={t('delete.body')}
          more={endsAt && Date.parse(endsAt) > serverNow() ? t('delete.paid', { date: day(endsAt) }) : undefined}
          action={t('delete.action')} busy={busy} onClose={() => setAsked(null)}
          onConfirm={() => run(() => removeCloudComputer(asked).finally(() => setAsked(null)))} />
      )}
    </>
  )
}

/** 续费走哪儿:个人账号直接去网页扫码;团队账号在这儿给那个成员下单。null = 这里没有这条路。 */
function renewal({ billing }: CloudComputerData, view: ComputerView, period: CloudComputerPeriod, onRenew: () => void): (() => void) | undefined {
  if (billing.ownerKind === 'personal') return canPurchaseHere() ? () => openPurchase({ computer: period.planId }, 'cloud') : undefined
  const renewable = period.machineId && !period.canReopen && offersComputerPurchase(billing)
    && offerOf(billing, view.planId) && billing.members.some(row => row.mine?.machineId === period.machineId)
  return renewable ? onRenew : undefined
}

function Computer({ data, view, period, onBack, onRenew, onNewAgent, onOpenAgent }: Props & { view: ComputerView; period: CloudComputerPeriod }) {
  const { t } = useTranslation('cloudComputers')
  const words = usePlanWords()
  const { agents, partial } = useAgentsOn(data.snapshot.deviceId)
  const gone = view.trouble === 'gone'
  const shared = data.billing.ownerKind === 'shared'
  const renew = renewal(data, view, period, onRenew)
  const hero = useHero(view, period, data.snapshot.reason, shared)
  const offer = shared ? undefined : offerOf(data.billing, view.planId)
  const foot = useFoot(view, shared, offer?.price, renew, onNewAgent)
  return (
    <Page back={onBack} title={t('title')} foot={foot}>
      <Hero title={hero.title} bad={!!view.trouble} description={hero.description} control={view.trouble ? undefined : <Nap power={view.power} />} />
      {view.trouble === 'lost' ? <Lost data={data} /> : (
        <>
          <SettingsGroup title={t('manage.hoursGroup')}>
            <Hours data={data} />
            <Until period={period} gone={gone} offer={offer} onRenew={renew} />
          </SettingsGroup>
          <MoveOut data={data} key={period.machineId} />
          <Agents agents={agents} partial={partial} onOpen={onOpenAgent} />
          <SettingsGroup title={t('manage.machine')}>
            <SettingsRow title={words.name(view.planId)} description={words.spec(period)} />
            {/* 只给按台买的(带 plan);助理时代的云端家也有 deleteTarget。收回的那台走上面的换机 / 退款,这里不给删。 */}
            {data.snapshot.plan && data.snapshot.deleteTarget && <Delete target={data.snapshot.deleteTarget} endsAt={period.trial ? null : period.endsAt} />}
          </SettingsGroup>
        </>
      )}
    </Page>
  )
}

export function ManagePage(props: Props) {
  const { view, billing } = props.data
  if (view.kind !== 'computer' || !billing.mine) return null
  return <Computer {...props} view={view} period={billing.mine} />
}
