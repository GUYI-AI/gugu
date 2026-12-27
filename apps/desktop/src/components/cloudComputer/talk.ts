// 在云电脑上的对话里要说的话:挡住它的那件事(到期 / 收回 / 积分用完 / 叫不醒),或者输入框上方那一句提醒
// (快到期 / 含的时长快用完)。和市场里那两页读同一份结果(view.ts、data.ts),说的话因此总对得上。
import type { TFunction } from 'i18next'
import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { myCloudComputer, useCloudComputerUsage } from '@/lib/billing/myCloudComputer'
import { cloudSnapshotOf, useCloudComputer } from '@/lib/devices/cloudComputer'
import { useCapability } from '@/lib/installationCapabilities'
import { useReplica, valueOf } from '@/lib/replica'
import { billingLinksAvailable } from '@/lib/session/appLinks'
import { openDashboard } from '@/lib/session/openDashboard'
import '@/i18n/registerCloudComputersCatalog'
import { daysLeft, expiresSoon, hoursNearlyUsed, offerOf } from './data'
import { cloudComputerView, type CloudComputerTrouble } from './view'
import { day, tenth } from './words'

export type CloudComputerTalk = {
  /** `trouble`:这台现在干不了活,话贴在对话里;`tip`:只是提醒,贴在输入框上方。 */
  kind: 'trouble' | 'tip'
  text: string
  action?: { label: string; run: () => void }
}

/** 续费、充值之后就能接着做的两件:过去了就叫醒它,留着的那条消息自己发出去。 */
const PAID_AWAY: ReadonlySet<CloudComputerTrouble> = new Set(['gone', 'out'])

/** 这条对话所在的就是买来的那台时,它的账和此刻的样子;别的机器 = null。 */
function useBought(deviceId: string | null) {
  const billable = useCapability('billing')
  const snapshot = cloudSnapshotOf(useCloudComputer())
  const bought = billable && !!deviceId && !!snapshot?.plan && snapshot.deviceId === deviceId
  const billing = valueOf(useReplica(myCloudComputer, bought ? [] : null))
  const usage = valueOf(useCloudComputerUsage(bought)) ?? null
  if (!bought || !billing?.mine) return null
  const view = cloudComputerView(billing.mine, snapshot, null)
  return view.kind === 'computer' ? { billing, mine: billing.mine, view, usage } : null
}

type Bought = NonNullable<ReturnType<typeof useBought>>
type Words = TFunction<'cloudComputers'>
type Ways = { wake: () => void; manage?: () => void }

function renewal(t: Words, { mine }: Bought): CloudComputerTalk['action'] {
  return billingLinksAvailable() ? { label: t('manage.renew'), run: () => openDashboard({ computer: mine.planId }) } : undefined
}

function goneText(t: Words, { mine }: Bought): string {
  const links = billingLinksAvailable()
  if (!mine.filesUntil) return t(links ? 'talk.goneNoDate' : 'talk.goneNoDateNoBuy')
  return t(links ? 'talk.gone' : 'talk.goneNoBuy', { date: day(mine.filesUntil) })
}

/** 挡着它的那件事;账号的事(blocked)照设备那句原因原样说,这里不另说。 */
function troubleTalk(t: Words, trouble: CloudComputerTrouble, held: Bought, { wake, manage }: Ways): CloudComputerTalk | null {
  const links = billingLinksAvailable()
  const said = (text: string, action?: CloudComputerTalk['action']): CloudComputerTalk => ({ kind: 'trouble', text, action })
  switch (trouble) {
    case 'gone': return said(goneText(t, held), renewal(t, held))
    case 'lost': return said(t('talk.lost'), manage && { label: t('talk.handle'), run: manage })
    case 'out': return said(t(links ? 'talk.out' : 'talk.outNoBuy'), links ? { label: t('manage.topup'), run: () => openDashboard('topup') } : undefined)
    case 'wakefail': return said(t('talk.wakefail'), { label: t('retry'), run: wake })
    case 'blocked': return null
  }
}

/** 没有事挡着时值得提的那一句:快到期、含的时长快用完或用完了。 */
function reminderTalk(t: Words, held: Bought): CloudComputerTalk | null {
  const { billing, mine, usage } = held
  if (expiresSoon(mine)) {
    const count = daysLeft(mine) ?? 0
    return { kind: 'tip', text: count > 0 ? t('talk.soon', { count }) : t('talk.soonToday'), action: renewal(t, held) }
  }
  const price = offerOf(billing, mine.planId)?.overageCreditsPerHour
  if (!usage || price === undefined) return null
  const rate = Number(price.toFixed(2))
  if (usage.remainingHours <= 0) return { kind: 'tip', text: t('talk.over', { rate }) }
  return hoursNearlyUsed(usage) ? { kind: 'tip', text: t('talk.near', { left: tenth(usage.remainingHours), rate }) } : null
}

/** 在网页上续费 / 充值回来,管家不再拦了:叫醒它。 */
function useWakeWhenPaid(deviceId: string | null, told: CloudComputerTrouble | null, wake: () => void): void {
  const before = useRef({ deviceId, told })
  useEffect(() => {
    const previous = before.current
    before.current = { deviceId, told }
    if (previous.deviceId === deviceId && previous.told && PAID_AWAY.has(previous.told) && !told) wake()
  }, [deviceId, told, wake])
}

/**
 * `deviceId` 这条对话所在的机器;不是买来的那台云电脑 = null。
 * `wakeFailed`:这一端叫它没叫醒;`wake` 再叫一次。`manage` 去它那一页(换一台、退款);没有这条路的端不给。
 */
export function useCloudComputerTalk(deviceId: string | null, { wakeFailed, wake, manage }: Ways & { wakeFailed: boolean }): CloudComputerTalk | null {
  const { t } = useTranslation('cloudComputers')
  const held = useBought(deviceId)
  const told = held?.view.trouble ?? null
  useWakeWhenPaid(deviceId, told, wake)
  if (!held) return null
  const trouble = told ?? (wakeFailed ? 'wakefail' : null)
  return trouble ? troubleTalk(t, trouble, held, { wake, manage }) : reminderTalk(t, held)
}
