// 在云电脑上的对话里要说的话:挡住它的那件事(到期 / 收回 / 积分用完 / 叫不醒),或者输入框上方那一句提醒
// (快到期 / 含的时长快用完)。和市场里那两页读同一份结果(view.ts、data.ts),说的话因此总对得上。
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

/**
 * `deviceId` 这条对话所在的机器;不是买来的那台云电脑 = null。
 * `wakeFailed`:这一端叫它没叫醒;`wake` 再叫一次。`manage` 去它那一页(换一台、退款);没有这条路的端不给。
 */
export function useCloudComputerTalk(deviceId: string | null, { wakeFailed, wake, manage }: {
  wakeFailed: boolean
  wake: () => void
  manage?: () => void
}): CloudComputerTalk | null {
  const { t } = useTranslation('cloudComputers')
  const billable = useCapability('billing')
  const snapshot = cloudSnapshotOf(useCloudComputer())
  const bought = billable && !!deviceId && !!snapshot?.plan && snapshot.deviceId === deviceId
  const billing = valueOf(useReplica(myCloudComputer, bought ? [] : null))
  const usage = valueOf(useCloudComputerUsage(bought)) ?? null
  const view = bought && billing ? cloudComputerView(billing.mine, snapshot, null) : null
  const told = view?.kind === 'computer' ? view.trouble : null
  const trouble = told ?? (view?.kind === 'computer' && wakeFailed ? 'wakefail' : null)

  // 在网页上续费 / 充值回来,管家不再拦了:叫醒它。
  const before = useRef({ deviceId, told })
  useEffect(() => {
    const previous = before.current
    before.current = { deviceId, told }
    if (previous.deviceId === deviceId && previous.told && PAID_AWAY.has(previous.told) && !told) wake()
  }, [deviceId, told, wake])

  if (!billing?.mine || view?.kind !== 'computer') return null
  const links = billingLinksAvailable()
  const { planId, filesUntil } = billing.mine
  const renew = links ? { label: t('manage.renew'), run: () => openDashboard({ computer: planId }) } : undefined
  switch (trouble) {
    case 'gone': {
      const date = filesUntil ? day(filesUntil) : null
      const text = date
        ? t(links ? 'talk.gone' : 'talk.goneNoBuy', { date })
        : t(links ? 'talk.goneNoDate' : 'talk.goneNoDateNoBuy')
      return { kind: 'trouble', text, action: renew }
    }
    case 'lost': return { kind: 'trouble', text: t('talk.lost'), action: manage ? { label: t('talk.handle'), run: manage } : undefined }
    case 'out': return { kind: 'trouble', text: t(links ? 'talk.out' : 'talk.outNoBuy'), action: links ? { label: t('manage.topup'), run: () => openDashboard('topup') } : undefined }
    case 'wakefail': return { kind: 'trouble', text: t('talk.wakefail'), action: { label: t('retry'), run: wake } }
    // 账号的事:设备那句原因照原样说。
    case 'blocked': return null
    case null: break
  }
  if (expiresSoon(billing.mine)) {
    const count = daysLeft(billing.mine) ?? 0
    return { kind: 'tip', text: count > 0 ? t('talk.soon', { count }) : t('talk.soonToday'), action: renew }
  }
  const rate = offerOf(billing, planId)?.overageCreditsPerHour
  if (!usage || rate === undefined) return null
  if (usage.remainingHours <= 0) return { kind: 'tip', text: t('talk.over', { rate: Number(rate.toFixed(2)) }) }
  if (hoursNearlyUsed(usage)) return { kind: 'tip', text: t('talk.near', { left: tenth(usage.remainingHours), rate: Number(rate.toFixed(2)) }) }
  return null
}
