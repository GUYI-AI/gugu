// 两页要的几样读数合在一处,和由它们算出的几个数。
import type { CloudComputerSnapshot, CloudComputerUsage } from '@gugu/core/cloud/cloudComputer'
import { serverNow } from '@gugu/core/shared/serverClock'
import { differenceInCalendarDays } from '@/i18n/format'
import type { CloudComputerOffer, CloudComputerPeriod, MyCloudComputer } from '@/lib/billing/myCloudComputer'
import type { CloudComputerView } from './view'

export type CloudComputerData = {
  billing: MyCloudComputer
  snapshot: CloudComputerSnapshot
  view: CloudComputerView
  /** null = 还没读到,或管家不记账。 */
  usage: CloudComputerUsage | null
}

/** 到期前几天、含的时长剩几小时时开始提。 */
const SOON_DAYS = 3
const NEAR_HOURS = 5

export function daysLeft(period: CloudComputerPeriod | null): number | null {
  return period?.endsAt ? Math.max(0, differenceInCalendarDays(new Date(period.endsAt), serverNow())) : null
}

export function expiresSoon(period: CloudComputerPeriod | null): boolean {
  const days = daysLeft(period)
  return days !== null && days <= SOON_DAYS
}

export function hoursNearlyUsed(usage: CloudComputerUsage | null): boolean {
  return !!usage && usage.overageHours === 0 && usage.remainingHours <= NEAR_HOURS
}

/** 此刻在卖的同一种;下架了的 = undefined(价钱和超出单价就不说)。 */
export function offerOf(billing: MyCloudComputer, planId: string): CloudComputerOffer | undefined {
  return billing.onSale.find((offer) => offer.planId === planId)
}
