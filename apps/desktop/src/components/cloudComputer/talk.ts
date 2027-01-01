// 在云电脑上的对话里要说的话:挡住它的那件事(到期 / 收回 / 积分用完 / 叫不醒)。和市场里那两页读同一份结果
// (view.ts),说的话因此总对得上。快到期、时长快用完不在对话里说(❌ 输入框旁常驻文字):看管理页和通知。
import type { TFunction } from 'i18next'
import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { payComputerOnWeb } from '@/lib/billing/cloudComputerCheckout'
import { myCloudComputer } from '@/lib/billing/myCloudComputer'
import { cloudSnapshotOf, useCloudComputer } from '@/lib/devices/cloudComputer'
import { useCapability } from '@/lib/installationCapabilities'
import { useReplica, valueOf } from '@/lib/replica'
import { billingLinksAvailable } from '@/lib/session/appLinks'
import { openDashboard } from '@/lib/session/openDashboard'
import '@/i18n/registerCloudComputersCatalog'
import { cloudComputerView, wakeTrouble, type CloudComputerTrouble } from './view'
import { day } from './words'

export type CloudComputerTalk = {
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
  if (!bought || !billing?.mine) return null
  const view = cloudComputerView(billing.mine, snapshot)
  if (view.kind !== 'computer') return null
  const offer = billing.onSale.find(item => item.planId === billing.mine?.planId)
  const shared = billing.ownerKind === 'shared'
  return { mine: billing.mine, view, shared, price: shared ? undefined : offer?.price, renewable: !billing.purchaseBlocked && !!offer }
}

type Bought = NonNullable<ReturnType<typeof useBought>>
type Words = TFunction<'cloudComputers'>
type Ways = { wake: () => void; manage?: () => void }

function goneText(t: Words, { mine }: Bought, links: boolean): string {
  if (mine.trial) {
    if (!mine.filesUntil) return t('talk.trialEnded')
    return t(links ? 'talk.trialEndedKept' : 'talk.trialEndedKeptNoBuy', { date: day(mine.filesUntil) })
  }
  if (!mine.filesUntil) return t(links ? 'talk.goneNoDate' : 'talk.goneNoDateNoBuy')
  return t(links ? 'talk.gone' : 'talk.goneNoBuy', { date: day(mine.filesUntil) })
}

/** 挡着它的那件事;账号的事(blocked)照设备那句原因原样说,这里不另说。 */
function troubleTalk(t: Words, trouble: CloudComputerTrouble, held: Bought, { wake, manage }: Ways): CloudComputerTalk | null {
  const links = !held.shared && billingLinksAvailable()
  const handle = manage && { label: t('talk.handle'), run: manage }
  const said = (text: string, action?: CloudComputerTalk['action']): CloudComputerTalk => ({ text, action })
  switch (trouble) {
    // 个人账号直接去扫码付;团队账号进它那一页。
    case 'gone': {
      const label = held.price === undefined ? t(held.mine.trial ? 'buy' : 'manage.renew') : t('manage.renewPrice', { price: held.price })
      const renew = links ? { label, run: () => payComputerOnWeb(held.mine.planId) } : handle
      return said(goneText(t, held, !!renew && (links || held.renewable)), renew)
    }
    case 'lost': return said(t('talk.lost'), handle)
    case 'out': return said(t(held.shared ? 'checkout.sharedOut' : links ? 'talk.out' : 'talk.outNoBuy'), links ? { label: t('manage.topup'), run: () => openDashboard('topup') } : handle)
    case 'wakefail': return said(t('talk.wakefail'), { label: t('retry'), run: wake })
    case 'blocked': return null
  }
}

/** 续费或充值后,管家不再拦了:叫醒它。 */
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
export function useCloudComputerTalk(deviceId: string | null, { wakeFailed, wake, manage }: Ways & { wakeFailed: false | { code: string | null } | null }): CloudComputerTalk | null {
  const { t } = useTranslation('cloudComputers')
  const held = useBought(deviceId)
  const told = held?.view.trouble ?? null
  useWakeWhenPaid(deviceId, told, wake)
  if (!held) return null
  const trouble = told ?? (wakeFailed ? wakeTrouble(wakeFailed.code) ?? 'wakefail' : null)
  return trouble ? troubleTalk(t, trouble, held, { wake, manage }) : null
}
