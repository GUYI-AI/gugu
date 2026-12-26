// 管理:醒没醒、时长和到期、上面的智能体、删除;以及挡在前面的事(收回、到期、积分用完、叫不醒)怎么办。
import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import { AskSheet, AskText } from '@/components/ui/Ask'
import { Progress } from '@/components/ui/Progress'
import { SettingsGroup, SettingsRow } from '@/components/settings/SettingsPrimitives'
import { formatCalendarDay, formatRelativeTime } from '@/i18n/format'
import { deleteCloudComputer, provisionCloudComputer, sleepCloudComputer, type CloudComputerPeriod } from '@/lib/billing/myCloudComputer'
import { formatCredits } from '@/lib/billing'
import { wakeCloudComputer } from '@/lib/devices/cloudComputer'
import { useSpendingPower } from '@/lib/billing/useSpendingPower'
import { ArrowUpRight, ChevronRight, Files, SquareTerminal, CalendarClock } from '@/lib/icons'
import { billingLinksAvailable } from '@/lib/session/appLinks'
import { openDashboard } from '@/lib/session/openDashboard'
import { useAuth } from '@/store/auth'
import { useAgentsOn, type AgentOnComputer } from './agents'
import { daysLeft, expiresSoon, offerOf, type CloudComputerData } from './data'
import { Hero, Page } from './parts'
import { day, tenth, useAction, usePlanWords } from './words'

type Props = {
  data: CloudComputerData
  onBack: () => void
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
  const { balance } = useSpendingPower(user)
  const { usage, billing, view } = data
  if (!usage || view.kind !== 'computer') return null
  const rate = offerOf(billing, view.planId)?.overageCreditsPerHour
  const links = billingLinksAvailable()
  const over = usage.overageHours > 0
  const line = over
    ? [
        t('manage.over', { hours: tenth(usage.overageHours), credits: tenth(usage.overageCredits) }),
        view.trouble === 'out' ? t(links ? 'manage.noCredits' : 'manage.noCreditsNoBuy')
          : balance !== null && rate ? t('manage.balance', { credits: formatCredits(balance), hours: Math.floor(Number(balance) / rate) }) : null,
      ].filter(Boolean).join(' ')
    : usage.remainingHours <= 5 && rate ? t('manage.left', { left: tenth(usage.remainingHours), rate: Number(rate.toFixed(2)) })
    : t('manage.used', { used: tenth(usage.usedHours), included: usage.includedHours })
  return (
    <SettingsRow
      title={t('manage.awake')}
      description={line}
      control={over && view.trouble !== 'out' && links ? <Button size="sm" onClick={() => openDashboard('topup')}>{t('manage.topup')}</Button> : undefined}
    >
      <div className="my-2 max-w-[320px]"><Progress value={Math.min(100, (usage.usedHours / usage.includedHours) * 100)} label={t('manage.awake')} /></div>
    </SettingsRow>
  )
}

function Until({ period, gone }: { period: CloudComputerPeriod; gone: boolean }) {
  const { t } = useTranslation('cloudComputers')
  const links = billingLinksAvailable()
  if (!period.endsAt) return null
  const date = day(period.endsAt)
  const soon = expiresSoon(period)
  return (
    <SettingsRow
      title={gone ? t('manage.expiredOn', { date }) : soon ? t('manage.daysLeft', { count: daysLeft(period) ?? 0, date }) : t('manage.until', { date })}
      description={gone
        ? (period.filesUntil ? t(links ? 'manage.expiredNote' : 'manage.expiredNoteNoBuy', { date: day(period.filesUntil) }) : undefined)
        : t(soon ? 'manage.soon' : 'manage.noAutoPay')}
      control={!gone && links ? <Button size="sm" onClick={() => openDashboard({ computer: period.planId })}>{t('manage.renew')}</Button> : undefined}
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
  const links = billingLinksAvailable()
  return (
    <>
      <SettingsGroup title={t('lost.youCan')}>
        <SettingsRow stack="wrap" title={saved ? t('lost.swapKept', { date: saved }) : t('lost.swapEmpty')} description={t('lost.swapFree')}
          control={<Button size="sm" variant="primary" disabled={busy} onClick={() => run(() => provisionCloudComputer(planId))}>{t('lost.swap')}</Button>} />
        <SettingsRow stack="wrap" title={t('lost.refundTitle')} description={t(links ? 'lost.refundHint' : 'lost.refundSupport')}
          control={links ? <Button size="sm" onClick={() => openDashboard()}>{t('lost.refund')}<ArrowUpRight className="size-3" aria-hidden /></Button> : undefined} />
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
function useHero({ trouble, power }: ComputerView, period: CloudComputerPeriod, reason: string | null | undefined): { title: string; description: string } {
  const { t } = useTranslation('cloudComputers')
  const { t: common } = useTranslation('common')
  switch (trouble) {
    case 'lost': return { title: t('manage.lostTitle'), description: t('manage.lostDesc') }
    case 'gone': return { title: t('status.gone'), description: period.filesUntil ? t('manage.goneDesc', { date: day(period.filesUntil) }) : t('manage.goneDescPlain') }
    case 'out': return { title: t('status.out'), description: t(billingLinksAvailable() ? 'manage.outDesc' : 'manage.outDescNoBuy') }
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
function useFoot({ trouble, planId }: ComputerView, price: number | undefined, onNewAgent?: () => void): ReactNode {
  const { t } = useTranslation('cloudComputers')
  const { busy, run } = useAction()
  const links = billingLinksAvailable()
  switch (trouble) {
    case 'lost':
    case 'blocked': return undefined
    case 'gone': return links ? <Button variant="primary" onClick={() => openDashboard({ computer: planId })}>{price === undefined ? t('manage.renew') : t('manage.renewPrice', { price })}</Button> : undefined
    case 'out': return links ? <Button variant="primary" onClick={() => openDashboard('topup')}>{t('manage.topup')}</Button> : undefined
    case 'wakefail': return <Button variant="primary" disabled={busy} onClick={() => run(() => wakeCloudComputer())}>{t('retry')}</Button>
    case null: return onNewAgent ? <Button variant="primary" onClick={() => onNewAgent()}>{t('delivery.newAgent')}</Button> : undefined
  }
}

function DeleteDialog({ agents, until, onClose, onDeleted }: {
  agents: AgentOnComputer[]
  /** 到这天前删了还能免费重开;null = 已经到期。 */
  until: string | null
  onClose: () => void
  onDeleted: () => void
}) {
  const { t } = useTranslation('cloudComputers')
  const { busy, run } = useAction()
  const schedules = agents.reduce((count, agent) => count + (agent.schedule?.count ?? 0), 0)
  return (
    <AskSheet
      onClose={onClose}
      zIndex="var(--z-settings-modal)"
      testId="cloud-computer-delete-dialog"
      title={t('deleteDialog.title')}
      actions={<>
        <Button onClick={onClose}>{t('cancel')}</Button>
        <Button variant="danger" disabled={busy} onClick={() => run(async () => { await deleteCloudComputer(); onDeleted() })}>{t('manage.delete')}</Button>
      </>}
    >
      <AskText>{t('deleteDialog.body')}</AskText>
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        <li className="flex items-center gap-2"><Files className="size-4" aria-hidden />{t('deleteDialog.files')}</li>
        {agents.length > 0 && <li className="flex items-center gap-2"><SquareTerminal className="size-4" aria-hidden />{t('deleteDialog.agents', { count: agents.length })}</li>}
        {schedules > 0 && <li className="flex items-center gap-2"><CalendarClock className="size-4" aria-hidden />{t('deleteDialog.schedules', { count: schedules })}</li>}
      </ul>
      {until && <AskText>{t('deleteDialog.note', { date: day(until) })}</AskText>}
    </AskSheet>
  )
}

function Agents({ agents, onOpen }: { agents: AgentOnComputer[]; onOpen?: (agent: AgentOnComputer) => void }) {
  const { t } = useTranslation('cloudComputers')
  const line = useAgentLine()
  return (
    <SettingsGroup title={t('manage.agents')}>
      {agents.length === 0
        ? <SettingsRow title={t('manage.noAgents')} description={t('manage.noAgentsHint')} />
        : agents.map((agent) => (
          <SettingsRow key={agent.conversationId} title={agent.title} description={line(agent) ?? undefined}
            onClick={onOpen ? () => onOpen(agent) : undefined}
            control={onOpen ? <ChevronRight className="size-4 text-[var(--muted-fg)]" aria-hidden /> : undefined} />
        ))}
    </SettingsGroup>
  )
}

function Computer({ data, view, period, onBack, onNewAgent, onOpenAgent }: Props & { view: ComputerView; period: CloudComputerPeriod }) {
  const { t } = useTranslation('cloudComputers')
  const words = usePlanWords()
  const [asking, setAsking] = useState(false)
  const agents = useAgentsOn(data.snapshot.deviceId)
  const gone = view.trouble === 'gone'
  const hero = useHero(view, period, data.snapshot.reason)
  const foot = useFoot(view, offerOf(data.billing, view.planId)?.priceCny, onNewAgent)
  return (
    <Page back={onBack} title={t('title')} foot={foot}>
      <Hero title={hero.title} bad={!!view.trouble} description={hero.description} control={view.trouble ? undefined : <Nap power={view.power} />} />
      {view.trouble === 'lost' ? <Lost data={data} /> : (
        <>
          <SettingsGroup title={t('manage.hoursGroup')}>
            <Hours data={data} />
            <Until period={period} gone={gone} />
          </SettingsGroup>
          <Agents agents={agents} onOpen={onOpenAgent} />
          <SettingsGroup title={t('manage.machine')}>
            <SettingsRow title={words.name(view.planId)} description={words.spec(period)} />
            <SettingsRow title={t('manage.deleteTitle')} description={t(gone ? 'manage.deleteHintExpired' : 'manage.deleteHint')}
              control={<Button size="sm" variant="ghost" onClick={() => setAsking(true)} data-testid="cloud-computer-delete">{t('manage.delete')}</Button>} />
          </SettingsGroup>
        </>
      )}
      {asking && <DeleteDialog agents={agents} until={gone ? null : period.endsAt} onClose={() => setAsking(false)} onDeleted={() => { setAsking(false); onBack() }} />}
    </Page>
  )
}

export function ManagePage(props: Props) {
  const { view, billing } = props.data
  if (view.kind !== 'computer' || !billing.mine) return null
  return <Computer {...props} view={view} period={billing.mine} />
}
